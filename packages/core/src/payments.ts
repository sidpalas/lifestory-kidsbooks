// Payment for a book's order (D64): Stripe Checkout at "Make my book", the only way a book is ordered: Stripe itself,
// its test mode, or Vercel's emulator locally and in the e2e specs (`STRIPE_API_URL`). Printing is not here: it reads `book_order` once the order is paid
// and the book approved (printing.ts).
import { schema } from "@lifestory/db";
import { and, eq, isNotNull, sql } from "drizzle-orm";
import { Config, Context, Effect, Layer, Redacted } from "effect";
import { Stripe } from "stripe";

import { Auth } from "./auth.ts";
import { syncBookPeople } from "./books.ts";
import { type BookFormat, bookFormats, type ShippingSpeed } from "./contracts.ts";
import { availableCoupon } from "./coupons.ts";
import { Database } from "./database.ts";
import { InvalidInput } from "./errors.ts";
import { Jobs } from "./jobs.ts";
import { makeBook } from "./tasks/photo-books.ts";
import { startPrinting } from "./tasks/print-order.ts";

/** Where to ship the book, as Checkout collected it: Stripe's shape, which the print provider maps to its own. */
export interface ShippingAddress {
  readonly name: string | null;
  readonly phone: string | null;
  readonly address: {
    readonly line1: string | null;
    readonly line2: string | null;
    readonly city: string | null;
    readonly state: string | null;
    readonly postal_code: string | null;
    readonly country: string | null;
  };
}

/** A Checkout session as payment settles it; re-read from Stripe, never trusted from a webhook body. */
export interface CheckoutSession {
  readonly id: string;
  readonly url: string | null;
  readonly status: "open" | "complete" | "expired";
  /** Money has moved: Checkout says `paid`. A completed session with a delayed method stays unpaid until it clears. */
  readonly paid: boolean;
  readonly noPaymentRequired: boolean;
  readonly currency: string | null;
  readonly shippingCents: number;
  /** The `book_order` this session pays for, and the format it was opened for, from its metadata. */
  readonly orderId: string | null;
  readonly format: BookFormat;
  readonly paymentIntentId: string | null;
  readonly email: string | null;
  readonly shipping: ShippingAddress | null;
  /** The shipping the parent picked: standard is in the price, faster costs extra (D64). */
  readonly shippingSpeed: ShippingSpeed;
  /** What Checkout charged, shipping included, in the smallest unit of its currency. */
  readonly amountCents: number | null;
}

export interface OrderPrice {
  readonly format: BookFormat;
  readonly priceCents: number;
  readonly currency: string;
}

/** What a payment provider does for an order. One implementation: Stripe, live, test mode or the emulator. */
export interface Checkout {
  readonly fasterShippingCents: Effect.Effect<number | null>;
  /** Each format's price, read from the provider (and kept) so the order snapshots what the parent is charged. */
  readonly prices: Effect.Effect<ReadonlyArray<OrderPrice>>;
  readonly create: (input: {
    readonly format: BookFormat;
    readonly orderId: string;
    readonly bookId: string;
    readonly discountedCents: number | null;
    readonly shippingSpeed: ShippingSpeed;
    readonly email: string;
    readonly successUrl: string;
    readonly cancelUrl: string;
    /** Same key, same session: concurrent clicks for one attempt never open two. */
    readonly idempotencyKey: string;
  }) => Effect.Effect<CheckoutSession>;
  readonly retrieve: (sessionId: string) => Effect.Effect<CheckoutSession>;
  readonly expire: (sessionId: string) => Effect.Effect<void>;
  /** Refunds a whole payment; the key makes a retried refund a no-op. */
  readonly refund: (paymentIntentId: string, idempotencyKey: string) => Effect.Effect<void>;
  /** The Checkout session a signed webhook is about, or null for events payment ignores. Fails on a bad signature. */
  readonly webhookSession: (body: string, signature: string | null) => Effect.Effect<string | null, InvalidInput>;
}

