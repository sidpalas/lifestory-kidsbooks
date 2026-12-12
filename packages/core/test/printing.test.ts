import { createHmac } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

import { ConfigProvider, Effect, Layer } from "effect";
import { decodePDFRawStream, PDFDocument, PDFRawStream, rgb } from "pdf-lib";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { bookStage } from "../src/book-orders.ts";
import type { PrintStatus } from "../src/contracts.ts";
import { checkPrintReady } from "../src/print-ready.ts";
import {
  canMovePrint,
  expectedCoverSize,
  makePrintFiles,
  type PrintProduct,
  PrintProvider,
  printProduct,
  PRINT_TRANSITIONS,
} from "../src/printing.ts";
import { LuluPrintProvider, luluSignatureValid } from "../src/providers/lulu.ts";
import { shipmentFrom } from "../src/tasks/print-order.ts";

const square = { widthIn: 8.5, heightIn: 8.5, bleedIn: 0.125 };
const productFor = (trim: typeof square, pageCount: number) => {
  const chosen = printProduct(trim, pageCount);
  if ("issues" in chosen) throw new Error(chosen.issues.join("; "));
  return chosen.product;
};

describe("printProduct", () => {
  it("staples a square book, padding the pages after the cover up to a multiple of four", () => {
    // The cover is page 1 of the proof, so a 6-page story has 5 interior pages: 8 sent, not 5 or 6.
    expect(productFor(square, 6)).toMatchObject({ size: "Square", storyPages: 5, interiorPages: 8 });
    expect(productFor(square, 5)).toMatchObject({ storyPages: 4, interiorPages: 4 });
    // Saddle stitch needs at least 4 interior pages even for a 2-page story.
    expect(productFor(square, 3)).toMatchObject({ storyPages: 2, interiorPages: 4 });
  });

  it("coil-binds a landscape book, which Lulu doesn't staple, in pairs from 2", () => {
    const landscape = { widthIn: 11, heightIn: 8.5, bleedIn: 0.125 };
    expect(productFor(landscape, 3)).toMatchObject({ size: "US Letter Landscape", interiorPages: 2 });
    expect(productFor(landscape, 4)).toMatchObject({ interiorPages: 4 });
  });

  it("refuses what can't print: an unlisted size, too many pages, no page after the cover", () => {
    expect(printProduct({ widthIn: 10, heightIn: 8, bleedIn: 0.125 }, 6)).toEqual({
      issues: ["10 × 8 in isn't a size we print"],
    });
    expect(productFor(square, 49)).toMatchObject({ storyPages: 48, interiorPages: 48 });
    expect(printProduct(square, 50)).toEqual({
      issues: ["49 pages after the cover; a Square book holds at most 48"],
    });
    expect(printProduct(square, 1)).toEqual({ issues: ["a book needs at least one page after its cover"] });
  });

  it("refuses a hardcover, which our stories are too short for and whose cover we don't make yet", () => {
    expect(printProduct(square, 6, "hardcover")).toEqual({
      issues: ["a hardcover needs at least 24 pages after the cover; this book has 5"],
    });
    expect(printProduct(square, 25, "hardcover")).toEqual({ issues: ["we don't print hardcovers yet"] });
  });
});

/**
 * A proof like proof.render makes for an 8.5 in square: pages of 630 pt (trim + 0.125 in bleed), each filled with its
 * own grey so a test can tell them apart. Page 1, the cover, also has a red stripe over its left bleed.
 */
const proofPdf = async (pages: number) => {
  const doc = await PDFDocument.create();
  for (let index = 0; index < pages; index++) {
    const page = doc.addPage([630, 630]);
    page.drawRectangle({ x: 0, y: 0, width: 630, height: 630, color: rgb(0.1 * index, 0.1 * index, 0.1 * index) });
    if (index === 0) page.drawRectangle({ x: 0, y: 0, width: 9, height: 630, color: rgb(1, 0, 0) });
  }
  return doc.save();
};

/** The content of a page's stream as text (pdf-lib writes operators readable once inflated). */
const contentOf = (doc: PDFDocument, index: number) => {
  const page = doc.getPage(index);
  const contents = page.node.Contents();
  if (!contents) return "";
  const streams = contents && "asArray" in contents ? contents.asArray() : [contents];
  return streams
    .map((ref) => doc.context.lookup(ref as never))
    .map((stream) =>
      stream instanceof PDFRawStream
        ? Buffer.from(decodePDFRawStream(stream).decode()).toString("latin1")
        : String(stream),
    )
    .join("\n");
};

