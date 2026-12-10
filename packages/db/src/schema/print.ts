// Printing a paid, approved book (D63): one print order per book order, with everything the print provider reports.
// Payment owns `book_order` (its status, the shipping address); printing never writes there, and payment never writes
// here.
import { index, integer, jsonb, pgEnum, pgTable, text, timestamp } from "drizzle-orm/pg-core";

import { book, bookOrder } from "./books.ts";
import { proof } from "./proofs.ts";

/**
 * Where a print order is (D63): `preparing` until its files are made and sent, then whatever the provider reports,
 * moving only as PRINT_TRANSITIONS allows: `submitted` → `in_production` → `shipped` → `delivered`, or `rejected`, `canceled`, `failed`.
 * `held` means it can't be sent as configured (no print provider, or a book it can't print); the operator sees why.
 */
export const printOrderStatuses = [
  "preparing",
  "held",
  "submitted",
  "in_production",
  "shipped",
  "delivered",
  "rejected",
  "canceled",
  "failed",
] as const;

/** The database refuses any other value; the allowed moves are PRINT_TRANSITIONS in @lifestory/core. */
export const printStatus = pgEnum("print_status", printOrderStatuses);

export const printOrder = pgTable(
  "print_order",
  {
    /** Also the provider's `external_id`, so a retried submission finds the job it already made. */
    id: text("id").primaryKey(),
    /** One print order per book order: the idempotency key of the whole fulfilment. */
    bookOrderId: text("book_order_id")
      .notNull()
      .unique()
      .references(() => bookOrder.id, { onDelete: "cascade" }),
    bookId: text("book_id")
      .notNull()
      .references(() => book.id, { onDelete: "cascade" }),
    /** The approved proof it prints; a proof a print order names can't be deleted (D32). */
    proofId: text("proof_id")
      .notNull()
      .references(() => proof.id, { onDelete: "restrict" }),
    status: printStatus("status").notNull().default("preparing"),
    /** `fake` or `lulu`, and the provider's product code, such as Lulu's `0850X0850.FC.PRE.SS.080CW444.MXX`. */
    provider: text("provider").notNull(),
    product: text("product"),
    shippingLevel: text("shipping_level"),
    /** Interior pages sent, the cover not counted: the proof's pages after the cover, plus any blank pages added. */
    interiorPages: integer("interior_pages"),
    /** `families/<familyId>/print/<printOrderId>/interior.pdf` and `cover.pdf`, made from the approved proof. */
    interiorKey: text("interior_key"),
    coverKey: text("cover_key"),
    /**
     * The `print.submit` task sending it. Approval and payment each start one, whichever comes last finding both gates
     * open, so the first to claim the order sends it and any other stops: two can never both reach the provider.
     */
    taskId: text("task_id"),
    providerJobId: text("provider_job_id"),
    /** The provider's own status name, as last reported, such as `PRODUCTION_DELAYED`. */
    providerStatus: text("provider_status"),
    /** Why it's held, rejected or failed, in the provider's words when it gave any. */
    message: text("message"),
    trackingUrls: jsonb("tracking_urls").$type<ReadonlyArray<string>>().notNull().default([]),
    /** What the provider charges us, as it reported it, in its currency. */
    cost: jsonb("cost").$type<{ readonly currency: string; readonly total: string } | null>(),
    submittedAt: timestamp("submitted_at", { withTimezone: true }),
    shippedAt: timestamp("shipped_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (t) => [index("print_order_book_idx").on(t.bookId), index("print_order_job_idx").on(t.provider, t.providerJobId)],
);