/** The payment provider. */
export class Payments extends Context.Service<Payments, { readonly checkout: Checkout }>()(
  "@lifestory/core/Payments",
) {}

/** Re-read the session before settling an order or releasing a coupon reservation. */
const SETTLING_EVENTS = new Set([
  "checkout.session.completed",
  "checkout.session.async_payment_succeeded",
  "checkout.session.expired",
]);

const toSession = (session: Stripe.Checkout.Session, fasterRate: string | null, emulator: boolean): CheckoutSession => {
  const rate = session.shipping_cost?.shipping_rate;
  const rateId = typeof rate === "string" ? rate : (rate?.id ?? null);
  const shipping = session.collected_information?.shipping_details ?? null;
  const details = session.customer_details ?? null;
  return {
    id: session.id,
    url: session.url ?? null,
    status: (session.status ?? "open") as CheckoutSession["status"],
    paid: session.payment_status === "paid",
    noPaymentRequired: session.payment_status === "no_payment_required",
    shippingCents: session.shipping_cost?.amount_total ?? 0,
    currency: session.currency?.toUpperCase() ?? (emulator ? "USD" : null),
    orderId: session.metadata?.orderId ?? null,
    format: session.metadata?.format === "hardcover" ? "hardcover" : "paperback",
    paymentIntentId:
      typeof session.payment_intent === "string" ? session.payment_intent : (session.payment_intent?.id ?? null),
    email: details?.email ?? null,
    shippingSpeed: fasterRate !== null && rateId === fasterRate ? "faster" : "standard",
    // Vercel's emulator omits both amount_total and currency on retrieval.
    amountCents: session.amount_total ?? (emulator ? Number(session.metadata?.emulatorCents) : null),
    shipping: shipping
      ? {
          name: shipping.name ?? null,
          phone: details?.phone ?? null,
          address: {
            line1: shipping.address.line1 ?? null,
            line2: shipping.address.line2 ?? null,
            city: shipping.address.city ?? null,
            state: shipping.address.state ?? null,
            postal_code: shipping.address.postal_code ?? null,
            country: shipping.address.country ?? null,
          },
        }
      : null,
  };
};

/**
 * Stripe Checkout. `STRIPE_API_URL` points the SDK at the emulator (`emulate --service stripe`) for local runs; a live
 * key (`sk_live_`, `rk_live_`) is refused unless `STRIPE_LIVE=enabled`, so no configuration charges real cards by
 * accident. Each format's price is a Stripe Price and each shipping speed a Stripe Shipping Rate, changed in Stripe, not in
 * code (D64): standard ($0, Lulu's MAIL, in the price) and faster (an upcharge, Lulu's GROUND_HD).
 */
