// A photo book's steps (D56, D57, D58), as the parent and the operator take them. Each is one transaction plus, where
// drawing follows, a spawned task; the tasks are in tasks/photo-books.ts. The family's role checks are the same as
// for every book; the operator reads and decides family books only through `reviewBook` and `decideBook` here.
import { schema } from "@lifestory/db";
import { and, asc, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import { Effect, Schema } from "effect";

import { Auth, type SessionUser } from "./auth.ts";
import { composePage, pageText, resolveText } from "./book-format/index.ts";
import { bookFlow, bookProofContent, currentConsent, loadBook, refreshBookProof, sampleScene } from "./books.ts";
import { AppConfig } from "./config.ts";
import {
  type BookFormat,
  type ShippingSpeed,
  consentStatements,
  LookChoices,
  canChangePage,
  MAX_PAGE_CHANGES,
  MAX_SHEET_DRAWS,
  PAGE_CHANGE_VERSIONS,
  type PageChangeChip,
  pageChangeChips,
  pageChangeNote,
  type PhotoPose,
  policyVersion,
  ProofContent,
} from "./contracts.ts";
import { Database } from "./database.ts";
import { Forbidden, InvalidInput, NotFound } from "./errors.ts";
import { requireFamilyAccess } from "./families.ts";
import { figureRules } from "./figure.ts";
import { Jobs } from "./jobs.ts";
import { Mailer } from "./mailer.ts";
import { couponPrice, Payments, refundOrder, startCheckout } from "./payments.ts";
import { releaseUpload, reserveUpload } from "./photo-uploads.ts";
import { printIssues } from "./printing.ts";
import { proofPageText, sameProofContent } from "./proofs.ts";
import { ObjectStorage } from "./storage.ts";
import {
  checkPhoto,
  deleteBookPhotos,
  drawPage,
  drawSample,
  drawLikenessSheet,
  photoObjectKey,
  releaseBook,
} from "./tasks/photo-books.ts";

/** The longest photo the server takes; the browser resizes to at most 1536 px first (D56). */
export const MAX_PHOTO_BYTES = 8 * 1024 * 1024;
const PHOTO_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);

const editableBook = Effect.fn("bookFlow.editable")(function* (userId: string, bookId: string) {
  const book = yield* loadBook(bookId);
  yield* requireFamilyAccess(userId, book.familyId, "edit");
  return book;
});

const requireStatus = (book: { readonly status: string }, statuses: ReadonlyArray<string>, message: string) =>
  statuses.includes(book.status) ? Effect.void : Effect.fail(new InvalidInput({ message }));

/** The parent's consent at the photo step (D58): the required statements, and the optional photo review (D56). */
export const recordConsent = Effect.fn("bookFlow.consent")(function* (
  userId: string,
  input: { readonly bookId: string; readonly statements: ReadonlyArray<string> },
) {
  const book = yield* editableBook(userId, input.bookId);
  yield* requireStatus(book, ["draft"], "This book is already ordered.");
  const { dataRetention } = yield* AppConfig;
  const missing = consentStatements(dataRetention).filter((s) => s.required && !input.statements.includes(s.id));
  if (missing.length > 0) return yield* new InvalidInput({ message: "Tick each statement to go on." });
  const statements = consentStatements(dataRetention)
    .filter((s) => input.statements.includes(s.id))
    .map((s) => s.id);
  const photoReview = statements.includes("photo-review");
  const id = `consent_${crypto.randomUUID()}`;
  yield* Database.query((db) =>
    db.transaction(async (tx) => {
      await tx.insert(schema.consent).values({
        id,
        userId,
        familyId: book.familyId,
        bookId: book.id,
        statements,
        photoReview,
        policyVersion: policyVersion(dataRetention),
      });
      await tx.update(schema.book).set({ photoReview }).where(eq(schema.book.id, book.id));
      await tx.update(schema.bookLikeness).set({ consentId: id }).where(eq(schema.bookLikeness.bookId, book.id));
      await tx.update(schema.bookPosePhoto).set({ consentId: id }).where(eq(schema.bookPosePhoto.bookId, book.id));
    }),
  );
  return { id };
});

/**
 * Withdraws the photo review opt-in (D56): possible until the operator approves, and it deletes any photo the order
 * kept at once. Recorded as a new consent row without the statement.
 */
