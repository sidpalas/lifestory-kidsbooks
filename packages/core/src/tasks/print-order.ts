// Sending a paid, approved book to the printer (D63), and recording what the printer reports.
//
// `print.submit` starts when the operator approves the book and again when payment marks its order paid
// (`startPrinting`), so whichever comes last finds both gates open. Nothing it does can print a book twice: the
// `print_order` row is unique per book order and claimed by one task, its files go to keys derived from its ID, and
// the provider finds a job it already made by our external ID before making one.
import { schema } from "@lifestory/db";
import { and, desc, eq, isNotNull, isNull, or, sql } from "drizzle-orm";
import { Effect, Schema } from "effect";

import { Auth, type SessionUser } from "../auth.ts";
import { decodeStoryManifest } from "../book-format/index.ts";
import type { PrintStatus, PrintView } from "../contracts.ts";
import { Database } from "../database.ts";
import { Forbidden, InvalidInput, type PrintFailed } from "../errors.ts";
import { defineTask, Jobs, step } from "../jobs.ts";
import { Mailer } from "../mailer.ts";
import { checkPrintReady } from "../print-ready.ts";
import {
  canMovePrint,
  makePrintFiles,
  printFileKey,
  type PrintJobState,
  printProduct,
  PrintProvider,
  type Shipment,
  shippingLevelFor,
  type PrintFormat,
  type ShippingLevel,
} from "../printing.ts";
import { ObjectStorage } from "../storage.ts";

/** Seven days, the longest a presigned S3 URL lives: Lulu fetches the files while it checks the job, minutes later. */
const FILE_URL_SECONDS = 7 * 24 * 60 * 60;

/**
 * The address payment collected (Stripe Checkout's shape: `{ name, phone, address: { line1, line2, city, state,
 * postal_code, country } }`), as a Shipment; null when anything a carrier needs is missing.
 */
const StripeShipping = Schema.Struct({
  name: Schema.NullOr(Schema.String),
  phone: Schema.NullOr(Schema.String),
  address: Schema.Struct({
    line1: Schema.NullOr(Schema.String),
    line2: Schema.optional(Schema.NullOr(Schema.String)),
    city: Schema.NullOr(Schema.String),
    state: Schema.optional(Schema.NullOr(Schema.String)),
    postal_code: Schema.NullOr(Schema.String),
    country: Schema.NullOr(Schema.String),
  }),
});

export const shipmentFrom = (value: unknown): Shipment | null => {
  const decoded = Schema.decodeUnknownOption(StripeShipping)(value);
  if (decoded._tag === "None") return null;
  const { name, phone, address } = decoded.value;
  if (!name || !phone || !address.line1 || !address.city || !address.postal_code || !address.country) return null;
  if (address.country === "US" && !address.state) return null;
  return {
    name,
    phone,
    street1: address.line1,
    street2: address.line2 || null,
    city: address.city,
    stateCode: address.state || null,
    postcode: address.postal_code,
    countryCode: address.country,
  };
};

/**
 * The paid order's shipping address. Payment owns `book_order.shipping_address` (thread T-01a26120); this is the one
 * place printing reads it, and only after `book_order.status` says `paid`, which nothing sets before that column
 * exists.
 */
const paidShipment = (bookOrderId: string) =>
  Database.query((db) =>
    db.execute<{ shipping_address: unknown }>(
      sql`select shipping_address from book_order where id = ${bookOrderId} and status = 'paid'`,
    ),
  ).pipe(Effect.map((result) => shipmentFrom(result.rows[0]?.shipping_address)));

/** What the order step decided: send it, or why not. */
type Prepared =
  | { readonly send: false; readonly reason: string }
  | {
      readonly send: true;
      readonly printOrderId: string;
      readonly familyId: string;
      readonly title: string;
      readonly proofKey: string;
      readonly trim: { readonly widthIn: number; readonly heightIn: number; readonly bleedIn: number };
      readonly pageCount: number;
      readonly format: PrintFormat;
      readonly shippingLevel: ShippingLevel;
    };

type PrintOrderValues = Omit<Partial<typeof schema.printOrder.$inferInsert>, "status">;

/** Writes fields other than the status; the status only changes through `movePrint`. */
const setOrder = (printOrderId: string, values: PrintOrderValues) =>
  Database.query((db) => db.update(schema.printOrder).set(values).where(eq(schema.printOrder.id, printOrderId)));

/**
 * Moves a print order from `from` to `to` if PRINT_TRANSITIONS allows it and the order is still `from`, writing
 * `values` with it; true when it moved. A writer that read a status someone else has since changed moves nothing.
 */
