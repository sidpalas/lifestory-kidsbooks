// Printing a paid, approved book (D63): what we print a story as, the print files made from the approved proof, and
// the one boundary to a print provider. Payment lives in payments; this module never charges, refunds, or writes
// `book_order`.
//
// The approved proof is already the print-ready interior (D35): single pages of trim + 0.125 in bleed, flattened art at
// 300 ppi, embedded fonts, TrimBox and BleedBox. Its page 1 is the cover (the book format's cover page), so the
// provider gets two files cut from that one PDF, byte for byte what the parent approved:
//  - the cover: a spread of the back (blank) and the front (proof page 1), and
//  - the interior: proof pages 2..n, then blank pages up to what the binding needs.
import { createHash } from "node:crypto";

import { Context, Effect, Layer, Schema } from "effect";
import { clip, endPath, PDFDocument, popGraphicsState, pushGraphicsState, rectangle } from "pdf-lib";

import { PRINT_SIZES, printSize } from "./book-format/manifest.ts";
import { type FamilyPrintStage, type PrintStatus } from "./contracts.ts";
import { PrintFailed } from "./errors.ts";
import { LULU_INTERIOR, setPrintBoxes } from "./print-ready.ts";

/**
 * How each print size is bound and what Lulu calls it (checked 2026-12-10 against Lulu's Print API spec sheet,
 * assets.lulu.com/media/specs/lulu-print-api-spec-sheet.xlsx): premium colour on 80# coated white, matte cover.
 * Hardcover (casewrap) needs at least 24 interior pages and perfect binding 32, more than any story has, so the
 * square and portrait books are stapled (saddle stitch: 4–48 pages, in fours). Lulu doesn't staple US Letter
 * Landscape; it takes coil binding (2–470 pages). The prices are Lulu's list prices in US dollars, base + per
 * interior page, before shipping, its $0.75 fulfilment fee, and tax; the fake provider quotes with them.
 */
export const PRINT_PRODUCTS = {
  Square: {
    binding: "saddle-stitch",
    minPages: 4,
    maxPages: 48,
    pagesMultipleOf: 4,
    luluPodPackageId: "0850X0850.FC.PRE.SS.080CW444.MXX",
    basePriceUsd: 4.37,
    perPageUsd: 0.2148,
  },
  "US Letter": {
    binding: "saddle-stitch",
    minPages: 4,
    maxPages: 48,
    pagesMultipleOf: 4,
    luluPodPackageId: "0850X1100.FC.PRE.SS.080CW444.MXX",
    basePriceUsd: 4.37,
    perPageUsd: 0.2148,
  },
  "US Letter Landscape": {
    binding: "coil",
    minPages: 2,
    maxPages: 470,
    pagesMultipleOf: 2,
    luluPodPackageId: "1100X0850.FC.PRE.CO.080CW444.MXX",
    basePriceUsd: 6.95,
    perPageUsd: 0.2148,
  },
} as const satisfies Record<
  (typeof PRINT_SIZES)[number]["name"],
  {
    readonly binding: "saddle-stitch" | "coil";
    readonly minPages: number;
    readonly maxPages: number;
    readonly pagesMultipleOf: number;
    readonly luluPodPackageId: string;
    readonly basePriceUsd: number;
    readonly perPageUsd: number;
  }
>;

export type PrintSizeName = keyof typeof PRINT_PRODUCTS;

/** One book as it prints: its size and binding, and how many interior pages the files have. */
export interface PrintProduct {
  readonly size: PrintSizeName;
  readonly trim: { readonly widthIn: number; readonly heightIn: number; readonly bleedIn: number };
  /** The story's pages after the cover. */
  readonly storyPages: number;
  /** Interior pages sent: the story's pages after the cover, then blank pages up to the binding's rules. */
  readonly interiorPages: number;
}

/**
 * Why a story with this trim and page count (the cover included) can't be printed; empty when it can. Payment calls
 * this before charging, so nobody pays for a book we can't print.
 */