export const withdrawPhotoReview = Effect.fn("bookFlow.withdrawPhotoReview")(function* (
  userId: string,
  bookId: string,
) {
  const book = yield* editableBook(userId, bookId);
  if (!book.photoReview) return;
  const { dataRetention } = yield* AppConfig;
  yield* requireStatus(
    book,
    ["draft", "ordered", "making", "changes", "in_review"],
    "The book is already decided, so its photos are gone.",
  );
  yield* Database.query((db) =>
    db.transaction(async (tx) => {
      await tx.insert(schema.consent).values({
        id: `consent_${crypto.randomUUID()}`,
        userId,
        familyId: book.familyId,
        bookId,
        statements: consentStatements(dataRetention)
          .filter((s) => s.required)
          .map((s) => s.id),
        photoReview: false,
        policyVersion: policyVersion(dataRetention),
      });
      await tx.update(schema.book).set({ photoReview: false }).where(eq(schema.book.id, bookId));
    }),
  );
  if (book.status !== "draft") yield* deleteBookPhotos(book.familyId, bookId).pipe(Effect.orDie);
});

/** A person's likeness row and their name, for the per-person checks of the photo and sheet steps. */
const likenessOf = (bookId: string, slotId: string) =>
  Database.query((db) =>
    db
      .select({
        name: schema.bookCast.name,
        photoKey: schema.bookLikeness.photoKey,
        checkStatus: schema.bookLikeness.checkStatus,
        sheetKey: schema.bookLikeness.sheetKey,
        draws: schema.bookLikeness.draws,
        drawing: schema.bookLikeness.drawing,
      })
      .from(schema.bookCast)
      .leftJoin(
        schema.bookLikeness,
        and(
          eq(schema.bookLikeness.bookId, schema.bookCast.bookId),
          eq(schema.bookLikeness.slotId, schema.bookCast.slotId),
        ),
      )
      .where(and(eq(schema.bookCast.bookId, bookId), eq(schema.bookCast.slotId, slotId))),
  ).pipe(Effect.map(([row]) => row));

/**
 * Stores a role's photo and starts its check (D56). The parent consents first; a new photo replaces the role's
 * earlier one, whose object is deleted, along with that person's sheet: "Draw {name}" draws it again, which uses one
 * of their drawings, so a person whose drawings are used up takes no new photo. Each stored photo counts toward the
 * account's upload limits (D59).
 */
export const uploadPhoto = Effect.fn("bookFlow.uploadPhoto")(function* (
  userId: string,
  input: {
    readonly bookId: string;
    readonly slotId: string;
    readonly fileName: string;
    readonly contentType: string;
    readonly body: Uint8Array;
    /** An extra photo's pose (D56); absent for the main photo. */
    readonly pose?: PhotoPose;
  },
) {
  const book = yield* editableBook(userId, input.bookId);
  yield* requireStatus(book, ["draft"], "This book is already ordered, so its photos can't change.");
  if (!book.manifest.characterSlots.some((slot) => slot.slotId === input.slotId))
    return yield* new NotFound({ entity: "role", id: input.slotId });
  if (!PHOTO_TYPES.has(input.contentType))
    return yield* new InvalidInput({ message: "Upload a JPEG, PNG or WebP photo." });
  if (input.body.byteLength > MAX_PHOTO_BYTES) return yield* new InvalidInput({ message: "The photo is too large." });
  const consent = yield* currentConsent(book.id);
  if (!consent) return yield* new InvalidInput({ message: "Agree to how photos are used before uploading." });
  const person = yield* likenessOf(book.id, input.slotId);
  if (person?.drawing) return yield* new InvalidInput({ message: `Wait for ${person.name}'s drawing to finish.` });
  if (person && (person.draws ?? 0) >= MAX_SHEET_DRAWS)
    return yield* new InvalidInput({
      message: `You've used all ${MAX_SHEET_DRAWS} drawings of ${person.name}, so their photo can't change.`,
    });

  const uploadId = `up_${crypto.randomUUID()}`;
  yield* reserveUpload(userId, { id: uploadId, bookId: book.id });
  const key = photoObjectKey(book.familyId, book.id, input.slotId, uploadId);
  const storage = yield* ObjectStorage;
  yield* storage.put(key, input.body, input.contentType).pipe(
    Effect.orDie,
    Effect.onError(() => releaseUpload(uploadId)),
  );
  if (input.pose) {
    // An extra photo replaces only its pose's earlier photo; the sheet changes once it passes (photo.check).
    const pose = input.pose;
    const [previous] = yield* Database.query((db) =>
      db
        .select({ photoKey: schema.bookPosePhoto.photoKey })
        .from(schema.bookPosePhoto)
        .where(
          and(
            eq(schema.bookPosePhoto.bookId, book.id),
            eq(schema.bookPosePhoto.slotId, input.slotId),
            eq(schema.bookPosePhoto.pose, pose),
          ),
        ),
    );
    const values = {
      photoKey: key,
      uploadId,
      photoDeletedAt: null,
      checkStatus: "checking" as const,
      check: null,
      consentId: consent.id,
    };
    yield* Database.query((db) =>
      db
        .insert(schema.bookPosePhoto)
        .values({ bookId: book.id, slotId: input.slotId, pose, ...values })
        .onConflictDoUpdate({
          target: [schema.bookPosePhoto.bookId, schema.bookPosePhoto.slotId, schema.bookPosePhoto.pose],
          set: values,
        }),
    );
    if (previous?.photoKey) yield* storage.delete(previous.photoKey).pipe(Effect.ignore);
  } else {
    const [previous] = yield* Database.query((db) =>
      db
        .select({ photoKey: schema.bookLikeness.photoKey })
        .from(schema.bookLikeness)
        .where(and(eq(schema.bookLikeness.bookId, book.id), eq(schema.bookLikeness.slotId, input.slotId))),
    );
    const values = {
      photoKey: key,
      uploadId,
      photoDeletedAt: null,
      checkStatus: "checking" as const,
      check: null,
      consentId: consent.id,
      sheetKey: null,
      expressionsKey: null,
    };
    yield* Database.query((db) =>
      db.transaction(async (tx) => {
        await tx
          .insert(schema.bookLikeness)
          .values({ bookId: book.id, slotId: input.slotId, ...values })
          .onConflictDoUpdate({ target: [schema.bookLikeness.bookId, schema.bookLikeness.slotId], set: values });
        // A new photo means a new sheet for this person; nobody else changes.
        await tx.update(schema.book).set({ likenessStatus: "waiting" }).where(eq(schema.book.id, book.id));
      }),
    );
    if (previous?.photoKey) yield* storage.delete(previous.photoKey).pipe(Effect.ignore);
  }
  yield* Jobs.use((jobs) =>
    jobs.spawn(
      checkPhoto,
      {
        bookId: book.id,
        slotId: input.slotId,
        uploadId,
        fileName: input.fileName,
        ...(input.pose ? { pose: input.pose } : {}),
      },
      { idempotencyKey: `photo.check:${uploadId}` },
    ),
  );
  return { uploadId };
});

