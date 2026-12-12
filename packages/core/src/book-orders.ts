// The operator's overview of every ordered book (`/admin/books`): from "Make my book" to the family's door, in one
// list. It stores nothing of its own: each row reads the book's status (D57), its order's payment (D64), the approved
// proof, and the print order (D63), and `bookStage` says what those mean together.
import { schema } from "@lifestory/db";
import { and, eq, inArray, isNotNull, max } from "drizzle-orm";
import { Effect } from "effect";

import type { SessionUser } from "./auth.ts";
import type { BookStage, OrderedBook, PrintStatus } from "./contracts.ts";
import { Database } from "./database.ts";
import { Forbidden, NotFound } from "./errors.ts";
import { canResend } from "./tasks/print-order.ts";

/** How long an approved, paid book may go without a print order before the overview flags it. */
export const PRINT_START_GRACE_MS = 60 * 60 * 1000;

export interface StageFacts {
  readonly bookStatus: string;
  readonly orderStatus: string;
  readonly free?: boolean;
  readonly proofApproved: boolean;
  readonly reviewedAt: Date | null;
  readonly print: {
    readonly status: PrintStatus;
    readonly message: string | null;
    readonly canResend: boolean;
  } | null;
}

type Stage = Pick<OrderedBook, "stage" | "label" | "waitingOn" | "attention">;

const stage = (
  name: BookStage,
  label: string,
  waitingOn: OrderedBook["waitingOn"],
  attention: string | null = null,
): Stage => ({ stage: name, label, waitingOn, attention });

/**
 * Where an ordered book stands and who acts next, from its authoritative rows. The book's status decides until the
 * operator approves it; after that, payment, the approved proof and the print order do.
 */
export const bookStage = (facts: StageFacts, now: Date): Stage => {
  const paid = facts.orderStatus === "paid";
  if (facts.orderStatus === "awaiting_payment") return stage("checkout", "Checkout open, not paid yet", "family");
  switch (facts.bookStatus) {
    case "draft":
    case "ordered":
    case "making":
      return stage("making", "Pages being drawn", "lifestory");
    case "changes":
      return stage("changes", "Family changing pages and checking the proof", "family");
    case "in_review":
      return stage("review", "Waiting for our review", "operator", "Review the book");
    case "refused":
      return stage(
        "refused",
        facts.orderStatus === "refunded" ? "Refused and refunded" : "Refused; the family has our reasons",
        null,
        paid && !facts.free ? "Paid for but refused and not refunded: refund it in Stripe's dashboard" : null,
      );
  }
  // Approved: the printing gates (print.submit's) in the order it checks them.
  if (!paid)
    return stage(
      "printing",
      "Approved, not paid",
      "operator",
      `The order is ${facts.orderStatus}, not paid: it won't print until it is`,
    );
  if (!facts.proofApproved)
    return stage("printing", "Approved, no approved proof", "operator", "No approved proof: it can't print");
  const print = facts.print;
  if (!print) {
    const late = facts.reviewedAt !== null && now.getTime() - facts.reviewedAt.getTime() > PRINT_START_GRACE_MS;
    return stage(
      "printing",
      "Approved, not sent to the printer yet",
      "lifestory",
      late ? "Still no print order an hour after approval" : null,
    );
  }
  switch (print.status) {
    case "preparing":
      return print.canResend
        ? stage("printing", "Sending to the printer gave up", "operator", "Send it to the printer again")
        : stage("printing", "Being sent to the printer", "lifestory");
    case "held":
      return stage("printing", "Held: not sent to the printer", "operator", print.message ?? "Held");
    case "submitted":
      return stage("printing", "With the printer, before production", "printer");
    case "in_production":
      return stage("printing", "Being printed", "printer");
    case "shipped":
      return stage("shipped", "Shipped", "carrier");
    case "delivered":
      return stage("delivered", "Delivered", null);
    case "rejected":
      return stage("printing", "Rejected by the printer", "operator", print.message ?? "Rejected by the printer");
    case "canceled":
      return stage("printing", "Cancelled at the printer", "operator", print.message ?? "Cancelled at the printer");
    case "failed":
      return stage("printing", "Failed at the printer", "operator", print.message ?? "Failed at the printer");
  }
};

const requireOperator = (user: Pick<SessionUser, "role">) =>
  user.role === "admin" ? Effect.void : Effect.fail(new Forbidden({ message: "Only the operator sees every order." }));