export const printIssues = (
  trim: { readonly widthIn: number; readonly heightIn: number; readonly bleedIn: number },
  pageCount: number,
  format: PrintFormat = "paperback",
): ReadonlyArray<string> => {
  const size = printSize(trim);
  if (!size) return [`${trim.widthIn} × ${trim.heightIn} in isn't a size we print`];
  const product = PRINT_PRODUCTS[size.name];
  const storyPages = pageCount - 1;
  // Hardcover isn't printed yet: Lulu's casewrap needs 24+ interior pages, and its cover (wrap and spine) isn't made.
  if (format === "hardcover")
    return [
      storyPages < HARDCOVER_MIN_PAGES
        ? `a hardcover needs at least ${HARDCOVER_MIN_PAGES} pages after the cover; this book has ${storyPages}`
        : "we don't print hardcovers yet",
    ];
  return [
    ...(trim.bleedIn === LULU_INTERIOR.bleedIn
      ? []
      : [`a ${trim.bleedIn} in bleed; we print ${LULU_INTERIOR.bleedIn} in`]),
    ...(storyPages < 1 ? ["a book needs at least one page after its cover"] : []),
    ...(storyPages > product.maxPages
      ? [`${storyPages} pages after the cover; a ${size.name} book holds at most ${product.maxPages}`]
      : []),
  ];
};

/** The product a story prints as, or why it can't print. */
export const printProduct = (
  trim: { readonly widthIn: number; readonly heightIn: number; readonly bleedIn: number },
  pageCount: number,
  format: PrintFormat = "paperback",
): { readonly product: PrintProduct } | { readonly issues: ReadonlyArray<string> } => {
  const issues = printIssues(trim, pageCount, format);
  const size = printSize(trim);
  if (issues.length > 0 || !size) return { issues };
  const rules = PRINT_PRODUCTS[size.name];
  const storyPages = pageCount - 1;
  const interiorPages = Math.ceil(Math.max(storyPages, rules.minPages) / rules.pagesMultipleOf) * rules.pagesMultipleOf;
  return { product: { size: size.name, trim, storyPages, interiorPages } };
};

/** A cover's full size in points (1/72 in), as the provider wants it. */
export interface CoverSize {
  readonly widthPt: number;
  readonly heightPt: number;
}

const PT = 72;

/** Neither binding has a spine: the cover is the back and the front side by side, each with bleed on its outer edges. */
export const expectedCoverSize = (product: PrintProduct): CoverSize => ({
  widthPt: (2 * product.trim.widthIn + 2 * product.trim.bleedIn) * PT,
  heightPt: (product.trim.heightIn + 2 * product.trim.bleedIn) * PT,
});

export interface PrintFiles {
  readonly interior: Uint8Array;
  readonly cover: Uint8Array;
  readonly interiorMd5: string;
  readonly coverMd5: string;
}

const md5 = (bytes: Uint8Array) => createHash("md5").update(bytes).digest("hex");

/**
 * Cuts the provider's two files from the approved proof (see the top of this file). `cover` is the size the
 * provider asked for; a size other than the spread this layout makes means the binding isn't what we think, so it
 * fails rather than send a cover that would print shifted.
 */
export const makePrintFiles = async (proofPdf: Uint8Array, product: PrintProduct, cover: CoverSize) => {
  const expected = expectedCoverSize(product);
  if (Math.abs(cover.widthPt - expected.widthPt) > 1 || Math.abs(cover.heightPt - expected.heightPt) > 1)
    throw new Error(
      `the provider wants a ${cover.widthPt} × ${cover.heightPt} pt cover; a back-and-front spread is ${expected.widthPt} × ${expected.heightPt} pt`,
    );
  const proof = await PDFDocument.load(proofPdf, { updateMetadata: false });
  if (proof.getPageCount() !== product.storyPages + 1)
    throw new Error(`the proof has ${proof.getPageCount()} pages; the book has ${product.storyPages + 1}`);
  const { width, height } = proof.getPage(0).getSize();

  const interiorDoc = await PDFDocument.create({ updateMetadata: false });
  const copied = await interiorDoc.copyPages(
    proof,
    Array.from({ length: product.storyPages }, (_, index) => index + 1),
  );
  for (const page of copied) interiorDoc.addPage(page);
  // Unprinted paper: a page with nothing on it.
  while (interiorDoc.getPageCount() < product.interiorPages) interiorDoc.addPage([width, height]);
  const interior = await setPrintBoxes(await interiorDoc.save({ useObjectStreams: false }), product.trim);

  const coverDoc = await PDFDocument.create({ updateMetadata: false });
  const spread = coverDoc.addPage([expected.widthPt, expected.heightPt]);
  const [front] = await coverDoc.embedPdf(proof, [0]);
  // The front panel runs from the fold (the middle) to the outer edge. Proof page 1 is drawn with its trim edge on
  // the fold and clipped there, so its spine-side bleed doesn't print on the back.
  const fold = expected.widthPt / 2;
  const bleed = product.trim.bleedIn * PT;
  spread.pushOperators(pushGraphicsState(), rectangle(fold, 0, fold, expected.heightPt), clip(), endPath());
  spread.drawPage(front!, { x: fold - bleed, y: 0, width, height });
  spread.pushOperators(popGraphicsState());
  spread.setBleedBox(0, 0, expected.widthPt, expected.heightPt);
  spread.setTrimBox(bleed, bleed, expected.widthPt - 2 * bleed, expected.heightPt - 2 * bleed);
  const coverBytes = await coverDoc.save({ useObjectStreams: false });

  return { interior, cover: coverBytes, interiorMd5: md5(interior), coverMd5: md5(coverBytes) } satisfies PrintFiles;
};