/**
 * The parent confirms or corrects how a person looks (D56, Sid 2026-11-25): each attribute they set goes over what
 * the photo showed; an attribute left out comes from the photo. Only before the person's first sheet: after it, a
 * note on the sheet changes them.
 */
export const setLook = Effect.fn("bookFlow.setLook")(function* (
  userId: string,
  input: { readonly bookId: string; readonly slotId: string; readonly look: LookChoices },
) {
  const book = yield* editableBook(userId, input.bookId);
  yield* requireStatus(book, ["draft"], "This book is already ordered.");
  const person = yield* likenessOf(book.id, input.slotId);
  if (!person) return yield* new NotFound({ entity: "role", id: input.slotId });
  if (person.drawing || person.sheetKey)
    return yield* new InvalidInput({
      message: `${person.name} is drawn already: write what to change about them under their sheet.`,
    });
  yield* Database.query((db) =>
    db
      .update(schema.bookCast)
      .set({ look: input.look as Record<string, string | boolean> })
      .where(and(eq(schema.bookCast.bookId, book.id), eq(schema.bookCast.slotId, input.slotId))),
  );
});

/**
 * Draws one person's sheet (D56): "Preview my family" once their photo has passed and they have no sheet
 * (the first, or after a new photo), a note on their current sheet, which edits it, or "Draw {name} again" with no
 * note, a fresh sheet from the same photos (D62). Each uses one of the person's MAX_SHEET_DRAWS drawings; nobody
 * else's sheet changes.
 */