const movePrint = (printOrderId: string, from: PrintStatus, to: PrintStatus, values: PrintOrderValues = {}) =>
  canMovePrint(from, to)
    ? Database.query((db) =>
        db
          .update(schema.printOrder)
          .set({ ...values, status: to })
          .where(and(eq(schema.printOrder.id, printOrderId), eq(schema.printOrder.status, from)))
          .returning({ id: schema.printOrder.id }),
      ).pipe(Effect.map((rows) => rows.length > 0))
    : Effect.succeed(false);

const hold = (printOrderId: string, message: string) =>
  movePrint(printOrderId, "preparing", "held", { message }).pipe(Effect.as({ send: false, reason: message } as const));

/**
 * The gates and the print order: the book is approved, its order is paid, and it has an approved proof. Makes the
 * order's `print_order` row once; a rerun finds it. An order already past `preparing` isn't sent again.
 */
const prepare = (bookOrderId: string, taskId: string) =>
  Effect.gen(function* () {
    const provider = yield* PrintProvider;
    const [row] = yield* Database.query((db) =>
      db
        .select({
          bookId: schema.book.id,
          familyId: schema.book.familyId,
          title: schema.book.title,
          bookStatus: schema.book.status,
          orderStatus: schema.bookOrder.status,
          manifest: schema.storyVersion.manifest,
        })
        .from(schema.bookOrder)
        .innerJoin(schema.book, eq(schema.book.id, schema.bookOrder.bookId))
        .innerJoin(schema.storyVersion, eq(schema.storyVersion.id, schema.book.storyVersionId))
        .where(eq(schema.bookOrder.id, bookOrderId)),
    );
    if (!row) return { send: false, reason: "no such order" } satisfies Prepared;
    if (row.bookStatus !== "approved") return { send: false, reason: "the book isn't approved" } satisfies Prepared;
    if (row.orderStatus !== "paid") return { send: false, reason: "the order isn't paid" } satisfies Prepared;
    // Payment owns these columns (`book_order.format`, `shipping_speed`); read as JSON so a missing one is null.
    const choice = yield* Database.query((db) =>
      db.execute<{ format: string | null; shipping_speed: string | null }>(
        sql`select to_jsonb(o)->>'format' as format, to_jsonb(o)->>'shipping_speed' as shipping_speed from book_order o where id = ${bookOrderId}`,
      ),
    ).pipe(Effect.map((result) => result.rows[0]));
    const [proof] = yield* Database.query((db) =>
      db
        .select({ id: schema.proof.id, objectKey: schema.proof.objectKey, pageCount: schema.proof.pageCount })
        .from(schema.proof)
        .where(
          and(
            eq(schema.proof.bookId, row.bookId),
            isNotNull(schema.proof.approvedAt),
            eq(schema.proof.status, "ready"),
          ),
        )
        .orderBy(desc(schema.proof.approvedAt))
        .limit(1),
    );
    if (!proof?.objectKey || !proof.pageCount)
      return { send: false, reason: "the book has no approved proof" } satisfies Prepared;
    const printOrder = yield* Database.query(async (db) => {
      await db
        .insert(schema.printOrder)
        .values({
          id: `print_${crypto.randomUUID()}`,
          bookOrderId,
          bookId: row.bookId,
          proofId: proof.id,
          provider: provider.name,
        })
        .onConflictDoNothing({ target: schema.printOrder.bookOrderId });
      const [stored] = await db.select().from(schema.printOrder).where(eq(schema.printOrder.bookOrderId, bookOrderId));
      return stored!;
    });
    if (printOrder.status !== "preparing")
      return { send: false, reason: `already ${printOrder.status}` } satisfies Prepared;
    // Approval and payment may both start a task; only the one that claims the order goes on (a rerun of it too).
    const [claimed] = yield* Database.query((db) =>
      db
        .update(schema.printOrder)
        // The provider as configured now: an order held for want of one is sent with the one configured since.
        .set({ taskId, provider: provider.name })
        .where(
          and(
            eq(schema.printOrder.id, printOrder.id),
            eq(schema.printOrder.status, "preparing"),
            or(isNull(schema.printOrder.taskId), eq(schema.printOrder.taskId, taskId)),
          ),
        )
        .returning({ id: schema.printOrder.id }),
    );
    if (!claimed) return { send: false, reason: "another task is sending it" } satisfies Prepared;
    if (provider.name === "off") return yield* hold(printOrder.id, "No print provider is configured (PRINT_PROVIDER).");
    if (!(yield* paidShipment(bookOrderId)))
      return yield* hold(printOrder.id, "The order has no complete shipping address with a phone number.");
    const { trim } = yield* decodeStoryManifest(row.manifest).pipe(Effect.orDie);
    return {
      send: true,
      printOrderId: printOrder.id,
      familyId: row.familyId,
      title: row.title,
      proofKey: proof.objectKey,
      trim,
      pageCount: proof.pageCount,
      format: choice?.format === "hardcover" ? "hardcover" : "paperback",
      shippingLevel: shippingLevelFor(choice?.shipping_speed ?? null),
    } satisfies Prepared;
  });