/** Where an order's print files live: under the family, like everything that shows its children (D31). */
export const printFileKey = (familyId: string, printOrderId: string, file: "interior" | "cover") =>
  `families/${familyId}/print/${printOrderId}/${file}.pdf`;

// ---- The provider boundary --------------------------------------------------------------

/**
 * The print order's state machine (D63): every status it may move to from each status, and nothing else. Every write
 * of `print_order.status` goes through `canMovePrint` and is conditional on the status it read, so a late, repeated,
 * or racing report can't move an order sideways or back. Providers may skip ahead (a missed webhook), never back.
 */
export const PRINT_TRANSITIONS: Readonly<Record<PrintStatus, ReadonlyArray<PrintStatus>>> = {
  // A row starts here. The submit task holds it, or records what the provider says about the job it made or found.
  preparing: ["held", "submitted", "in_production", "shipped", "delivered", "rejected", "canceled", "failed"],
  // The operator sends it again once what held it is fixed.
  held: ["preparing"],
  submitted: ["in_production", "shipped", "delivered", "rejected", "canceled", "failed"],
  // Lulu can't cancel once production starts.
  in_production: ["shipped", "delivered", "failed"],
  shipped: ["delivered"],
  delivered: [],
  rejected: [],
  canceled: [],
  failed: [],
};

/**
 * What the family sees of each status (D63): a held order is ours to fix, so it reads as getting ready like the rest
 * before production; a rejected, canceled or failed one is a problem the operator follows up by email.
 */
export const familyPrintStage: Readonly<Record<PrintStatus, FamilyPrintStage>> = {
  preparing: "preparing",
  held: "preparing",
  submitted: "preparing",
  in_production: "printing",
  shipped: "shipped",
  delivered: "delivered",
  rejected: "problem",
  canceled: "problem",
  failed: "problem",
};

/** Whether `from` may move to `to` (PRINT_TRANSITIONS). Staying put isn't a move. */
export const canMovePrint = (from: PrintStatus, to: PrintStatus) => PRINT_TRANSITIONS[from].includes(to);

/** A book's binding (`book_order.format`, chosen and paid for at checkout). */
export type PrintFormat = "paperback" | "hardcover";

/** Lulu's casewrap needs at least this many interior pages (spec sheet, 2026-12-10). */
export const HARDCOVER_MIN_PAGES = 24;

/** `book_order.shipping_speed` as a Lulu level: standard is MAIL (in the price), faster is US home ground. */
export const shippingLevelFor = (speed: string | null): ShippingLevel => (speed === "faster" ? "GROUND_HD" : "MAIL");

/** Where to send the book: what the carrier needs and nothing more (no email; Lulu takes our own contact address). */
export interface Shipment {
  readonly name: string;
  readonly phone: string;
  readonly street1: string;
  readonly street2: string | null;
  readonly city: string;
  /** ISO 3166-2 subdivision code without the country, such as "NY"; required in the US. */
  readonly stateCode: string | null;
  readonly postcode: string;
  /** ISO 3166-1 alpha-2, such as "US". */
  readonly countryCode: string;
}

/** Lulu's shipping levels; other providers map them to theirs. */
export const ShippingLevel = Schema.Literals(["MAIL", "PRIORITY_MAIL", "GROUND_HD", "GROUND", "EXPEDITED", "EXPRESS"]);
export type ShippingLevel = typeof ShippingLevel.Type;

export interface PrintJobRequest {
  /** Our print order's ID: the provider stores it, and a retried submit finds the job it already made by it. */
  readonly externalId: string;
  readonly title: string;
  readonly product: PrintProduct;
  readonly interior: { readonly url: string; readonly md5: string };
  readonly cover: { readonly url: string; readonly md5: string };
  readonly shipTo: Shipment;
  readonly shippingLevel: ShippingLevel;
}