export const drawSheet = Effect.fn("bookFlow.drawSheet")(function* (
  userId: string,
  input: { readonly bookId: string; readonly slotId: string; readonly note?: string; readonly firstOnly?: boolean },
) {
  const book = yield* editableBook(userId, input.bookId);
  yield* requireStatus(book, ["draft"], "This book is already ordered.");
  const person = yield* likenessOf(book.id, input.slotId);
  if (!person) return yield* new NotFound({ entity: "role", id: input.slotId });
  if (input.firstOnly && (person.sheetKey || person.drawing)) return { draw: person.draws };
  if (person.checkStatus !== "passed" || !person.photoKey)
    return yield* new InvalidInput({ message: `Add a photo of ${person.name} that passes the check first.` });
  if (person.drawing) return yield* new InvalidInput({ message: `${person.name} is being drawn already.` });
  const [checking] = yield* Database.query((db) =>
    db
      .select({ pose: schema.bookPosePhoto.pose })
      .from(schema.bookPosePhoto)
      .where(
        and(
          eq(schema.bookPosePhoto.bookId, book.id),
          eq(schema.bookPosePhoto.slotId, input.slotId),
          eq(schema.bookPosePhoto.checkStatus, "checking"),
        ),
      ),
  );
  if (checking) return yield* new InvalidInput({ message: `Wait for the check of ${person.name}'s photos to finish.` });
  if ((person.draws ?? 0) >= MAX_SHEET_DRAWS)
    return yield* new InvalidInput({ message: `You've used all ${MAX_SHEET_DRAWS} drawings of ${person.name}.` });
  // With a sheet, no note is "Draw again" (D62): a fresh sheet from the same photos, the way the first was drawn.
  const note = person.sheetKey ? (input.note ?? "").trim().slice(0, 300) : "";
  const draw = (person.draws ?? 0) + 1;
  // Only one drawing starts per person: the update matches only while nobody else started it meanwhile.
  const started = yield* Database.query((db) =>
    db.transaction(async (tx) => {
      const rows = await tx
        .update(schema.bookLikeness)
        .set({
          draws: draw,
          drawing: true,
          ...(note
            ? { notes: sql`${schema.bookLikeness.notes} || ${JSON.stringify([{ round: draw, note }])}::jsonb` }
            : {}),
        })
        .where(
          and(
            eq(schema.bookLikeness.bookId, book.id),
            eq(schema.bookLikeness.slotId, input.slotId),
            eq(schema.bookLikeness.drawing, false),
            eq(schema.bookLikeness.draws, draw - 1),
          ),
        )
        .returning({ slotId: schema.bookLikeness.slotId });
      if (rows.length > 0)
        await tx.update(schema.book).set({ likenessStatus: "drawing" }).where(eq(schema.book.id, book.id));
      return rows.length > 0;
    }),
  );
  if (!started) return yield* new InvalidInput({ message: `${person.name} is being drawn already.` });
  const drawId = `d${draw}-${crypto.randomUUID().slice(0, 8)}`;
  yield* Jobs.use((jobs) =>
    jobs.spawn(
      drawLikenessSheet,
      { bookId: book.id, slotId: input.slotId, draw, drawId },
      { idempotencyKey: `likeness.sheet:${book.id}:${input.slotId}:${drawId}` },
    ),
  );
  return { draw };
});

/** The client can request only the story's chosen scene. Never replace the reservation, even after a redraw. */
export const requestSample = Effect.fn("bookFlow.requestSample")(function* (userId: string, bookId: string) {
  const book = yield* editableBook(userId, bookId);
  yield* requireStatus(book, ["draft"], "This book is already ordered.");
  const scene = sampleScene(book);
  if (!scene || book.likenessStatus !== "ready" || !(yield* currentConsent(bookId)))
    return yield* new InvalidInput({ message: "This sample isn't available yet." });
  if (book.sample && book.sample.status !== "drawing") return;
  if (!book.sample) {
    const { page, slotId } = scene;
    const [person] = yield* Database.query((db) =>
      db
        .select()
        .from(schema.bookLikeness)
        .where(and(eq(schema.bookLikeness.bookId, bookId), eq(schema.bookLikeness.slotId, slotId))),
    );
    if (!person?.sheetKey || person.drawing)
      return yield* new InvalidInput({ message: "Finish drawing your characters first." });
    const sample: schema.BookSample = {
      pageId: page.pageId,
      slotId,
      sheetKey: person.sheetKey,
      expressionsKey: person.expressionsKey,
      status: "drawing",
      figure: null,
    };
    yield* Database.query((db) =>
      db
        .update(schema.book)
        .set({ sample })
        .where(
          and(
            eq(schema.book.id, bookId),
            eq(schema.book.status, "draft"),
            eq(schema.book.likenessStatus, "ready"),
            isNull(schema.book.sample),
          ),
        ),
    );
  }
  // A retry after a lost enqueue response finds the same task and the same frozen inputs.
  yield* Jobs.use((jobs) => jobs.spawn(drawSample, { bookId }, { idempotencyKey: `book.sample:${bookId}` }));
});

export const quoteCoupon = Effect.fn("bookFlow.quoteCoupon")(function* (
  userId: string,
  input: { bookId: string; code: string; format: BookFormat },
) {
  const book = yield* editableBook(userId, input.bookId);
  yield* requireStatus(book, ["draft"], "This book is already ordered.");
  return yield* couponPrice(book.id, input.code, input.format);
});

