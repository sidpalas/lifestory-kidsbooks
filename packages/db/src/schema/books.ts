// What a family owns (docs/plan.md, "Data model"): its personalized books and the people in them. A book pins one story
// version and stores its own copy of who fills each role, by name, title, pronouns, age and look, and the family's text
// edits (D56); the family's people (D61) are what a new book picks from.
import {
  boolean,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
} from "drizzle-orm/pg-core";

import { organization, user } from "./auth.ts";
import { storyVersion } from "./stories.ts";

const timestamps = {
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
};

/**
 * Where a book is in its life (D57): a draft gathers photos and sheets, "Make my book" orders it, `book.make` draws
 * every page, the parent changes up to 3 pages and sends it for review, and the operator approves or refuses it.
 */
export const bookStatus = pgEnum("book_status", [
  "draft",
  "ordered",
  "making",
  "changes",
  "in_review",
  "approved",
  "refused",
]);

/** Where a draft's character sheets are (D56): waiting for photos, being drawn, ready, or failed. */
export const likenessStatus = pgEnum("likeness_status", ["waiting", "drawing", "ready", "failed"]);

export interface DrawnFigure {
  readonly figure: number;
  readonly slotId: string;
  readonly key: string;
  readonly generationId: string;
  readonly iou: number;
  readonly rescaled: boolean;
  readonly clippedShare: number;
}

/** A single reservation for the life of a draft. Only checkout can promote it to book_page_art. */
export interface BookSample {
  pageId: string;
  slotId: string;
  sheetKey: string;
  expressionsKey: string | null;
  status: "drawing" | "ready" | "failed";
  figure: DrawnFigure | null;
}