/** What a provider says about one job, from a submit or a webhook. */
export interface PrintJobState {
  readonly jobId: string;
  readonly externalId: string | null;
  readonly status: PrintStatus;
  /** The provider's own name for the state, such as Lulu's `PRODUCTION_DELAYED`. */
  readonly providerStatus: string;
  readonly message: string | null;
  readonly trackingUrls: ReadonlyArray<string>;
  readonly cost: { readonly currency: string; readonly total: string } | null;
}

export interface PrintQuote {
  readonly currency: string;
  readonly print: number;
  readonly shipping: number;
  readonly fulfilment: number;
  readonly tax: number;
  readonly total: number;
}

/**
 * The one boundary to a print-on-demand vendor (docs/plan.md: "A PrintProvider service, like ImageProvider, wraps the
 * vendor"). `submit` must be idempotent by `externalId`: a retry after a crash finds the job it already made instead
 * of printing the book twice.
 */
export class PrintProvider extends Context.Service<
  PrintProvider,
  {
    /** `off`, `fake`, or `lulu`; stored on the print order. */
    readonly name: string;
    /** The provider's code for the product, stored on the print order. */
    readonly productCode: (product: PrintProduct) => string;
    readonly coverSize: (product: PrintProduct) => Effect.Effect<CoverSize, PrintFailed>;
    readonly quote: (request: {
      readonly product: PrintProduct;
      readonly shipTo: Shipment;
      readonly shippingLevel: ShippingLevel;
    }) => Effect.Effect<PrintQuote, PrintFailed>;
    readonly submit: (request: PrintJobRequest) => Effect.Effect<PrintJobState, PrintFailed>;
    /** Checks a webhook's signature and reads it; null when it isn't signed by the provider or isn't about a job. */
    readonly readWebhook: (body: string, headers: Headers) => Effect.Effect<PrintJobState | null, PrintFailed>;
  }
>()("@lifestory/core/PrintProvider") {}

/** Lulu's list price for a product (PRINT_PRODUCTS), before shipping and tax. */
export const listPrintPrice = (product: PrintProduct) => {
  const rules = PRINT_PRODUCTS[product.size];
  return Math.round((rules.basePriceUsd + rules.perPageUsd * product.interiorPages) * 100) / 100;
};

/** No provider configured (PRINT_PROVIDER=off, the default): every paid, approved book is held for the operator. */
export const NoPrintProvider = Layer.succeed(PrintProvider, {
  name: "off",
  productCode: (product) => PRINT_PRODUCTS[product.size].luluPodPackageId,
  coverSize: () =>
    Effect.fail(new PrintFailed({ message: "No print provider is configured (PRINT_PROVIDER).", retryable: false })),
  quote: () =>
    Effect.fail(new PrintFailed({ message: "No print provider is configured (PRINT_PROVIDER).", retryable: false })),
  submit: () =>
    Effect.fail(new PrintFailed({ message: "No print provider is configured (PRINT_PROVIDER).", retryable: false })),
  readWebhook: () => Effect.succeed(null),
});

/**
 * The fake printer (development, tests, CI): accepts every job as `submitted` under an ID derived from its external
 * ID, so submitting twice names the same job. It sends no webhooks; `/__dev/print` moves a fake job along.
 */
export const FakePrintProvider = Layer.succeed(PrintProvider, {
  name: "fake",
  productCode: (product) => PRINT_PRODUCTS[product.size].luluPodPackageId,
  coverSize: (product) => Effect.succeed(expectedCoverSize(product)),
  quote: ({ product }) =>
    Effect.succeed({
      currency: "USD",
      print: listPrintPrice(product),
      // Lulu's US MAIL rate for one book, 2026-12-10.
      shipping: 5.69,
      fulfilment: 0.75,
      tax: 0,
      total: Math.round((listPrintPrice(product) + 5.69 + 0.75) * 100) / 100,
    }),
  submit: (request) =>
    Effect.succeed({
      jobId: `fake-${request.externalId}`,
      externalId: request.externalId,
      status: "submitted",
      providerStatus: "CREATED",
      message: null,
      trackingUrls: [],
      cost: { currency: "USD", total: (listPrintPrice(request.product) + 5.69 + 0.75).toFixed(2) },
    }),
  readWebhook: () => Effect.succeed(null),
});