/**
 * "Make my book" (D57): opens Stripe Checkout for the order (D64) and answers its URL, or null when nothing is left to
 * pay; the book is ordered once the payment settles (`settleCheckout`). Every sheet must be drawn, and the printer must
 * take the book.
 */
export const orderBook = Effect.fn("bookFlow.order")(function* (
  userId: string,
  input: {
    bookId: string;
    format: BookFormat;
    shippingSpeed: ShippingSpeed;
    code: string | null;
    expectedTotal: number;
  },
) {
  const { bookId, format } = input;
  const book = yield* editableBook(userId, bookId);
  if (book.status !== "draft") return { checkoutUrl: null };
  if (book.likenessStatus !== "ready")
    return yield* new InvalidInput({ message: "Wait for the characters to be drawn first." });
  const { checkout } = yield* Payments;
  // Nobody pays for a book we can't print (D63): its size, pages and format must be ones the printer takes.
  const issues = printIssues(book.manifest.trim, book.manifest.pages.length, format);
  if (issues.length > 0)
    return yield* new InvalidInput({ message: `We can't print this book yet: ${issues.join("; ")}.` });
  if (!(yield* currentConsent(book.id)))
    return yield* new InvalidInput({ message: "Reload the book and agree to the current terms before checkout." });
  return { checkoutUrl: yield* startCheckout(checkout, { ...input, userId }) };
});

/**
 * A parent's change to one page (D57): redraws its figures from the approved sheet with the parent's feedback, as two
 * new versions, 2 and 3 (D62): the chips they picked, each a fixed instruction, then their own words. At most 3 pages
 * per book, once each, plus one more on each page the operator sent back with a note (`canChangePage`); the parent then
 * keeps the original or either new version. The chips are stored with the change.
 */
export const requestPageChange = Effect.fn("bookFlow.pageChange")(function* (
  userId: string,
  input: {
    readonly bookId: string;
    readonly pageId: string;
    readonly note: string;
    readonly chips?: ReadonlyArray<PageChangeChip>;
  },
) {
  const book = yield* editableBook(userId, input.bookId);
  yield* requireStatus(book, ["changes"], "Pages can be changed once the book is drawn, before it's sent for review.");
  const note = input.note.trim().slice(0, 300);
  // A narrower likeness chip implies "doesn't look like them".
  const picked = new Set(input.chips ?? []);
  for (const chip of pageChangeChips) if ("parent" in chip && picked.has(chip.id)) picked.add(chip.parent);
  const chips = pageChangeChips.filter((chip) => picked.has(chip.id)).map((chip) => chip.id);
  if (note.length === 0 && chips.length === 0)
    return yield* new InvalidInput({ message: "Pick what's wrong, or say what to change on the page." });
  const pages = yield* Database.query((db) =>
    db.select().from(schema.bookPage).where(eq(schema.bookPage.bookId, book.id)),
  );
  const page = pages.find((candidate) => candidate.pageId === input.pageId);
  if (!page) return yield* new NotFound({ entity: "page", id: input.pageId });
  if (!canChangePage(page, pages))
    return yield* new InvalidInput({
      message:
        page.latestVersion > 1
          ? "This page was changed already."
          : `You've changed ${MAX_PAGE_CHANGES} pages, the most a book allows.`,
    });
  const versions = Array.from({ length: PAGE_CHANGE_VERSIONS }, (_, index) => page.latestVersion + 1 + index);
  // Only one change starts per page: the update matches only while the page is still unchanged.
  const [started] = yield* Database.query((db) =>
    db
      .update(schema.bookPage)
      .set({
        latestVersion: versions.at(-1)!,
        ready: false,
        changeNote: note || null,
        changeChips: chips,
        ...(page.reviewChange === "open" ? { reviewChange: "used" } : {}),
      })
      .where(
        and(
          eq(schema.bookPage.bookId, book.id),
          eq(schema.bookPage.pageId, input.pageId),
          eq(schema.bookPage.latestVersion, page.latestVersion),
        ),
      )
      .returning({ pageId: schema.bookPage.pageId }),
  );
  if (!started) return yield* new InvalidInput({ message: "This page was changed already." });
  const prompt = pageChangeNote(chips, note);
  yield* Effect.forEach(
    versions,
    (version) =>
      Jobs.use((jobs) =>
        jobs.spawn(
          drawPage,
          { bookId: book.id, pageId: input.pageId, version, note: prompt },
          { idempotencyKey: `page.figure:${book.id}:${input.pageId}:v${version}` },
        ),
      ),
    { discard: true },
  );
});