export const makeStripeCheckout = (options: {
  readonly secretKey: string;
  readonly webhookSecret: string;
  readonly priceIds: Readonly<Record<BookFormat, string>>;
  /** Shipping Rates offered at Checkout; without them Checkout asks only for the address (standard shipping). */
  readonly shippingRates?: { readonly standard: string; readonly faster: string } | null;
  readonly apiUrl?: string | null;
}): Checkout => {
  const api = options.apiUrl ? new URL(options.apiUrl) : null;
  const stripe = new Stripe(options.secretKey, {
    maxNetworkRetries: 2,
    ...(api
      ? {
          host: api.hostname,
          port: Number(api.port || (api.protocol === "https:" ? 443 : 80)),
          protocol: api.protocol.replace(":", "") as "http" | "https",
        }
      : {}),
  });
  const fasterRate = options.shippingRates?.faster ?? null;
  const emulator =
    api !== null &&
    api.protocol === "http:" &&
    ["localhost", "127.0.0.1"].includes(api.hostname) &&
    options.secretKey.startsWith("sk_test_");
  const convert = (session: Stripe.Checkout.Session) => toSession(session, fasterRate, emulator);
  let cachedRate: number | null = null;
  const fasterShippingCents = Effect.promise(async () => {
    if (!options.shippingRates) return null;
    if (cachedRate !== null) return cachedRate;
    const [standard, faster] = await Promise.all(
      [options.shippingRates.standard, options.shippingRates.faster].map((id) => stripe.shippingRates.retrieve(id)),
    );
    if (
      standard?.fixed_amount?.amount !== 0 ||
      standard.fixed_amount.currency !== "usd" ||
      !faster?.fixed_amount ||
      faster.fixed_amount.currency !== "usd" ||
      faster.fixed_amount.amount <= 0
    )
      throw new Error("Expected included standard and paid faster USD shipping");
    cachedRate = faster.fixed_amount.amount;
    return cachedRate;
  });
  // Prices are read once per process: the book page shows them on every refresh. A changed price needs a restart.
  let prices: Promise<ReadonlyArray<OrderPrice>> | null = null;
  const readPrices = () =>
    Promise.all(
      bookFormats.map(async (format) => {
        const price = await stripe.prices.retrieve(options.priceIds[format]);
        if (!price.unit_amount || price.currency !== "usd") throw new Error("Expected a positive USD book price");
        return { format, priceCents: price.unit_amount, currency: price.currency.toUpperCase() };
      }),
    ).catch((error: unknown) => {
      prices = null;
      throw error;
    });
  return {
    fasterShippingCents,
    prices: Effect.promise(() => (prices ??= readPrices())),
    create: (input) =>
      Effect.promise(async () => {
        const price = options.priceIds[input.format];
        let item: Stripe.Checkout.SessionCreateParams.LineItem = { price, quantity: 1 };
        const metadata: Record<string, string> = { orderId: input.orderId, bookId: input.bookId, format: input.format };
        if (emulator) {
          // The emulator only accepts a Price ID, not inline price_data.
          const base = await stripe.prices.retrieve(price);
          metadata.emulatorCents = String(input.discountedCents ?? base.unit_amount);
          if (input.discountedCents !== null) {
            const reduced = await stripe.prices.create({
              product: typeof base.product === "string" ? base.product : base.product.id,
              currency: "usd",
              unit_amount: input.discountedCents,
            });
            item = { price: reduced.id, quantity: 1 };
          }
        } else if (input.discountedCents !== null) {
          item = {
            quantity: 1,
            price_data: {
              currency: "usd",
              unit_amount: input.discountedCents,
              product_data: { name: `Personalized picture book, ${input.format}` },
            },
          };
        }
        return stripe.checkout.sessions.create(
          {
            mode: "payment",
            line_items: [item],
            customer_email: input.email,
            client_reference_id: input.orderId,
            metadata,
            payment_intent_data: { metadata: { orderId: input.orderId, bookId: input.bookId } },
            // The printer needs an address and a phone on every shipment; the price includes US standard shipping, and
            // faster shipping costs extra (D64).
            shipping_address_collection: { allowed_countries: ["US"] },
            ...(options.shippingRates
              ? {
                  shipping_options: [{ shipping_rate: options.shippingRates[input.shippingSpeed] }],
                }
              : {}),
            phone_number_collection: { enabled: true },
            // An open session can still be paid; keep it short so a draft's sweep never races a payment (D57).
            expires_at: Math.floor(Date.now() / 1000) + 60 * 60,
            success_url: input.successUrl,
            cancel_url: input.cancelUrl,
          },
          { idempotencyKey: input.idempotencyKey },
        );
      }).pipe(Effect.map(convert)),
    retrieve: (sessionId) =>
      Effect.promise(() => stripe.checkout.sessions.retrieve(sessionId)).pipe(Effect.map(convert)),
    expire: (sessionId) =>
      Effect.promise(() => stripe.checkout.sessions.expire(sessionId).then(() => undefined)).pipe(
        // Expiring a session that just completed or expired fails; either way it can't be paid any more.
        Effect.catchDefect(() => Effect.void),
      ),
    refund: (paymentIntentId, idempotencyKey) =>
      Effect.promise(() => stripe.refunds.create({ payment_intent: paymentIntentId }, { idempotencyKey })).pipe(
        Effect.asVoid,
      ),
    webhookSession: (body, signature) =>
      Effect.tryPromise({
        try: () => stripe.webhooks.constructEventAsync(body, signature ?? "", options.webhookSecret),
        catch: () => new InvalidInput({ message: "Bad Stripe signature" }),
      }).pipe(
        Effect.map((event) =>
          SETTLING_EVENTS.has(event.type) ? (event.data.object as Stripe.Checkout.Session).id : null,
        ),
      ),
  };
};