describe("makePrintFiles", () => {
  it("sends the pages after the cover as the interior, then blank pages, all print-ready", async () => {
    const product = productFor(square, 6);
    const files = await makePrintFiles(await proofPdf(6), product, expectedCoverSize(product));
    const interior = await PDFDocument.load(files.interior);
    expect(interior.getPageCount()).toBe(8);
    expect(interior.getPage(0).getTrimBox()).toEqual({ x: 9, y: 9, width: 612, height: 612 });
    // Proof page 2 (grey 0.1) is the first interior page, page 6 (0.5) the fifth; the last three are blank.
    expect(contentOf(interior, 0)).toContain("0.1 0.1 0.1 rg");
    expect(contentOf(interior, 4)).toContain("0.5 0.5 0.5 rg");
    expect(contentOf(interior, 5)).toBe("");
    expect((await checkPrintReady(files.interior, square)).issues).toEqual([]);
  });

  it("puts proof page 1 on the front half of the cover, trimmed at the fold, and nothing on the back", async () => {
    const product = productFor(square, 4);
    const files = await makePrintFiles(await proofPdf(4), product, expectedCoverSize(product));
    const cover = await PDFDocument.load(files.cover);
    expect(cover.getPageCount()).toBe(1);
    // Back and front, each 8.5 in with bleed on the outer edge: 17.25 × 8.75 in.
    expect(cover.getPage(0).getSize()).toEqual({ width: 1242, height: 630 });
    expect(cover.getPage(0).getTrimBox()).toEqual({ x: 9, y: 9, width: 1224, height: 612 });
    const content = contentOf(cover, 0);
    // Clipped to the front half from the fold (621 pt), and page 1 drawn with its trim edge on the fold: its
    // spine-side bleed (the red stripe, x 0–9 on the page) falls left of the clip and never prints on the back.
    expect(content).toMatch(/621 0 621 630 re\s+W\s+n/);
    expect(content).toMatch(/1 0 0 1 612 0 cm/);
  });

  it("refuses a cover size other than a back-and-front spread, such as a hardcover's", async () => {
    const product = productFor(square, 4);
    await expect(makePrintFiles(await proofPdf(4), product, { widthPt: 1310, heightPt: 738 })).rejects.toThrow(
      /a back-and-front spread is 1242 × 630 pt/,
    );
  });

  it("refuses a proof with another page count than the book", async () => {
    const product = productFor(square, 4);
    await expect(makePrintFiles(await proofPdf(5), product, expectedCoverSize(product))).rejects.toThrow(
      "the proof has 5 pages; the book has 4",
    );
  });
});

describe("the print order's state machine", () => {
  it("allows skipping ahead (a missed webhook) but never moving back or leaving an end", () => {
    expect(canMovePrint("submitted", "shipped")).toBe(true);
    expect(canMovePrint("in_production", "shipped")).toBe(true);
    // A late IN_PRODUCTION after SHIPPED, or anything after an end, changes nothing.
    expect(canMovePrint("shipped", "in_production")).toBe(false);
    expect(canMovePrint("canceled", "shipped")).toBe(false);
    expect(canMovePrint("delivered", "failed")).toBe(false);
    // Lulu can't cancel a job in production.
    expect(canMovePrint("in_production", "canceled")).toBe(false);
  });

  it("lets a held order go only back to preparing, through the operator", () => {
    expect(PRINT_TRANSITIONS.held).toEqual(["preparing"]);
    expect(canMovePrint("held", "submitted")).toBe(false);
    expect(canMovePrint("preparing", "held")).toBe(true);
  });

  it("names every status the database allows, and only those", async () => {
    const { printOrderStatuses } = await import("@lifestory/db/schema");
    expect(Object.keys(PRINT_TRANSITIONS).toSorted()).toEqual([...printOrderStatuses].toSorted());
  });
});