/**
 * Records what the provider said about a job. A report of the order's own status (Lulu's CREATED, then UNPAID) updates
 * the provider's details; a move PRINT_TRANSITIONS allows makes it; anything else is stale and changes nothing.
 */
const applyJobState = (printOrderId: string, current: PrintStatus, state: PrintJobState) =>
  Effect.gen(function* () {
    const values: PrintOrderValues = {
      providerJobId: state.jobId,
      providerStatus: state.providerStatus,
      message: state.message,
      ...(state.trackingUrls.length > 0 ? { trackingUrls: [...state.trackingUrls] } : {}),
      ...(state.cost ? { cost: state.cost } : {}),
    };
    if (state.status === current) {
      yield* Database.query((db) =>
        db
          .update(schema.printOrder)
          .set(values)
          .where(and(eq(schema.printOrder.id, printOrderId), eq(schema.printOrder.status, current))),
      );
      return current;
    }
    const moved = yield* movePrint(printOrderId, current, state.status, {
      ...values,
      ...(state.status === "shipped" ? { shippedAt: new Date() } : {}),
    });
    return moved ? state.status : current;
  });

/**
 * A provider failure: one that asking again may fix fails the step, and Absurd retries the task; a final one (the
 * provider refused the request) becomes the reason to hold the order for the operator.
 */
const finalOrRetry = (error: PrintFailed) =>
  error.retryable
    ? Effect.die(new Error(error.message))
    : Effect.succeed({ send: false, reason: error.message } as const);

export const submitPrint = defineTask({
  name: "print.submit",
  params: Schema.Struct({ bookOrderId: Schema.String }),
  run: ({ bookOrderId }, ctx) =>
    Effect.gen(function* () {
      const order = yield* step(ctx, "order", prepare(bookOrderId, ctx.taskID));
      if (!order.send) return { sent: false, reason: order.reason };

      const files = yield* step(
        ctx,
        "files",
        Effect.gen(function* () {
          const provider = yield* PrintProvider;
          const storage = yield* ObjectStorage;
          const chosen = printProduct(order.trim, order.pageCount, order.format);
          if ("issues" in chosen) return yield* hold(order.printOrderId, chosen.issues.join("; "));
          const { product } = chosen;
          const cover = yield* provider.coverSize(product).pipe(Effect.catchTag("PrintFailed", finalOrRetry));
          if ("send" in cover) return yield* hold(order.printOrderId, cover.reason);
          const proof = yield* storage.get(order.proofKey).pipe(Effect.orDie);
          const made = yield* Effect.tryPromise(() => makePrintFiles(proof.body, product, cover)).pipe(
            Effect.catch((error) => hold(order.printOrderId, `Couldn't make the print files: ${error.message}`)),
          );
          if ("send" in made) return made;
          // The proof was print-ready when it was made (D35); an older, unflattened one isn't sent (D35, "Left for
          // print ordering").
          const report = yield* Effect.promise(() => checkPrintReady(made.interior, product.trim));
          if (report.issues.length > 0)
            return yield* hold(order.printOrderId, `The approved proof isn't print-ready: ${report.issues.join("; ")}`);
          const interiorKey = printFileKey(order.familyId, order.printOrderId, "interior");
          const coverKey = printFileKey(order.familyId, order.printOrderId, "cover");
          yield* storage.put(interiorKey, made.interior, "application/pdf").pipe(Effect.orDie);
          yield* storage.put(coverKey, made.cover, "application/pdf").pipe(Effect.orDie);
          const { shippingLevel } = order;
          yield* setOrder(order.printOrderId, {
            product: provider.productCode(product),
            interiorPages: product.interiorPages,
            interiorKey,
            coverKey,
            shippingLevel,
          });
          return {
            send: true,
            product,
            shippingLevel,
            interior: { key: interiorKey, md5: made.interiorMd5 },
            cover: { key: coverKey, md5: made.coverMd5 },
          } as const;
        }),
      );
      if (!files.send) return { sent: false, reason: files.reason };

      return yield* step(
        ctx,
        "submit",
        Effect.gen(function* () {
          const provider = yield* PrintProvider;
          const storage = yield* ObjectStorage;
          // Read here and never returned, so the address isn't copied into the task's stored step results.
          const shipTo = yield* paidShipment(bookOrderId);
          if (!shipTo) {
            yield* hold(order.printOrderId, "The order has no complete shipping address with a phone number.");
            return { sent: false, reason: "no shipping address" };
          }
          const url = (key: string) =>
            storage.presign(key, "GET", { expiresInSeconds: FILE_URL_SECONDS }).pipe(Effect.orDie);
          const submitted = yield* provider
            .submit({
              externalId: order.printOrderId,
              title: order.title,
              product: files.product,
              interior: { url: yield* url(files.interior.key), md5: files.interior.md5 },
              cover: { url: yield* url(files.cover.key), md5: files.cover.md5 },
              shipTo,
              shippingLevel: files.shippingLevel,
            })
            .pipe(Effect.catchTag("PrintFailed", finalOrRetry));
          if ("send" in submitted) {
            yield* hold(order.printOrderId, submitted.reason);
            return { sent: false, reason: submitted.reason };
          }
          const state = submitted;
          yield* setOrder(order.printOrderId, { submittedAt: new Date() });
          const status = yield* applyJobState(order.printOrderId, "preparing", state);
          return { sent: true, jobId: state.jobId, status };
        }),
      );
    }),
});