/**
 * Stripe Checkout from the STRIPE_* settings. Locally they default to the emulator (mise.toml); production sets them on
 * Railway. `PAYMENT_PROVIDER` is no longer read: an order is always paid (Sid, 2026-12-11).
 */
export const PaymentsLayer = Layer.effect(
  Payments,
  Effect.gen(function* () {
    const secretKey = Redacted.value(yield* Config.Redacted("STRIPE_SECRET_KEY"));
    const live = yield* Config.Literals(["enabled", "disabled"], "STRIPE_LIVE").pipe(
      Config.withDefault("disabled" as const),
    );
    if (/^(sk|rk)_live_/.test(secretKey) && live !== "enabled")
      return yield* Effect.die(new Error("STRIPE_SECRET_KEY is a live key; set STRIPE_LIVE=enabled to charge cards"));
    return {
      checkout: makeStripeCheckout({
        secretKey,
        webhookSecret: Redacted.value(yield* Config.Redacted("STRIPE_WEBHOOK_SECRET")),
        priceIds: {
          paperback: yield* Config.String("STRIPE_PRICE_PAPERBACK"),
          hardcover: yield* Config.String("STRIPE_PRICE_HARDCOVER"),
        },
        shippingRates: yield* Config.all({
          standard: Config.String("STRIPE_SHIPPING_RATE_STANDARD"),
          faster: Config.String("STRIPE_SHIPPING_RATE_FASTER"),
        }).pipe(Config.withDefault(null)),
        apiUrl: yield* Config.String("STRIPE_API_URL").pipe(Config.withDefault(null)),
      }),
    };
  }),
);

const readFlag = (name: string, fallback: string) => Config.String(name).pipe(Config.withDefault(fallback));

/**
 * Stripe and Lulu go live together. A live Stripe account with Lulu's sandbox takes real money for books that print
 * only in the sandbox; Lulu production with a Stripe sandbox prints real books, billed to us, for test payments. So
 * the web app and the worker refuse to start with exactly one of them live: Stripe is live with
 * `STRIPE_LIVE=enabled`, Lulu with `PRINT_PROVIDER=lulu` and `LULU_ENV=production`.
 * It reads only these flags, so the worker, which has no Stripe secrets, checks too.
 */
export const LiveTogether = Layer.effectDiscard(
  Effect.gen(function* () {
    const stripeLive = (yield* readFlag("STRIPE_LIVE", "disabled")) === "enabled";
    const luluLive =
      (yield* readFlag("PRINT_PROVIDER", "off")) === "lulu" &&
      (yield* readFlag("LULU_ENV", "sandbox")) === "production";
    if (stripeLive !== luluLive)
      return yield* Effect.die(
        new Error(
          `${stripeLive ? "Stripe" : "Lulu"} is live but ${stripeLive ? "Lulu" : "Stripe"} isn't: set STRIPE_LIVE=enabled ` +
            `and LULU_ENV=production together, or neither (README "Switching to a live Stripe account")`,
        ),
      );
  }),
);