/** A family's personalized copy of one story version. */
export const book = pgTable(
  "book",
  {
    id: text("id").primaryKey(),
    familyId: text("family_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    storyVersionId: text("story_version_id")
      .notNull()
      .references(() => storyVersion.id, { onDelete: "restrict" }),
    title: text("title").notNull(),
    status: bookStatus("status").notNull().default("draft"),
    /** The parent let our team see the photos while reviewing the book (D56); off by default. */
    photoReview: boolean("photo_review").notNull().default(false),
    likenessStatus: likenessStatus("likeness_status").notNull().default("waiting"),
    sample: jsonb("sample").$type<BookSample>(),
    orderedAt: timestamp("ordered_at", { withTimezone: true }),
    /** The operator's decision (D57): who, when, and the note sent with a refusal. */
    reviewedBy: text("reviewed_by").references(() => user.id, { onDelete: "set null" }),
    reviewedAt: timestamp("reviewed_at", { withTimezone: true }),
    reviewNote: text("review_note"),
    /**
     * The operator hid the book from Admin's lists (`/admin`, `/admin/books`), such as a test order; who and when.
     * Changes nothing else: the family, the order and printing never read it. Null shows it again.
     */
    adminHiddenAt: timestamp("admin_hidden_at", { withTimezone: true }),
    adminHiddenBy: text("admin_hidden_by").references(() => user.id, { onDelete: "set null" }),
    ...timestamps,
  },
  (t) => [index("book_family_idx").on(t.familyId), index("book_status_idx").on(t.status)],
);

/** Whether a photo passed the check (D56); a refused photo is deleted at once. */
export const photoCheckStatus = pgEnum("photo_check_status", ["checking", "passed", "refused"]);

/**
 * One role's likeness in a book (D56): the photo while it's kept, what the check found (the look it read included),
 * and the current character sheet, which every page is drawn from. The parent's corrections to the look are the cast's.
 */
export const bookLikeness = pgTable(
  "book_likeness",
  {
    bookId: text("book_id")
      .notNull()
      .references(() => book.id, { onDelete: "cascade" }),
    slotId: text("slot_id").notNull(),
    /** `families/<familyId>/books/<bookId>/photos/<slotId>/<uploadId>`; null once deleted. */
    photoKey: text("photo_key"),
    uploadId: text("upload_id"),
    photoDeletedAt: timestamp("photo_deleted_at", { withTimezone: true }),
    checkStatus: photoCheckStatus("check_status"),
    /** The check's report and verdict (refusals and warnings), as `PhotoCheckResult`. */
    check: jsonb("check"),
    sheetKey: text("sheet_key"),
    /** The same person's head in several expressions, drawn from the sheet with it (D56); null before 2026-11-25. */
    expressionsKey: text("expressions_key"),
    /** Sheets started for this person, the first included (D56: at most three); a failed drawing doesn't count. */
    draws: integer("draws").notNull().default(0),
    /** A sheet for this person is being drawn. */
    drawing: boolean("drawing").notNull().default(false),
    /** Each note on this character, oldest first; `round` is the drawing it asked for (2 or 3). */
    notes: jsonb("notes").$type<ReadonlyArray<{ round: number; note: string }>>().notNull().default([]),
    consentId: text("consent_id").references(() => consent.id, { onDelete: "set null" }),
    ...timestamps,
  },
  (t) => [primaryKey({ columns: [t.bookId, t.slotId] })],
);

/**
 * A person's extra photos (D56, Sid 2026-11-25): optional, one per pose (`photoPoses`). Checked like the main photo
 * and compared with it; only the character sheet reads them, never a page. Deleted with the main photo.
 */
export const bookPosePhoto = pgTable(
  "book_pose_photo",
  {
    bookId: text("book_id")
      .notNull()
      .references(() => book.id, { onDelete: "cascade" }),
    slotId: text("slot_id").notNull(),
    pose: text("pose").notNull(),
    /** `families/<familyId>/books/<bookId>/photos/<slotId>/<uploadId>`; null once deleted. */
    photoKey: text("photo_key"),
    uploadId: text("upload_id").notNull(),
    photoDeletedAt: timestamp("photo_deleted_at", { withTimezone: true }),
    checkStatus: photoCheckStatus("check_status").notNull().default("checking"),
    check: jsonb("check"),
    consentId: text("consent_id").references(() => consent.id, { onDelete: "set null" }),
    ...timestamps,
  },
  (t) => [primaryKey({ columns: [t.bookId, t.slotId, t.pose] })],
);

/**
 * Every photo an account's upload stored, kept as long as the account (D59): what the upload limits count. Not tied
 * to the book, whose draft the sweep deletes after a day, so deleting drafts doesn't hand back uploads.
 */
export const photoUpload = pgTable(
  "photo_upload",
  {
    /** The upload's ID, as in `book_likeness.upload_id` and the photo's key. */
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    bookId: text("book_id").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("photo_upload_user_idx").on(t.userId, t.createdAt)],
);

/** A page of a made book: the version of its figures the parent chose, and the change they asked for (D57). */
export const bookPage = pgTable(
  "book_page",
  {
    bookId: text("book_id")
      .notNull()
      .references(() => book.id, { onDelete: "cascade" }),
    pageId: text("page_id").notNull(),
    /**
     * The version drawn last; 1 is `book.make`'s, a parent's change draws 2 and 3 together (D62; books changed before
     * drew only 2).
     */
    latestVersion: integer("latest_version").notNull().default(1),
    chosenVersion: integer("chosen_version").notNull().default(1),
    /** Whether every version up to the latest is drawn. */
    ready: boolean("ready").notNull().default(false),
    /** The parent's own words for the change. */
    changeNote: text("change_note"),
    /** The feedback chips the parent picked for the change (`pageChangeChips`, D62). */
    changeChips: jsonb("change_chips").$type<ReadonlyArray<string>>().notNull().default([]),
    /**
     * The operator's note on this page when they refused the book or sent it back for changes (D57); the book's own
     * note is `book.review_note`.
     */
    reviewNote: text("review_note"),
    /**
     * A change the operator gave this page by sending the book back with a note on it (Sid, 2026-12-11): `open` until
     * the parent uses it, then `used`. It doesn't count toward MAX_PAGE_CHANGES.
     */
    reviewChange: text("review_change"),
    ...timestamps,
  },
  (t) => [primaryKey({ columns: [t.bookId, t.pageId] })],
);

/** One drawn figure layer of one version of a page (`page.figure`), with the checks' measurements. */
export const bookPageArt = pgTable(
  "book_page_art",
  {
    bookId: text("book_id")
      .notNull()
      .references(() => book.id, { onDelete: "cascade" }),
    pageId: text("page_id").notNull(),
    version: integer("version").notNull(),
    /** The figure's place among the page's figures, bottom to top. */
    figure: integer("figure").notNull(),
    slotId: text("slot_id").notNull(),
    objectKey: text("object_key").notNull(),
    generationId: text("generation_id"),
    /** Overlap of the drawn figure with the bald one, after any rescale. */
    iou: doublePrecision("iou").notNull(),
    rescaled: boolean("rescaled").notNull(),
    /** Share of the drawn figure's pixels the keep zone clipped away; the review queue flags high ones. */
    clippedShare: doublePrecision("clipped_share").notNull(),
    ...timestamps,
  },
  (t) => [primaryKey({ columns: [t.bookId, t.pageId, t.version, t.figure] })],
);

export const coupon = pgTable("coupon", {
  code: text("code").primaryKey(),
  priceCents: integer("price_cents").notNull(),
  maxUses: integer("max_uses").notNull(),
  /** Settled uses survive a family deleting its book (which cascades to the order). */
  used: integer("used").notNull().default(0),
  disabled: boolean("disabled").notNull().default(false),
  ...timestamps,
});

/**
 * "Make my book" (D57): the order, with the price as shown. With Stripe (D64) `awaiting_payment` while Checkout is open,
 * then `paid`; `placed` only on orders from before payment, settled by hand. Print states
 * live in the printing tables, never here.
 */
export const bookOrder = pgTable("book_order", {
  id: text("id").primaryKey(),
  bookId: text("book_id")
    .notNull()
    .unique()
    .references(() => book.id, { onDelete: "cascade" }),
  placedBy: text("placed_by").references(() => user.id, { onDelete: "set null" }),
  /** Total including the selected shipping. A coupon use is reserved here until Checkout expires or settles. */
  couponCode: text("coupon_code").references(() => coupon.code),
  shippingCents: integer("shipping_cents"),
  priceCents: integer("price_cents").notNull(),
  currency: text("currency").notNull(),
  status: text("status").notNull().default("placed"),
  /** What to print (D64): `paperback` or `hardcover`; the printing code picks the product for it. */
  format: text("format").notNull().default("paperback"),
  /** `standard` (in the price) or `faster` (paid extra), once paid; null on an order settled by hand. */
  shippingSpeed: text("shipping_speed"),
  /** The order's one Checkout session that may still be paid, then the one that paid it. */
  checkoutSessionId: text("checkout_session_id").unique(),
  /** Counts Checkout sessions opened for the order; the Stripe idempotency key of the next one. */
  checkoutAttempt: integer("checkout_attempt").notNull().default(0),
  paymentIntentId: text("payment_intent_id"),
  paidAt: timestamp("paid_at", { withTimezone: true }),
  /** When the app refunded the payment in full, on refusing the book; the status is then `refunded`. */
  refundedAt: timestamp("refunded_at", { withTimezone: true }),
  payerEmail: text("payer_email"),
  /** Where to ship it, as Checkout collected it (`ShippingAddress` in packages/core/src/payments.ts). */
  shippingAddress: jsonb("shipping_address"),
  ...timestamps,
});

/**
 * What a parent agreed to at the photo step (D58): the statements, the policy version, and the optional photo review.
 * Stays as long as the account, after the book is gone.
 */
export const consent = pgTable(
  "consent",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    familyId: text("family_id").references(() => organization.id, { onDelete: "set null" }),
    bookId: text("book_id").references(() => book.id, { onDelete: "set null" }),
    statements: jsonb("statements").$type<ReadonlyArray<string>>().notNull(),
    photoReview: boolean("photo_review").notNull(),
    policyVersion: text("policy_version").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("consent_user_idx").on(t.userId)],
);