/** Keeps the original drawing of a changed page, or uses the new one (D57). */
export const choosePageVersion = Effect.fn("bookFlow.chooseVersion")(function* (
  userId: string,
  input: { readonly bookId: string; readonly pageId: string; readonly version: number },
) {
  const book = yield* editableBook(userId, input.bookId);
  yield* requireStatus(book, ["changes"], "The book is in review, so its pages are settled.");
  const [art] = yield* Database.query((db) =>
    db
      .select({ version: schema.bookPageArt.version })
      .from(schema.bookPageArt)
      .where(
        and(
          eq(schema.bookPageArt.bookId, book.id),
          eq(schema.bookPageArt.pageId, input.pageId),
          eq(schema.bookPageArt.version, input.version),
        ),
      )
      .limit(1),
  );
  if (!art) return yield* new NotFound({ entity: "page version", id: `${input.pageId}/v${input.version}` });
  yield* Database.query((db) =>
    db
      .update(schema.bookPage)
      .set({ chosenVersion: input.version })
      .where(and(eq(schema.bookPage.bookId, book.id), eq(schema.bookPage.pageId, input.pageId))),
  );
  yield* refreshBookProof(book.id, { requestedBy: userId });
});

/**
 * The parent approves a proof and sends the book for our review, in one action (D57, Sid 2026-11-25): every page
 * drawn, and the proof ready and showing the book as it is now, so what we review and print is what they checked.
 */
export const sendForReview = Effect.fn("bookFlow.sendForReview")(function* (
  userId: string,
  input: { readonly bookId: string; readonly proofId: string },
) {
  const book = yield* editableBook(userId, input.bookId);
  yield* requireStatus(book, ["changes"], "This book isn't waiting for page changes.");
  const [proof] = yield* Database.query((db) =>
    db
      .select({ status: schema.proof.status, content: schema.proof.content })
      .from(schema.proof)
      .where(and(eq(schema.proof.id, input.proofId), eq(schema.proof.bookId, book.id))),
  );
  // A proof the book's next change replaced is gone (`refreshBookProof`).
  const changed = "The book changed after this proof was made. Check the new proof, then approve it.";
  if (!proof) return yield* new InvalidInput({ message: changed });
  if (proof.status !== "ready")
    return yield* new InvalidInput({ message: "The proof is still being made. Check it once it's ready." });
  const flow = yield* bookFlow(book);
  if (flow.pages.some((page) => !page.ready))
    return yield* new InvalidInput({ message: "Wait for every page to be drawn first." });
  const content = yield* Schema.decodeUnknownEffect(ProofContent)(proof.content).pipe(Effect.orDie);
  if (!sameProofContent(content, yield* bookProofContent(book, flow)))
    return yield* new InvalidInput({ message: changed });
  const sent = yield* Database.query((db) =>
    db.transaction(async (tx) => {
      // The same lock as `refreshProof`: a change saved meanwhile either replaced this proof first, and it's gone, or
      // waits until the book is in review.
      await tx.execute(sql`select 1 from book where id = ${book.id} for update`);
      // An approved proof is never replaced, so one the parent approved before we sent the book back can go again.
      const [current] = await tx
        .select({ id: schema.proof.id })
        .from(schema.proof)
        .where(eq(schema.proof.id, input.proofId));
      if (!current) return false;
      const [moved] = await tx
        .update(schema.book)
        .set({ status: "in_review" })
        .where(and(eq(schema.book.id, book.id), eq(schema.book.status, "changes")))
        .returning({ id: schema.book.id });
      if (!moved) return false;
      await tx
        .update(schema.proof)
        .set({ approvedAt: new Date(), approvedBy: userId })
        // The first approval stays (D32).
        .where(and(eq(schema.proof.id, input.proofId), isNull(schema.proof.approvedAt)));
      return true;
    }),
  );
  if (!sent) return yield* new InvalidInput({ message: changed });
});

// ---- The operator's review (D57) ---------------------------------------------------

const requireOperator = (user: Pick<SessionUser, "role">) =>
  user.role === "admin" ? Effect.void : Effect.fail(new Forbidden({ message: "Only the operator reviews books." }));