const unavailableCoupon = () =>
  new InvalidInput({ message: "That coupon is invalid or no longer available. Check the code or remove it." });

export const couponPrice = Effect.fn("payments.couponPrice")(function* (
  bookId: string,
  code: string,
  format: BookFormat,
) {
  const { checkout } = yield* Payments;
  const price = (yield* checkout.prices).find((p) => p.format === format)!;
  const coupon = yield* Database.query((db) => availableCoupon(db, code.trim().toUpperCase(), bookId, false));
  if (!coupon || coupon.priceCents >= price.priceCents) return yield* unavailableCoupon();
  return { code: coupon.code, priceCents: coupon.priceCents };
});

/**
 * Opens (or reopens) Checkout for a draft's order (D64) and answers its URL, or null when nothing is left to pay.
 * The first click makes the order row, `awaiting_payment`; the book stays a draft until the payment settles. An order
 * has at most one session that can still be paid, so two tabs or a double click never charge twice: an open session
 * is reused, and of two sessions created at once only the one stored on the order survives.
 */
export const startCheckout = Effect.fn("payments.startCheckout")(function* (
  checkout: Checkout,
  input: {
    readonly userId: string;
    readonly bookId: string;
    readonly format: BookFormat;
    readonly shippingSpeed: ShippingSpeed;
    readonly code: string | null;
    readonly expectedTotal: number;
  },
) {
  const price = (yield* checkout.prices).find((candidate) => candidate.format === input.format)!;
  const coupon = input.code === null ? null : yield* couponPrice(input.bookId, input.code, input.format);
  const couponCode = coupon?.code ?? null;
  const shippingCents = input.shippingSpeed === "standard" ? 0 : yield* checkout.fasterShippingCents;
  if (shippingCents === null || (coupon?.priceCents === 0 && shippingCents !== 0))
    return yield* new InvalidInput({ message: "Choose standard shipping for this order." });
  const priceCents = (coupon?.priceCents ?? price.priceCents) + shippingCents;
  if (priceCents !== input.expectedTotal)
    return yield* new InvalidInput({ message: "The total changed. Reload your book and check the price again." });
  const order = yield* Database.query(async (db) => {
    await db
      .insert(schema.bookOrder)
      .values({
        id: `order_${crypto.randomUUID()}`,
        bookId: input.bookId,
        placedBy: input.userId,
        status: "awaiting_payment",
        ...price,
      })
      .onConflictDoNothing();
    const [row] = await db.select().from(schema.bookOrder).where(eq(schema.bookOrder.bookId, input.bookId));
    return row!;
  });
  if (order.status !== "awaiting_payment") return null;
  const matches = (row: typeof order) =>
    row.format === input.format &&
    row.couponCode === couponCode &&
    row.shippingSpeed === input.shippingSpeed &&
    row.priceCents === priceCents;
  if (order.checkoutSessionId) {
    let previous = yield* checkout.retrieve(order.checkoutSessionId);
    if (previous.status === "open") {
      if (matches(order)) return previous.url;
      yield* checkout.expire(previous.id);
      previous = yield* checkout.retrieve(previous.id);
      if (previous.status === "open")
        return yield* new InvalidInput({ message: "Couldn't close your previous checkout. Try again." });
    }
    if (previous.status === "complete") {
      yield* settleCheckout(previous.id);
      return null;
    }
  }
  const [payer] = yield* Database.query((db) =>
    db.select({ email: schema.user.email }).from(schema.user).where(eq(schema.user.id, input.userId)),
  );
  const attempt = order.checkoutAttempt + 1;
  const bookUrl = (yield* Auth).appUrl(`/books/${input.bookId}`);
  const session = yield* checkout.create({
    format: input.format,
    orderId: order.id,
    bookId: input.bookId,
    discountedCents: coupon?.priceCents ?? null,
    shippingSpeed: input.shippingSpeed,
    email: payer!.email,
    successUrl: `${bookUrl}?checkout={CHECKOUT_SESSION_ID}`,
    cancelUrl: bookUrl,
    idempotencyKey: `checkout:${order.id}:${attempt}:${input.format}:${input.shippingSpeed}:${priceCents}`,
  });
  const stored = yield* Database.query((db) =>
    db.transaction(async (tx) => {
      // Lock in settlement order (order, then coupon). No Stripe calls under either lock.
      const [current] = await tx.select().from(schema.bookOrder).where(eq(schema.bookOrder.id, order.id)).for("update");
      if (current?.status !== "awaiting_payment" || current.checkoutAttempt !== order.checkoutAttempt) return false;
      const available = !couponCode || !!(await availableCoupon(tx, couponCode, input.bookId, true));
      await tx
        .update(schema.bookOrder)
        .set(
          available
            ? {
                checkoutSessionId: session.id,
                checkoutAttempt: attempt,
                placedBy: input.userId,
                ...price,
                priceCents,
                shippingCents,
                shippingSpeed: input.shippingSpeed,
                couponCode,
              }
            : {
                ...price,
                checkoutAttempt: attempt,
                checkoutSessionId: null,
                couponCode: null,
                shippingSpeed: null,
                shippingCents: null,
              },
        )
        .where(eq(schema.bookOrder.id, order.id));
      return available;
    }),
  );
  if (stored) return session.url;
  // Another request opened the attempt first: keep its session and close ours unless it's the same one.
  const [winner] = yield* Database.query((db) =>
    db.select().from(schema.bookOrder).where(eq(schema.bookOrder.id, order.id)),
  );
  if (winner?.checkoutSessionId !== session.id) yield* checkout.expire(session.id);
  if (!winner || winner.status !== "awaiting_payment") return null;
  if (!winner.checkoutSessionId) return yield* unavailableCoupon();
  if (!matches(winner))
    return yield* new InvalidInput({ message: "Another checkout opened. Check your order and try again." });
  return (yield* checkout.retrieve(winner.checkoutSessionId)).url;
});