const iso = (date: Date | null) => date?.toISOString() ?? null;

/** Every book with an order, those needing the operator first, then the most recently changed. */
export const listOrderedBooks = Effect.fn("bookOrders.list")(function* (operator: SessionUser) {
  yield* requireOperator(operator);
  const rows = yield* Database.query((db) =>
    db
      .select({
        book: {
          id: schema.book.id,
          title: schema.book.title,
          status: schema.book.status,
          reviewedAt: schema.book.reviewedAt,
          updatedAt: schema.book.updatedAt,
          hiddenAt: schema.book.adminHiddenAt,
        },
        familyName: schema.organization.name,
        order: schema.bookOrder,
        print: schema.printOrder,
      })
      .from(schema.bookOrder)
      .innerJoin(schema.book, eq(schema.book.id, schema.bookOrder.bookId))
      .innerJoin(schema.organization, eq(schema.organization.id, schema.book.familyId))
      .leftJoin(schema.printOrder, eq(schema.printOrder.bookOrderId, schema.bookOrder.id)),
  );
  const approvals =
    rows.length === 0
      ? []
      : yield* Database.query((db) =>
          db
            .select({ bookId: schema.proof.bookId, approvedAt: max(schema.proof.approvedAt) })
            .from(schema.proof)
            .where(
              and(
                inArray(
                  schema.proof.bookId,
                  rows.map((row) => row.book.id),
                ),
                isNotNull(schema.proof.approvedAt),
              ),
            )
            .groupBy(schema.proof.bookId),
        );
  const now = new Date();
  const books = yield* Effect.forEach(rows, ({ book, familyName, order, print }) =>
    Effect.gen(function* () {
      const approvedAt = approvals.find((row) => row.bookId === book.id)?.approvedAt ?? null;
      const facts: StageFacts = {
        bookStatus: book.status,
        orderStatus: order.status,
        free: order.priceCents === 0,
        proofApproved: approvedAt !== null,
        reviewedAt: book.reviewedAt,
        print: print && { status: print.status, message: print.message, canResend: yield* canResend(print) },
      };
      const updatedAt = Math.max(book.updatedAt.getTime(), order.updatedAt.getTime(), print?.updatedAt.getTime() ?? 0);
      return {
        bookId: book.id,
        title: book.title,
        familyName,
        bookStatus: book.status,
        ...bookStage(facts, now),
        order: {
          status: order.status,
          priceCents: order.priceCents,
          currency: order.currency,
          format: order.format,
          shippingSpeed: order.shippingSpeed,
          paidAt: iso(order.paidAt),
          createdAt: order.createdAt.toISOString(),
        },
        proofApprovedAt: approvedAt && new Date(approvedAt).toISOString(),
        reviewedAt: iso(book.reviewedAt),
        print: print && {
          status: print.status,
          provider: print.provider,
          providerJobId: print.providerJobId,
          providerStatus: print.providerStatus,
          message: print.message,
          trackingUrls: [...print.trackingUrls],
          cost: print.cost ?? null,
          submittedAt: iso(print.submittedAt),
          shippedAt: iso(print.shippedAt),
        },
        updatedAt: new Date(updatedAt).toISOString(),
        hiddenAt: iso(book.hiddenAt),
      } satisfies OrderedBook;
    }),
  );
  return books.toSorted(
    (a, b) => Number(b.attention !== null) - Number(a.attention !== null) || b.updatedAt.localeCompare(a.updatedAt),
  );
});

/**
 * Hides an ordered book from Admin's lists, or shows it again (`hidden: false`). Only Admin reads it: the book, its
 * order and its printing carry on as before, so a real order hidden by mistake still prints and ships.
 */
export const setBookHidden = Effect.fn("bookOrders.setHidden")(function* (
  operator: SessionUser,
  input: { readonly bookId: string; readonly hidden: boolean },
) {
  yield* requireOperator(operator);
  const [row] = yield* Database.query((db) =>
    db
      .update(schema.book)
      .set(
        input.hidden
          ? { adminHiddenAt: new Date(), adminHiddenBy: operator.id }
          : { adminHiddenAt: null, adminHiddenBy: null },
      )
      .where(eq(schema.book.id, input.bookId))
      .returning({ id: schema.book.id }),
  );
  if (!row) return yield* new NotFound({ entity: "book", id: input.bookId });
});