/** Books waiting for the operator, oldest first, with a flag for pages the keep-zone clip cut into. */
export const listReviewQueue = Effect.fn("bookFlow.reviewQueue")(function* (operator: SessionUser) {
  yield* requireOperator(operator);
  const books = yield* Database.query((db) =>
    db
      .select({
        id: schema.book.id,
        title: schema.book.title,
        familyName: schema.organization.name,
        photoReview: schema.book.photoReview,
        orderedAt: schema.book.orderedAt,
        updatedAt: schema.book.updatedAt,
      })
      .from(schema.book)
      .innerJoin(schema.organization, eq(schema.organization.id, schema.book.familyId))
      .where(eq(schema.book.status, "in_review"))
      .orderBy(asc(schema.book.updatedAt)),
  );
  const flagged =
    books.length === 0
      ? []
      : yield* Database.query((db) =>
          db
            .selectDistinct({ bookId: schema.bookPageArt.bookId })
            .from(schema.bookPageArt)
            .where(
              and(
                inArray(
                  schema.bookPageArt.bookId,
                  books.map((book) => book.id),
                ),
                sql`${schema.bookPageArt.clippedShare} > ${figureRules.flagClippedShare}`,
              ),
            ),
        );
  return books.map((book) => ({
    id: book.id,
    title: book.title,
    familyName: book.familyName,
    photoReview: book.photoReview,
    sentAt: book.updatedAt.toISOString(),
    flagged: flagged.some((row) => row.bookId === book.id),
  }));
});

/**
 * The operator's only read of a family's book (D57): the sheets, every page with the parent's notes, the approved
 * proof, and the photos only on a book whose parent opted in to photo review. A future `review_access` row goes here.
 */
export const reviewBook = Effect.fn("bookFlow.review")(function* (operator: SessionUser, bookId: string) {
  yield* requireOperator(operator);
  const book = yield* loadBook(bookId);
  const flow = yield* bookFlow(book);
  const [proof] = yield* Database.query((db) =>
    db
      .select({ id: schema.proof.id, objectKey: schema.proof.objectKey, content: schema.proof.content })
      .from(schema.proof)
      .where(and(eq(schema.proof.bookId, bookId), isNotNull(schema.proof.approvedAt)))
      .orderBy(sql`${schema.proof.approvedAt} desc`)
      .limit(1),
  );
  const [family] = yield* Database.query((db) =>
    db
      .select({ name: schema.organization.name })
      .from(schema.organization)
      .where(eq(schema.organization.id, book.familyId)),
  );
  const proofContent = proof ? yield* Schema.decodeUnknownEffect(ProofContent)(proof.content).pipe(Effect.orDie) : null;
  const current = yield* bookProofContent(book, flow);
  // Each page as the approved proof prints it (the book as it is, before any proof): its drawing, and its text with
  // the family's names and edits, so the operator reviews quality and content without the PDF (Sid, 2026-11-25).
  const shown = proofContent ?? current;
  const story = { storyId: book.storyId, version: book.version };
  const pages = book.manifest.pages.map((page) => {
    const chosen = flow.pages.find((candidate) => candidate.pageId === page.pageId);
    return {
      pageId: page.pageId,
      layers:
        shown.art?.[page.pageId] ??
        chosen?.versions.find((version) => version.version === chosen.chosenVersion)?.layers ??
        composePage(story, page),
      text: proofPageText(page, shown).map((block, blockIndex) => {
        const edited = shown.textEdits.some((edit) => edit.pageId === page.pageId && edit.blockIndex === blockIndex);
        return {
          ...block,
          /** The story's own wording, when the family rewrote this paragraph. */
          original: edited ? resolveText(pageText(page)[blockIndex]!.content, shown.cast) : null,
        };
      }),
    };
  });
  return {
    flow: {
      ...flow,
      likenesses: flow.likenesses.map((likeness) => ({
        ...likeness,
        photoKey: book.photoReview ? likeness.photoKey : null,
      })),
    },
    familyId: book.familyId,
    title: book.title,
    storyId: book.storyId,
    version: book.version,
    manifest: book.manifest,
    familyName: family?.name ?? "",
    proofKey: proof?.objectKey ?? null,
    /** Whether the approved proof shows the book as it was sent; one approved before later changes doesn't. */
    proofCurrent: proofContent ? sameProofContent(proofContent, current) : false,
    cast: shown.cast,
    pages,
  };
});

/** Whether the operator may read a book's file: sheets and pages always, photos only on an opted-in book. */
export const operatorCanReadBookFile = Effect.fn("bookFlow.operatorCanRead")(function* (
  user: Pick<SessionUser, "role">,
  key: string,
) {
  const match = /^families\/[^/]+\/books\/([^/]+)\/(likeness|pages|photos)\//.exec(key);
  if (user.role !== "admin" || !match || key.includes("..")) return false;
  if (match[2] !== "photos") return true;
  const [row] = yield* Database.query((db) =>
    db.select({ photoReview: schema.book.photoReview }).from(schema.book).where(eq(schema.book.id, match[1]!)),
  );
  return row?.photoReview === true;
});