/**
 * Settles a Checkout session (D64), from the webhook or the parent's return to the book; safe to run any number of
 * times. A paid session marks its order `paid` with the payer and the shipping address, orders the book, and starts
 * `book.make` (one per book, by its idempotency key). A second payment for an order already paid, or a payment for an
 * order that's gone, is refunded in full: there's nothing more to deliver for it.
 */
export const settleCheckout = Effect.fn("payments.settle")(function* (sessionId: string) {
  const { checkout } = yield* Payments;
  const session = yield* checkout.retrieve(sessionId);
  if (session.status === "expired") {
    yield* Database.query((db) =>
      db
        .update(schema.bookOrder)
        .set({ couponCode: null, checkoutSessionId: null })
        .where(
          and(
            eq(schema.bookOrder.checkoutSessionId, session.id),
            eq(schema.bookOrder.status, "awaiting_payment"),
            isNotNull(schema.bookOrder.couponCode),
          ),
        ),
    );
  }
  if (session.status !== "complete" || (!session.paid && !session.noPaymentRequired) || !session.orderId)
    return { paid: false };
  const orderId = session.orderId;
  const outcome = yield* Database.query((db) =>
    db.transaction(async (tx) => {
      const [order] = await tx.select().from(schema.bookOrder).where(eq(schema.bookOrder.id, orderId)).for("update");
      if (!order) return { kind: "orphan" as const };
      if (order.status === "awaiting_payment") {
        // Sessions already open at migration let Stripe choose shipping. New sessions pin it before redirect.
        const legacy = order.shippingCents === null && order.couponCode === null;
        const total = legacy ? order.priceCents + session.shippingCents : order.priceCents;
        if (
          session.id !== order.checkoutSessionId ||
          session.format !== order.format ||
          session.amountCents !== total ||
          session.currency !== order.currency ||
          (!legacy &&
            (session.shippingSpeed !== order.shippingSpeed || session.shippingCents !== order.shippingCents)) ||
          (total === 0 ? !order.couponCode || session.shippingSpeed !== "standard" : !session.paid)
        )
          return { kind: "mismatch" as const };
        if (order.couponCode) {
          await tx
            .update(schema.coupon)
            .set({ used: sql`${schema.coupon.used} + 1` })
            .where(eq(schema.coupon.code, order.couponCode));
        }
        const now = new Date();
        await tx
          .update(schema.bookOrder)
          .set({
            status: "paid",
            paidAt: now,
            format: session.format,
            shippingSpeed: session.shippingSpeed,
            priceCents: total,
            shippingCents: session.shippingCents,
            checkoutSessionId: session.id,
            paymentIntentId: session.paymentIntentId,
            payerEmail: session.email,
            shippingAddress: session.shipping,
          })
          .where(eq(schema.bookOrder.id, order.id));
        await tx
          .update(schema.book)
          .set({ status: "ordered", orderedAt: now })
          .where(and(eq(schema.book.id, order.bookId), eq(schema.book.status, "draft")));
        return { kind: "paid" as const, bookId: order.bookId };
      }
      if (order.status === "paid" && order.checkoutSessionId === session.id)
        return { kind: "paid" as const, bookId: order.bookId };
      return { kind: "duplicate" as const };
    }),
  );
  if (outcome.kind !== "paid") {
    yield* Effect.logError(`payment ${session.id} for order ${orderId} has nothing to pay for (${outcome.kind})`);
    if (session.paymentIntentId) yield* checkout.refund(session.paymentIntentId, `refund:${session.id}`);
    return { paid: false };
  }
  // The rest of D57's order, as `orderBook` does without payment. Both are safe to repeat after a crash.
  yield* syncBookPeople(outcome.bookId, { ordered: true });
  yield* Jobs.use((jobs) =>
    jobs.spawn(makeBook, { bookId: outcome.bookId }, { idempotencyKey: `book.make:${outcome.bookId}` }),
  );
  // Printing waits for payment and the operator's approval (D63); whichever comes last sends the book.
  yield* startPrinting(orderId, "paid");
  return { paid: true };
});