/**
 * A person in the family's books (D61): who a new book can pick instead of typing them again. Made or updated from a
 * book's cast when the book is ordered, so a draft never adds anyone. Holds no photo or drawing; each book keeps its own
 * copy of the person in `book_cast`, so editing or archiving a person never changes a book.
 */
export const familyPerson = pgTable(
  "family_person",
  {
    id: text("id").primaryKey(),
    familyId: text("family_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    title: text("title"),
    pronouns: text("pronouns").notNull(),
    age: text("age").notNull(),
    /** The look corrections of the person's newest ordered book (`LookChoices`); the rest comes from each book's photo. */
    look: jsonb("look").$type<Record<string, string | boolean>>().notNull().default({}),
    /** Archived people aren't offered for new books; ordering a book with them brings them back. */
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    ...timestamps,
  },
  (t) => [index("family_person_family_idx").on(t.familyId)],
);

/** Who fills each of the story's roles in a book: the person as the text names them, and their age for the sheet. */
export const bookCast = pgTable(
  "book_cast",
  {
    bookId: text("book_id")
      .notNull()
      .references(() => book.id, { onDelete: "cascade" }),
    slotId: text("slot_id").notNull(),
    name: text("name").notNull(),
    /** What the children call them ("Dad", "Nana"), for the `{{slot.title}}` text token; null to use the name. */
    title: text("title"),
    /** One of the book format's pronoun sets ("she/her", "he/him", "they/them"). */
    pronouns: text("pronouns").notNull(),
    /** One of the seven age buckets (packages/core book-format/ages.ts), one the role accepts. */
    age: text("age").notNull(),
    /** What the parent set of their look (D56, `LookChoices`): each attribute they corrected; the rest is the photo's. */
    look: jsonb("look").$type<Record<string, string | boolean>>().notNull().default({}),
    /** The family's person this role was picked as or became at the order (D61); null in a draft typed by hand. */
    personId: text("person_id").references(() => familyPerson.id, { onDelete: "set null" }),
    ...timestamps,
  },
  (t) => [primaryKey({ columns: [t.bookId, t.slotId] })],
);

/** A family's replacement for one text block of one page; no row means the story's text. */
export const bookTextEdit = pgTable(
  "book_text_edit",
  {
    bookId: text("book_id")
      .notNull()
      .references(() => book.id, { onDelete: "cascade" }),
    pageId: text("page_id").notNull(),
    blockIndex: integer("block_index").notNull(),
    content: text("content").notNull(),
    ...timestamps,
  },
  (t) => [primaryKey({ columns: [t.bookId, t.pageId, t.blockIndex] })],
);