describe("shipmentFrom", () => {
  const stripe = {
    name: "Ada Parent",
    phone: "+1 212 555 0100",
    address: { line1: "1 Main St", line2: null, city: "New York", state: "NY", postal_code: "10001", country: "US" },
  };

  it("reads Stripe Checkout's address", () => {
    expect(shipmentFrom(stripe)).toEqual({
      name: "Ada Parent",
      phone: "+1 212 555 0100",
      street1: "1 Main St",
      street2: null,
      city: "New York",
      stateCode: "NY",
      postcode: "10001",
      countryCode: "US",
    });
  });

  it("needs what a carrier needs: a phone, and a state in the US", () => {
    expect(shipmentFrom({ ...stripe, phone: null })).toBeNull();
    expect(shipmentFrom({ ...stripe, address: { ...stripe.address, state: null } })).toBeNull();
    expect(shipmentFrom(null)).toBeNull();
  });
});

describe("luluSignatureValid", () => {
  const body = '{"topic":"PRINT_JOB_STATUS_CHANGED","data":{"id":1}}';
  const digest = createHmac("sha256", "secret").update(body).digest();

  it("accepts Lulu's HMAC of the raw body, hex or base64", () => {
    expect(luluSignatureValid("secret", body, digest.toString("hex"))).toBe(true);
    expect(luluSignatureValid("secret", body, digest.toString("base64"))).toBe(true);
  });

  it("refuses another secret, a changed body, or no signature", () => {
    expect(luluSignatureValid("other", body, digest.toString("hex"))).toBe(false);
    expect(luluSignatureValid("secret", body.replace("1", "2"), digest.toString("hex"))).toBe(false);
    expect(luluSignatureValid("secret", body, null)).toBe(false);
  });
});

describe("LuluPrintProvider", () => {
  // A stand-in for Lulu's API: records requests, and answers the job search with `existing`.
  const requests: Array<{ method: string; url: string; body: string }> = [];
  let existing: Array<object> = [];
  /** What creating a job answers; 201 makes one. */
  let createStatus = 201;
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => {
      requests.push({ method: req.method!, url: req.url!, body });
      res.setHeader("content-type", "application/json");
      if (req.url!.startsWith("/auth/")) return res.end(JSON.stringify({ access_token: "t", expires_in: 3600 }));
      if (req.method === "GET" && req.url!.startsWith("/print-jobs/"))
        return res.end(JSON.stringify({ results: existing }));
      if (req.method === "POST" && req.url === "/print-jobs/") {
        res.statusCode = createStatus;
        if (createStatus !== 201) return res.end(JSON.stringify({ shipping_address: ["Invalid postcode"] }));
        return res.end(
          JSON.stringify({ id: 77, external_id: JSON.parse(body).external_id, status: { name: "CREATED" } }),
        );
      }
      res.statusCode = 404;
      res.end("{}");
    });
  });
  beforeAll(() => new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve)));
  afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

  const submit = (product: PrintProduct) =>
    Effect.runPromise(
      PrintProvider.use((provider) =>
        provider.submit({
          externalId: "print_1",
          title: "Moon Walk",
          product,
          interior: { url: "https://storage.test/interior.pdf", md5: "a" },
          cover: { url: "https://storage.test/cover.pdf", md5: "b" },
          shipTo: shipmentFrom({
            name: "Ada Parent",
            phone: "+1 212 555 0100",
            address: { line1: "1 Main St", city: "New York", state: "NY", postal_code: "10001", country: "US" },
          })!,
          shippingLevel: "MAIL",
        }),
      ).pipe(
        Effect.provide(
          LuluPrintProvider.pipe(
            Layer.provide(
              ConfigProvider.layer(
                ConfigProvider.fromUnknown({
                  LULU_API_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
                  LULU_CLIENT_KEY: "key",
                  LULU_CLIENT_SECRET: "secret",
                  LULU_CONTACT_EMAIL: "print@lifestory.dev",
                }),
              ),
            ),
          ),
        ),
      ),
    );

  it("creates a job with the product, both files, and the address with its phone", async () => {
    requests.length = 0;
    existing = [];
    createStatus = 201;
    const state = await submit(productFor(square, 4));
    expect(state).toMatchObject({ jobId: "77", status: "submitted", providerStatus: "CREATED" });
    const created = requests.find((request) => request.method === "POST" && request.url === "/print-jobs/");
    expect(JSON.parse(created!.body)).toMatchObject({
      external_id: "print_1",
      shipping_level: "MAIL",
      production_delay: 120,
      shipping_address: { state_code: "NY", country_code: "US", phone_number: "+1 212 555 0100" },
      line_items: [
        {
          quantity: 1,
          printable_normalization: {
            pod_package_id: "0850X0850.FC.PRE.SS.080CW444.MXX",
            interior: { source_url: "https://storage.test/interior.pdf" },
            cover: { source_url: "https://storage.test/cover.pdf" },
          },
        },
      ],
    });
  });

  it("finds the job a crashed attempt already made instead of making a second", async () => {
    requests.length = 0;
    existing = [
      { id: 5, external_id: "print_10", status: { name: "CREATED" } },
      { id: 6, external_id: "print_1", status: { name: "PRODUCTION_DELAYED" } },
    ];
    const state = await submit(productFor(square, 4));
    expect(state).toMatchObject({ jobId: "6", status: "submitted", providerStatus: "PRODUCTION_DELAYED" });
    expect(requests.filter((request) => request.method === "POST" && request.url === "/print-jobs/")).toEqual([]);
  });

  it("calls a refused request final and an outage retryable, so only an outage is tried again", async () => {
    existing = [];
    createStatus = 400;
    await expect(submit(productFor(square, 4))).rejects.toMatchObject({
      _tag: "PrintFailed",
      retryable: false,
      message: expect.stringContaining("Invalid postcode"),
    });
    createStatus = 503;
    await expect(submit(productFor(square, 4))).rejects.toMatchObject({ _tag: "PrintFailed", retryable: true });
    createStatus = 201;
  });
});

