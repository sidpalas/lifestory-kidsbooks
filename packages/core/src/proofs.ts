// PDF proofs (D27): a family asks for a proof of a story with a cast and text edits; the worker renders it with
// headless Chromium from the app's print page and stores the PDF under the family. A proof records what it shows,
// so later text changes never alter it, and a print order can later reference it by ID.
//
// Proofs belong to a family's book (books.ts), which keeps one proof of the book as it is (`refreshProof`) while the
// parent reads it, and passes its cast, text edits and chosen drawings as `ProofContent`. A parent approves a book's
// proof for print; unapproved proofs expire (D31) once the book has moved on.
import { randomUUID } from "node:crypto";

import { schema } from "@lifestory/db";
import { and, desc, eq, inArray, isNotNull, isNull, type SQL, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { Effect, Schema } from "effect";

import { Auth } from "./auth.ts";
import {
  composePage,
  decodeStoryManifest,
  type Page,
  pageText,
  resolveText,
  type StoryManifest,
} from "./book-format/index.ts";
import { ProofContent, type ProofSummary } from "./contracts.ts";
import { Database } from "./database.ts";
import { InvalidInput, NotFound } from "./errors.ts";
import { requireFamilyAccess, roleCan } from "./families.ts";
import { Jobs } from "./jobs.ts";
import { ObjectStorage } from "./storage.ts";
import { startPrinting } from "./tasks/print-order.ts";
import { proofObjectKey, renderProof } from "./tasks/render-proof.ts";
import { PROOF_TTL_MS } from "./tasks/sweep-storage.ts";

const approver = alias(schema.user, "approver");

/** A proof's content as one string, whatever the order of its keys and text edits. */
const canonicalContent = (content: ProofContent) =>
  JSON.stringify(
    {
      cast: content.cast,
      art: content.art ?? {},
      textEdits: content.textEdits.toSorted((x, y) =>
        x.pageId === y.pageId ? x.blockIndex - y.blockIndex : x.pageId < y.pageId ? -1 : 1,
      ),
    },
    (_key, value: unknown) =>
      value && typeof value === "object" && !Array.isArray(value)
        ? Object.fromEntries(Object.entries(value).toSorted(([x], [y]) => (x < y ? -1 : 1)))
        : value,
  );

/** Whether two proofs' contents show the same book. */
export const sameProofContent = (a: ProofContent, b: ProofContent) => canonicalContent(a) === canonicalContent(b);

/** The caller's role in `familyId`, or null when they aren't a member. */
const memberRole = (userId: string, familyId: string) =>
  Database.query((db) =>
    db
      .select({ role: schema.member.role })
      .from(schema.member)
      .where(and(eq(schema.member.userId, userId), eq(schema.member.organizationId, familyId))),
  ).pipe(Effect.map(([row]) => row?.role ?? null));

/**
 * Keeps one proof of a book showing `content`, the book as it is now (Sid, 2026-12-11): when one of the book's proofs
 * already shows it (an approved one first, as after the operator sends the book back), nothing new is made; otherwise
 * a new proof is recorded and rendered. Unapproved proofs that show anything else are deleted with their renders and
 * PDFs; approved proofs are never touched. Safe to
 * repeat and to run at the same time as another change: the book's row is locked while proofs are compared, so the
 * same content never gets two proofs. `retry` replaces a proof of the same content that isn't ready, for a render
 * that failed.
 */
export const refreshProof = Effect.fn("proofs.refresh")(function* (input: {
  readonly familyId: string;
  readonly bookId: string;
  readonly storyVersionId: string;
  readonly content: ProofContent;
  /** Who made the change that needed it; null when the worker finished drawing. */
  readonly requestedBy: string | null;
  readonly retry?: boolean;
}) {
  const content = yield* Schema.encodeEffect(ProofContent)(input.content).pipe(Effect.orDie);
  const decode = Schema.decodeUnknownSync(ProofContent);
  const { proof, created, replaced } = yield* Database.query((db) =>
    db.transaction(async (tx) => {
      await tx.execute(sql`select 1 from book where id = ${input.bookId} for update`);
      const proofs = await tx
        .select({
          id: schema.proof.id,
          status: schema.proof.status,
          content: schema.proof.content,
          taskId: schema.proof.taskId,
          approved: isNotNull(schema.proof.approvedAt),
        })
        .from(schema.proof)
        .where(eq(schema.proof.bookId, input.bookId))
        .orderBy(sql`${schema.proof.approvedAt} is null`, desc(schema.proof.createdAt));
      const same = proofs.find(
        (candidate) =>
          sameProofContent(decode(candidate.content), input.content) && !(input.retry && candidate.status !== "ready"),
      );
      const stale = proofs.filter((candidate) => !candidate.approved && candidate !== same);
      if (stale.length > 0)
        await tx.delete(schema.proof).where(
          inArray(
            schema.proof.id,
            stale.map((draft) => draft.id),
          ),
        );
      if (same) return { proof: same, created: false, replaced: stale };
      const id = `proof_${randomUUID()}`;
      await tx.insert(schema.proof).values({
        id,
        familyId: input.familyId,
        bookId: input.bookId,
        storyVersionId: input.storyVersionId,
        content,
        requestedBy: input.requestedBy,
      });
      return { proof: { id, taskId: null }, created: true, replaced: stale };
    }),
  );
  // A proof whose row was written but whose render never started (a crash in between) starts now; the key makes it once.
  if (!proof.taskId) {
    const { taskId } = yield* Jobs.use((jobs) =>
      jobs.spawn(renderProof, { proofId: proof.id }, { idempotencyKey: `proof:${proof.id}` }),
    ).pipe(Effect.orDie);
    yield* Database.query((db) => db.update(schema.proof).set({ taskId }).where(eq(schema.proof.id, proof.id)));
  }
  yield* Effect.forEach(replaced, (draft) =>
    releaseDeletedProof({ id: draft.id, familyId: input.familyId, taskId: draft.taskId }),
  );
  return { id: proof.id, created };
});

/** The proofs matching `where`, newest first, as the family sees them. */
export const proofSummaries = Effect.fn("proofs.summaries")(function* (
  where: SQL | undefined,
  manifest: StoryManifest,
  /** What a proof of the book would show now, to mark each proof current or out of date. */
  current: ProofContent,
) {
  const rows = yield* Database.query((db) =>
    db
      .select({
        id: schema.proof.id,
        status: schema.proof.status,
        taskId: schema.proof.taskId,
        objectKey: schema.proof.objectKey,
        pageCount: schema.proof.pageCount,
        bytes: schema.proof.bytes,
        content: schema.proof.content,
        createdAt: schema.proof.createdAt,
        requestedBy: schema.user.name,
        approvedAt: schema.proof.approvedAt,
        approvedBy: approver.name,
      })
      .from(schema.proof)
      .leftJoin(schema.user, eq(schema.user.id, schema.proof.requestedBy))
      .leftJoin(approver, eq(approver.id, schema.proof.approvedBy))
      .where(where)
      .orderBy(desc(schema.proof.createdAt))
      .limit(20),
  );
  const jobs = yield* Jobs;
  const proofs = yield* Effect.forEach(rows, (row) =>
    Effect.gen(function* () {
      let status: ProofSummary["status"] = row.status;
      if (status === "rendering" && row.taskId) {
        const task = yield* jobs.status(row.taskId).pipe(Effect.orElseSucceed(() => null));
        if (task && (task.state === "failed" || task.state === "cancelled")) status = "failed";
      }
      const content = yield* Schema.decodeUnknownEffect(ProofContent)(row.content).pipe(Effect.orDie);
      return {
        id: row.id,
        status,
        objectKey: row.objectKey,
        pageCount: row.pageCount,
        bytes: row.bytes,
        createdAt: row.createdAt.toISOString(),
        requestedBy: row.requestedBy,
        approvedAt: row.approvedAt?.toISOString() ?? null,
        approvedBy: row.approvedAt ? row.approvedBy : null,
        expiresAt: row.approvedAt ? null : new Date(row.createdAt.getTime() + PROOF_TTL_MS).toISOString(),
        castNames: manifest.characterSlots.map((slot) => content.cast[slot.slotId]?.name ?? slot.label),
        current: sameProofContent(content, current),
      } satisfies ProofSummary;
    }),
  );
  return proofs;
});

/**
 * A parent approves a book's proof for print (brief, "Recommended design"): the PDF they downloaded and checked is the
 * one a print order will use. Needs a role that edits books; only a ready proof of a book can be approved, and only
 * once, so approving it again keeps the first approval. An approved proof is kept as long as its family (D31).
 */
export const approveProof = Effect.fn("proofs.approve")(function* (userId: string, proofId: string) {
  const [row] = yield* Database.query((db) =>
    db
      .select({ familyId: schema.proof.familyId, bookId: schema.proof.bookId, status: schema.proof.status })
      .from(schema.proof)
      .where(eq(schema.proof.id, proofId)),
  );
  if (!row) return yield* new NotFound({ entity: "proof", id: proofId });
  yield* requireFamilyAccess(userId, row.familyId, "edit");
  if (!row.bookId) return yield* new InvalidInput({ message: "Only a proof of a book can be approved for print." });
  if (row.status !== "ready")
    return yield* new InvalidInput({
      message: "The proof is still rendering. Approve it once you've checked the PDF.",
    });
  yield* Database.query((db) =>
    db
      .update(schema.proof)
      .set({ approvedAt: new Date(), approvedBy: userId })
      .where(and(eq(schema.proof.id, proofId), isNull(schema.proof.approvedAt))),
  );
  // Printing needs an approved proof as well as an approved book and a paid order (D63); when the proof comes last,
  // this is what sends the book.
  const bookId = row.bookId;
  const [order] = yield* Database.query((db) =>
    db.select({ id: schema.bookOrder.id }).from(schema.bookOrder).where(eq(schema.bookOrder.bookId, bookId)),
  );
  if (order) yield* startPrinting(order.id, "proof");
});

/** A page's text with the proof's edits applied, tokens resolved: what BookPage prints. */
export const proofPageText = (page: Page, content: ProofContent) =>
  pageText(page).map((block, blockIndex) => ({
    style: block.style,
    text: resolveText(
      content.textEdits.find((edit) => edit.pageId === page.pageId && edit.blockIndex === blockIndex)?.content ??
        block.content,
      content.cast,
    ),
  }));

/**
 * Everything the print page draws for a proof, for the worker's Chromium holding a print token (no session).
 * Fails with NotFound for an unknown proof or a bad or expired token, so the page reveals nothing.
 */
export const printableProof = Effect.fn("proofs.printable")(function* (proofId: string, token: string) {
  const auth = yield* Auth;
  if (!auth.printToken.verify(proofId, token)) return yield* new NotFound({ entity: "proof", id: proofId });
  const [row] = yield* Database.query((db) =>
    db
      .select({
        storyVersionId: schema.proof.storyVersionId,
        storyId: schema.storyVersion.storyId,
        version: schema.storyVersion.version,
        manifest: schema.storyVersion.manifest,
        content: schema.proof.content,
      })
      .from(schema.proof)
      .innerJoin(schema.storyVersion, eq(schema.storyVersion.id, schema.proof.storyVersionId))
      .where(eq(schema.proof.id, proofId)),
  );
  if (!row) return yield* new NotFound({ entity: "proof", id: proofId });
  const manifest: StoryManifest = yield* decodeStoryManifest(row.manifest).pipe(Effect.orDie);
  const content = yield* Schema.decodeUnknownEffect(ProofContent)(row.content).pipe(Effect.orDie);
  const pages = manifest.pages.map((page) => ({
    pageId: page.pageId,
    layers: content.art?.[page.pageId] ?? composePage({ storyId: row.storyId, version: row.version }, page),
    text: proofPageText(page, content),
  }));
  return { storyId: row.storyId, version: row.version, manifest, cast: content.cast, pages };
});

// families/<familyId>/books/<bookId>/<area>/..., as written by the photo book's tasks.
const BOOK_FILE_KEY = /^families\/([^/]+)\/books\/([^/]+)\/(likeness|pages|photos)\//;
// families/<familyId>/proofs/<proofId>.pdf, as written by the render task.
const PROOF_KEY = /^families\/([^/]+)\/proofs\/([^/]+)\.pdf$/;

/**
 * Whether `userId` may download the object at `key` under `families/`: a book's drawn art (D56), a proof's PDF, while its proof exists, for any
 * member of that family. A PDF whose proof was deleted is gone for the family even before the sweep removes it (D32).
 */
export const canReadFamilyFile = Effect.fn("proofs.canReadFamilyFile")(function* (userId: string, key: string) {
  if (key.includes("..")) return false;
  // A book's sheets and pages for its family's members; its photos only for those who edit books (D56).
  const book = BOOK_FILE_KEY.exec(key);
  if (book) {
    const [familyId, bookId, area] = [book[1]!, book[2]!, book[3]!];
    const [row] = yield* Database.query((db) =>
      db
        .select({ id: schema.book.id })
        .from(schema.book)
        .where(and(eq(schema.book.id, bookId), eq(schema.book.familyId, familyId))),
    );
    const role = row ? yield* memberRole(userId, familyId) : null;
    return role !== null && roleCan(role, { book: [area === "photos" ? "edit" : "read"] });
  }
  const match = PROOF_KEY.exec(key);
  if (!match) return false;
  const [familyId, proofId] = [match[1]!, match[2]!];
  const [proof] = yield* Database.query((db) =>
    db
      .select({ id: schema.proof.id })
      .from(schema.proof)
      .where(and(eq(schema.proof.id, proofId), eq(schema.proof.familyId, familyId))),
  );
  if (!proof) return false;
  const role = yield* memberRole(userId, familyId);
  return role !== null && roleCan(role, { book: ["read"] });
});

/** Frees what a deleted proof held: cancels its render and deletes its PDF. Best-effort; the sweep catches the rest. */
export const releaseDeletedProof = (proof: {
  readonly id: string;
  readonly familyId: string;
  readonly taskId: string | null;
}) =>
  Effect.gen(function* () {
    if (proof.taskId) yield* Jobs.use((jobs) => jobs.cancel(proof.taskId!)).pipe(Effect.ignore);
    yield* ObjectStorage.use((storage) => storage.delete(proofObjectKey(proof.familyId, proof.id))).pipe(Effect.ignore);
  });