/**
 * Starts sending a book order to the printer, once per trigger: `approved` (book.release, after the operator's
 * approval), `paid` (payment, once the order is paid) and `proof` (the first proof approved). Each is harmless before
 * the other gates open: the task finds the book unapproved, the order unpaid, or no approved proof, and stops.
 */
export const startPrinting = (bookOrderId: string, trigger: "approved" | "paid" | "proof") =>
  Jobs.use((jobs) =>
    jobs.spawn(submitPrint, { bookOrderId }, { idempotencyKey: `print.submit:${bookOrderId}:${trigger}` }),
  );

/**
 * Records a provider's report about a job (its webhook, or `/__dev/print` for the fake): finds the print order by job
 * ID, moves it forward, and emails the family's owners once when it reaches the printer and once when it ships. A
 * report about an unknown job is ignored.
 */
export const recordPrintUpdate = Effect.fn("printing.update")(function* (provider: string, state: PrintJobState) {
  const [row] = yield* Database.query((db) =>
    db
      .select({
        id: schema.printOrder.id,
        status: schema.printOrder.status,
        bookId: schema.printOrder.bookId,
        familyId: schema.book.familyId,
        title: schema.book.title,
      })
      .from(schema.printOrder)
      .innerJoin(schema.book, eq(schema.book.id, schema.printOrder.bookId))
      .where(and(eq(schema.printOrder.provider, provider), eq(schema.printOrder.providerJobId, state.jobId))),
  );
  if (!row) return { known: false } as const;
  const status = yield* applyJobState(row.id, row.status, state);
  // Only the report that made the move sees a new status here, and no order moves back into either state, so each
  // email goes once. Other states send nothing: the operator writes about a problem, and the carrier about delivery.
  if (status === row.status || (status !== "in_production" && status !== "shipped"))
    return { known: true, status } as const;
  const owners = yield* Database.query((db) =>
    db
      .select({ email: schema.user.email })
      .from(schema.member)
      .innerJoin(schema.user, eq(schema.user.id, schema.member.userId))
      .where(and(eq(schema.member.organizationId, row.familyId), eq(schema.member.role, "owner"))),
  );
  const link = yield* Auth.use((auth) => Effect.succeed(auth.appUrl(`/books/${row.bookId}`)));
  const tracking = state.trackingUrls.length > 0 ? `\n\nTrack it: ${state.trackingUrls.join("\n")}` : "";
  const email =
    status === "in_production"
      ? {
          subject: "Your book is at the printer",
          text: `${row.title} is being printed. We'll email you again when it ships.`,
        }
      : { subject: `${row.title} is on its way`, text: `Your printed copy of ${row.title} has shipped.${tracking}` };
  yield* Effect.forEach(owners, ({ email: to }) => Mailer.use((mailer) => mailer.send({ to, ...email, link })));
  return { known: true, status } as const;
});