/**
 * The operator decides (D57), and never changes the book (Sid, 2026-11-25): approves it for print; sends it back for
 * changes with what to fix, which reopens page changes and gives each page with a note one more change (Sid,
 * 2026-12-11); or refuses it, which ends it and refunds a paid order in full. Sending back and refusing say why, on the
 * book, on pages, or both; the notes are kept for the family and emailed to its owners. A final decision runs
 * `book.release`, which deletes any photos kept for review; sending back keeps them for the next review.
 */
export const decideBook = Effect.fn("bookFlow.decide")(function* (
  operator: SessionUser,
  input: {
    readonly bookId: string;
    readonly decision: "approve" | "return" | "refuse";
    readonly note: string;
    readonly pageNotes?: ReadonlyArray<{ readonly pageId: string; readonly note: string }>;
  },
) {
  yield* requireOperator(operator);
  const book = yield* loadBook(input.bookId);
  yield* requireStatus(book, ["in_review"], "This book isn't waiting for review.");
  const note = input.note.trim();
  const pageNotes =
    input.decision === "approve"
      ? []
      : (input.pageNotes ?? []).map((page) => ({ pageId: page.pageId, note: page.note.trim() })).filter((p) => p.note);
  const pageNumber = (pageId: string) => book.manifest.pages.findIndex((page) => page.pageId === pageId) + 1;
  const unknown = pageNotes.find((page) => pageNumber(page.pageId) === 0);
  if (unknown) return yield* new NotFound({ entity: "page", id: unknown.pageId });
  if (input.decision !== "approve" && note.length === 0 && pageNotes.length === 0)
    return yield* new InvalidInput({ message: "Say why, for the family: on the book, on a page, or both." });
  const status = ({ approve: "approved", return: "changes", refuse: "refused" } as const)[input.decision];
  const decided = yield* Database.query((db) =>
    db.transaction(async (tx) => {
      const [moved] = await tx
        .update(schema.book)
        .set({ status, reviewedBy: operator.id, reviewedAt: new Date(), reviewNote: note || null })
        .where(and(eq(schema.book.id, book.id), eq(schema.book.status, "in_review")))
        .returning({ id: schema.book.id });
      if (!moved) return false;
      // This decision's notes replace an earlier round's; a page sent back with a note gets one more change.
      await tx.update(schema.bookPage).set({ reviewNote: null }).where(eq(schema.bookPage.bookId, book.id));
      for (const page of pageNotes)
        await tx
          .update(schema.bookPage)
          .set({ reviewNote: page.note, ...(input.decision === "return" ? { reviewChange: "open" } : {}) })
          .where(and(eq(schema.bookPage.bookId, book.id), eq(schema.bookPage.pageId, page.pageId)));
      return true;
    }),
  );
  if (!decided) return;
  if (input.decision === "return") yield* refreshBookProof(book.id, { requestedBy: null });
  else
    yield* Jobs.use((jobs) =>
      jobs.spawn(releaseBook, { bookId: book.id }, { idempotencyKey: `book.release:${book.id}` }),
    );
  if (input.decision === "approve") return;
  const refunded = input.decision === "refuse" ? yield* refundOrder(book.id) : false;
  const owners = yield* Database.query((db) =>
    db
      .select({ email: schema.user.email })
      .from(schema.member)
      .innerJoin(schema.user, eq(schema.user.id, schema.member.userId))
      .where(and(eq(schema.member.organizationId, book.familyId), eq(schema.member.role, "owner"))),
  );
  const link = yield* Auth.use((auth) => Effect.succeed(auth.appUrl(`/books/${book.id}`)));
  const reasons = [
    ...(note ? [note] : []),
    ...pageNotes
      .toSorted((a, b) => pageNumber(a.pageId) - pageNumber(b.pageId))
      .map((page) => `Page ${pageNumber(page.pageId)}: ${page.note}`),
  ].join("\n\n");
  const message =
    input.decision === "return"
      ? {
          subject: `A change to your book ${book.title}`,
          text: `We reviewed ${book.title} and need a change before we print it:\n\n${reasons}\n\nOpen the book to make it${
            pageNotes.length > 0 ? " (each page we noted can be redrawn once more)" : ""
          }, then approve your proof again to send it back to us. Reply to this email with any questions.`,
        }
      : {
          subject: `About your book ${book.title}`,
          text: `We reviewed ${book.title} and can't print it as it is:\n\n${reasons}\n\n${
            refunded ? "We've refunded your payment in full; it reaches your card within 5 to 10 days. " : ""
          }Reply to this email with any questions.`,
        };
  yield* Effect.forEach(owners, ({ email }) => Mailer.use((mailer) => mailer.send({ to: email, ...message, link })));
});