const print = (status: PrintStatus, extra: { message?: string; canResend?: boolean } = {}) => ({
  status,
  message: extra.message ?? null,
  canResend: extra.canResend ?? false,
});

describe("bookStage", () => {
  const now = new Date("2026-12-11T12:00:00Z");
  const approved = {
    bookStatus: "approved",
    orderStatus: "paid",
    proofApproved: true,
    reviewedAt: new Date("2026-12-11T11:30:00Z"),
    print: null,
  };

  it("puts an open checkout before the book's own status, which stays a draft until paid", () => {
    expect(bookStage({ ...approved, bookStatus: "draft", orderStatus: "awaiting_payment" }, now)).toMatchObject({
      stage: "checkout",
      waitingOn: "family",
      attention: null,
    });
  });

  it("asks the operator only for review, not while the family changes pages", () => {
    expect(bookStage({ ...approved, bookStatus: "in_review" }, now)).toMatchObject({
      stage: "review",
      waitingOn: "operator",
      attention: "Review the book",
    });
    expect(bookStage({ ...approved, bookStatus: "changes" }, now)).toMatchObject({ stage: "changes", attention: null });
  });

  it("flags a refused book only while its payment still needs refunding", () => {
    expect(bookStage({ ...approved, bookStatus: "refused" }, now).attention).toMatch(/not refunded/);
    expect(bookStage({ ...approved, bookStatus: "refused", orderStatus: "refunded" }, now)).toMatchObject({
      label: "Refused and refunded",
      attention: null,
    });
  });

  it("flags an approved book that can't print: a hand-settled order, a held or given-up print order", () => {
    expect(bookStage({ ...approved, orderStatus: "placed" }, now).attention).toMatch(/placed, not paid/);
    expect(bookStage({ ...approved, print: print("held", { message: "No print provider" }) }, now)).toMatchObject({
      stage: "printing",
      waitingOn: "operator",
      attention: "No print provider",
    });
    expect(bookStage({ ...approved, print: print("preparing", { canResend: true }) }, now).attention).toBe(
      "Send it to the printer again",
    );
    expect(bookStage({ ...approved, print: print("preparing") }, now)).toMatchObject({
      waitingOn: "lifestory",
      attention: null,
    });
  });

  it("gives a fresh approval an hour to make its print order", () => {
    expect(bookStage(approved, now).attention).toBeNull();
    expect(bookStage({ ...approved, reviewedAt: new Date("2026-12-11T10:59:00Z") }, now).attention).not.toBeNull();
  });

  it("follows the printer to the door", () => {
    expect(bookStage({ ...approved, print: print("in_production") }, now)).toMatchObject({ waitingOn: "printer" });
    expect(bookStage({ ...approved, print: print("shipped") }, now)).toMatchObject({
      stage: "shipped",
      waitingOn: "carrier",
    });
    expect(bookStage({ ...approved, print: print("delivered") }, now)).toMatchObject({
      stage: "delivered",
      waitingOn: null,
      attention: null,
    });
    expect(bookStage({ ...approved, print: print("rejected") }, now).attention).toBe("Rejected by the printer");
  });
});