/** What the fake printer's webhook would say about a book's job (`/__dev/print`); unknown when it has no fake job. */
export const reportFakePrintStatus = Effect.fn("printing.fakeReport")(function* (
  bookId: string,
  status: PrintStatus,
  trackingUrls: ReadonlyArray<string>,
) {
  const [order] = yield* Database.query((db) =>
    db
      .select({ jobId: schema.printOrder.providerJobId, id: schema.printOrder.id })
      .from(schema.printOrder)
      .where(and(eq(schema.printOrder.bookId, bookId), eq(schema.printOrder.provider, "fake"))),
  );
  if (!order?.jobId) return { known: false } as const;
  return yield* recordPrintUpdate("fake", {
    jobId: order.jobId,
    externalId: order.id,
    status,
    providerStatus: status.toUpperCase(),
    message: null,
    trackingUrls,
    cost: null,
  });
});

const requireOperator = (user: Pick<SessionUser, "role">) =>
  user.role === "admin" ? Effect.void : Effect.fail(new Forbidden({ message: "Only the operator sees printing." }));

/** A book's printing for the operator's review page (D63): the order's payment status and the print order. */
export const printView = Effect.fn("printing.view")(function* (operator: SessionUser, bookId: string) {
  yield* requireOperator(operator);
  const [order] = yield* Database.query((db) =>
    db
      .select({ status: schema.bookOrder.status, priceCents: schema.bookOrder.priceCents })
      .from(schema.bookOrder)
      .where(eq(schema.bookOrder.bookId, bookId)),
  );
  const [print] = yield* Database.query((db) =>
    db.select().from(schema.printOrder).where(eq(schema.printOrder.bookId, bookId)),
  );
  return {
    orderStatus: order?.status ?? null,
    free: order?.priceCents === 0,
    printOrder: print
      ? {
          status: print.status,
          provider: print.provider,
          product: print.product,
          interiorPages: print.interiorPages,
          shippingLevel: print.shippingLevel,
          providerJobId: print.providerJobId,
          providerStatus: print.providerStatus,
          message: print.message,
          trackingUrls: [...print.trackingUrls],
          cost: print.cost ?? null,
          canResend: yield* canResend(print),
          updatedAt: print.updatedAt.toISOString(),
        }
      : null,
  } satisfies PrintView;
});

/**
 * Whether the operator may send a print order again: it never reached the provider (no job), and it's held, or the
 * task sending it gave up (its retries ran out). One the provider rejected or cancelled is settled with the provider,
 * never by sending the book again from here.
 */
export const canResend = (order: typeof schema.printOrder.$inferSelect) =>
  Effect.gen(function* () {
    if (order.providerJobId !== null) return false;
    if (order.status === "held") return true;
    if (order.status !== "preparing" || !order.taskId) return false;
    const taskId = order.taskId;
    const task = yield* Jobs.use((jobs) => jobs.status(taskId)).pipe(Effect.orElseSucceed(() => null));
    return task?.state === "failed" || task?.state === "cancelled";
  });

/** Sends a print order again (D63) once what stopped it is fixed: a provider configured, an address completed. */
export const resendPrint = Effect.fn("printing.resend")(function* (operator: SessionUser, bookId: string) {
  yield* requireOperator(operator);
  const [order] = yield* Database.query((db) =>
    db.select().from(schema.printOrder).where(eq(schema.printOrder.bookId, bookId)),
  );
  if (!order || !(yield* canResend(order)))
    return yield* new InvalidInput({ message: "Only a print order that never reached the printer can be sent again." });
  // A held order moves back to `preparing`; one whose task gave up stays `preparing` and only loses its claim.
  const reset =
    order.status === "held"
      ? yield* movePrint(order.id, "held", "preparing", { message: null, taskId: null })
      : yield* Database.query((db) =>
          db
            .update(schema.printOrder)
            .set({ taskId: null })
            .where(
              and(
                eq(schema.printOrder.id, order.id),
                eq(schema.printOrder.status, "preparing"),
                eq(schema.printOrder.taskId, order.taskId!),
              ),
            )
            .returning({ id: schema.printOrder.id }),
        ).pipe(Effect.map((rows) => rows.length > 0));
  if (!reset) return yield* new InvalidInput({ message: "The print order changed meanwhile. Reload and look again." });
  const held = { bookOrderId: order.bookOrderId };
  // A new task (the first one finished when it held the order); the provider's external ID still stops a second job.
  yield* Jobs.use((jobs) =>
    jobs.spawn(
      submitPrint,
      { bookOrderId: held.bookOrderId },
      { idempotencyKey: `print.submit:${held.bookOrderId}:${Date.now()}` },
    ),
  );
});