/**
 * Refunds a book's order in full when the operator refuses the book (Sid, 2026-12-11) and marks it `refunded`. Safe to
 * repeat: Stripe refunds once per idempotency key, and only a `paid` order changes. Answers whether the order is
 * refunded. An order with no payment intent (the emulator's), or a refund Stripe fails, stays `paid` for a refund by
 * hand, which Admin flags; the refusal itself stands either way.
 */
export const refundOrder = Effect.fn("payments.refundOrder")(function* (bookId: string) {
  const [order] = yield* Database.query((db) =>
    db
      .select({
        id: schema.bookOrder.id,
        status: schema.bookOrder.status,
        paymentIntentId: schema.bookOrder.paymentIntentId,
      })
      .from(schema.bookOrder)
      .where(eq(schema.bookOrder.bookId, bookId)),
  );
  if (order?.status === "refunded") return true;
  if (order?.status !== "paid" || !order.paymentIntentId) return false;
  const { checkout } = yield* Payments;
  const refunded = yield* checkout.refund(order.paymentIntentId, `refund:order:${order.id}`).pipe(
    Effect.as(true),
    Effect.catchDefect((cause) =>
      Effect.logError(`refunding order ${order.id} failed; refund it by hand`, cause).pipe(Effect.as(false)),
    ),
  );
  if (!refunded) return false;
  yield* Database.query((db) =>
    db
      .update(schema.bookOrder)
      .set({ status: "refunded", refundedAt: new Date() })
      .where(and(eq(schema.bookOrder.id, order.id), eq(schema.bookOrder.status, "paid"))),
  );
  return true;
});
