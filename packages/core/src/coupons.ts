import { type Db, schema } from "@lifestory/db";
import { and, count, desc, eq, ne } from "drizzle-orm";
import { Effect } from "effect";

import type { SessionUser } from "./auth.ts";
import type { CouponInput } from "./contracts.ts";
import { Database } from "./database.ts";
import { Forbidden, InvalidInput } from "./errors.ts";
import { Payments } from "./payments.ts";

const { coupon, bookOrder } = schema;
const requireOperator = (user: Pick<SessionUser, "role">) =>
  user.role === "admin"
    ? Effect.void
    : Effect.fail(new Forbidden({ message: "Only the operator can manage coupons." }));

export const listCoupons = Effect.fn("coupons.list")(function* (user: SessionUser) {
  yield* requireOperator(user);
  return yield* Database.query((db) =>
    db
      .select({
        code: coupon.code,
        priceCents: coupon.priceCents,
        maxUses: coupon.maxUses,
        disabled: coupon.disabled,
        used: coupon.used,
        reserved: count(bookOrder.id),
      })
      .from(coupon)
      .leftJoin(bookOrder, and(eq(bookOrder.couponCode, coupon.code), eq(bookOrder.status, "awaiting_payment")))
      .groupBy(coupon.code)
      .orderBy(desc(coupon.createdAt)),
  );
});

export const createCoupon = Effect.fn("coupons.create")(function* (user: SessionUser, input: typeof CouponInput.Type) {
  yield* requireOperator(user);
  const code = input.code.trim().toUpperCase();
  if (!/^[A-Z0-9-]{6,32}$/.test(code))
    return yield* new InvalidInput({ message: "Use 6 to 32 letters, numbers or hyphens." });
  if (input.maxUses < 1 || input.maxUses > 10000)
    return yield* new InvalidInput({ message: "Choose between 1 and 10,000 uses." });
  const prices = yield* (yield* Payments).checkout.prices;
  if ((input.priceCents !== 0 && input.priceCents < 50) || prices.some((p) => p.priceCents <= input.priceCents))
    return yield* new InvalidInput({
      message: "Choose free or a price of at least $0.50 and less than the cheapest book.",
    });
  const [created] = yield* Database.query((db) =>
    db
      .insert(coupon)
      .values({ code, priceCents: input.priceCents, maxUses: input.maxUses })
      .onConflictDoNothing()
      .returning(),
  );
  if (!created) return yield* new InvalidInput({ message: "That code already exists. Choose another." });
});

export const disableCoupon = Effect.fn("coupons.disable")(function* (user: SessionUser, code: string) {
  yield* requireOperator(user);
  yield* Database.query((db) => db.update(coupon).set({ disabled: true }).where(eq(coupon.code, code)));
});

/** Checkout locks the code before counting and attaching it to an order in the same transaction.
 * Quotes don't reserve a use. A retry for the same book never counts twice. */
export async function availableCoupon(db: Pick<Db, "select">, code: string, bookId: string, reserve: boolean) {
  const query = db.select().from(coupon).where(eq(coupon.code, code));
  const [row] = await (reserve ? query.for("update") : query);
  if (!row || row.disabled) return null;
  const [uses] = await db
    .select({ n: count() })
    .from(bookOrder)
    .where(and(eq(bookOrder.couponCode, code), eq(bookOrder.status, "awaiting_payment"), ne(bookOrder.bookId, bookId)));
  return row.used + uses!.n < row.maxUses ? row : null;
}
