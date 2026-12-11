import { isDeepStrictEqual } from "node:util";

import { schema } from "@lifestory/db";
import { and, asc, desc, eq, isNotNull, not, or, sql } from "drizzle-orm";
import { Effect, Schema, SchemaIssue } from "effect";

import {
  composePage,
  coverThumbnail,
  decodeStoryDraft,
  decodeStoryManifest,
  exampleCast,
  isVariableFont,
  manifestAssets,
  staticFontIssues,
  storyAgreementIssues,
  storyAssetKey,
  StoryManifest,
} from "./book-format/index.ts";
import type { StoryListing, StorySummary } from "./contracts.ts";
import { Database } from "./database.ts";
import { NotFound, StoryNotPublishable } from "./errors.ts";
import { printTrimIssues } from "./print-ready.ts";
import { ObjectStorage } from "./storage.ts";

/**
 * Whether `userId` is an operator (the admin role, D3), as SQL, so every story rule reads the role from the database
 * the same way. Aliased: the queries using it join `user` for the story's author.
 */
export const isOperatorSql = (userId: string) =>
  sql<boolean>`exists (select 1 from ${schema.user} as viewer where viewer.id = ${userId} and viewer.role = 'admin')`;

/** Whether `userId` may see the story among published ones: any story, unless only operators may (D60). */
const listedFor = (userId: string) => or(not(schema.story.operatorOnly), isOperatorSql(userId));

/**
 * Published stories `userId` may make books of, the catalogue a family picks from, each with the cover of its newest
 * published version: the cover page's art with the illustrator's stock figures (D56), as the story page shows it.
 * Nothing is drawn for it. Operator-only stories (D60) are listed for operators alone.
 */
export const listPublishedStories = Effect.fn("stories.listPublished")(function* (userId: string) {
  const rows = yield* Database.query((db) =>
    db
      .selectDistinctOn([schema.story.title, schema.story.id], {
        id: schema.story.id,
        slug: schema.story.slug,
        title: schema.story.title,
        summary: schema.story.summary,
        authorName: schema.user.name,
        operatorOnly: schema.story.operatorOnly,
        version: schema.storyVersion.version,
        manifest: schema.storyVersion.manifest,
      })
      .from(schema.story)
      .innerJoin(schema.user, eq(schema.user.id, schema.story.authorId))
      .innerJoin(schema.storyVersion, eq(schema.storyVersion.storyId, schema.story.id))
      .where(and(eq(schema.story.status, "published"), isNotNull(schema.storyVersion.publishedAt), listedFor(userId)))
      .orderBy(asc(schema.story.title), asc(schema.story.id), desc(schema.storyVersion.version)),
  );
  return yield* Effect.forEach(rows, ({ version, manifest: stored, ...story }) =>
    Effect.gen(function* () {
      const manifest = yield* decodeStoryManifest(stored).pipe(Effect.orDie);
      return { ...story, cover: coverThumbnail({ storyId: story.id, version }, manifest) } satisfies StoryListing;
    }),
  );
});

/**
 * Who may read a story version: a published version of a published story, anyone, or only operators when the story is
 * operator-only (D60); of a story not published yet or archived, its author. An unpublished version is the author's
 * draft (D37), read only through authoring and its files.
 */
const readableBy = (userId: string) =>
  and(
    isNotNull(schema.storyVersion.publishedAt),
    or(eq(schema.story.authorId, userId), and(eq(schema.story.status, "published"), listedFor(userId))),
  );

/** The newest version of a story that `userId` may read, decoded. Fails with NotFound when there is none. */
export const readableStoryVersion = Effect.fn("stories.readableVersion")(function* (userId: string, slug: string) {
  const [row] = yield* Database.query((db) =>
    db
      .select({
        id: schema.story.id,
        slug: schema.story.slug,
        title: schema.story.title,
        summary: schema.story.summary,
        authorName: schema.user.name,
        status: schema.story.status,
        operatorOnly: schema.story.operatorOnly,
        storyVersionId: schema.storyVersion.id,
        version: schema.storyVersion.version,
        manifest: schema.storyVersion.manifest,
      })
      .from(schema.story)
      .innerJoin(schema.user, eq(schema.user.id, schema.story.authorId))
      .innerJoin(schema.storyVersion, eq(schema.storyVersion.storyId, schema.story.id))
      .where(and(eq(schema.story.slug, slug), readableBy(userId)))
      .orderBy(desc(schema.storyVersion.version))
      .limit(1),
  );
  if (!row) return yield* new NotFound({ entity: "story", id: slug });
  const manifest: StoryManifest = yield* decodeStoryManifest(row.manifest).pipe(Effect.orDie);
  const { storyVersionId, version, manifest: _, status, operatorOnly, ...story } = row;
  // Only its author reads an archived story (D49), to preview it; nobody makes a book of it.
  return {
    story: story satisfies StorySummary,
    archived: status === "archived",
    operatorOnly,
    storyVersionId,
    version,
    manifest,
  };
});

/**
 * A story with the newest version `userId` may read, for previewing its pages: the illustrator's stock characters on
 * every page (D56), named by each role's example. Fails with NotFound when the story doesn't exist or isn't visible
 * to the user.
 */
export const getStoryPreview = Effect.fn("stories.getPreview")(function* (userId: string, slug: string) {
  const { story, archived, operatorOnly, version, manifest } = yield* readableStoryVersion(userId, slug);
  const pages = manifest.pages.map((page) => ({
    pageId: page.pageId,
    layers: composePage({ storyId: story.id, version }, page),
  }));
  return { story, archived, operatorOnly, version, manifest, cast: exampleCast(manifest), pages };
});

// No ".." anywhere: some S3 servers normalize paths, which would let a key climb out of the story.
const STORY_ASSET_KEY = /^(?!.*\.\.)stories\/([^/]+)\/v(\d+)\/.+$/;

/**
 * Whether `userId` may download the object at `key` under `stories/`: by the same rule as getStoryPreview, or as a
 * member of a family with a book of that version, so books of an archived story (D49) still draw.
 */
export const canReadStoryAsset = Effect.fn("stories.canReadAsset")(function* (userId: string, key: string) {
  const match = STORY_ASSET_KEY.exec(key);
  if (!match) return false;
  const [, storyId, version] = match;
  // The author reads every version's files, including the unpublished draft's (D37).
  const authored = yield* Database.query((db) =>
    db
      .select({ id: schema.story.id })
      .from(schema.story)
      .where(and(eq(schema.story.id, storyId!), eq(schema.story.authorId, userId))),
  );
  if (authored.length > 0) return true;
  const rows = yield* Database.query((db) =>
    db
      .select({ id: schema.storyVersion.id })
      .from(schema.storyVersion)
      .innerJoin(schema.story, eq(schema.story.id, schema.storyVersion.storyId))
      .where(
        and(
          eq(schema.storyVersion.storyId, storyId!),
          eq(schema.storyVersion.version, Number(version)),
          readableBy(userId),
        ),
      )
      .limit(1),
  );
  if (rows.length > 0) return true;
  const booked = yield* Database.query((db) =>
    db
      .select({ id: schema.book.id })
      .from(schema.book)
      .innerJoin(schema.storyVersion, eq(schema.storyVersion.id, schema.book.storyVersionId))
      .innerJoin(
        schema.member,
        and(eq(schema.member.organizationId, schema.book.familyId), eq(schema.member.userId, userId)),
      )
      .where(and(eq(schema.storyVersion.storyId, storyId!), eq(schema.storyVersion.version, Number(version))))
      .limit(1),
  );
  return booked.length > 0;
});

/** "pages › p02 › frames › 0 › box: …" for each of a schema failure's issues, naming pages by their ID. */
export const schemaIssueLines = (input: unknown, error: Schema.SchemaError): ReadonlyArray<string> => {
  const pages = (input as { readonly pages?: unknown } | null)?.pages;
  const pageId = (index: number) => {
    const id = Array.isArray(pages) ? (pages[index] as { readonly pageId?: unknown } | null)?.pageId : undefined;
    return typeof id === "string" ? id : index;
  };
  return SchemaIssue.makeFormatterStandardSchemaV1()(error.issue).issues.map((issue) => {
    const path = (issue.path ?? []).map((segment) => (typeof segment === "object" ? segment.key : segment));
    const parts = path.map((key, i) => (path[i - 1] === "pages" && typeof key === "number" ? pageId(key) : key));
    return parts.length > 0 ? `${parts.map(String).join(" › ")}: ${issue.message}` : issue.message;
  });
};

/** The files a story version has so far, by their path in the manifest. */
export interface VersionFiles {
  readonly has: (asset: string) => boolean;
  /** A file `has` says is there. */
  readonly read: (asset: string) => Effect.Effect<Uint8Array>;
}

/**
 * Everything that stops a story version being published, each on its own line; empty when it can be. The one rule set
 * for both ways in: Studio's Check and Publish (D37), and importing a story directory (D33, the seed). `input` is the
 * manifest as stored or uploaded. Its trim, fonts, and verbs are checked here rather than when decoding, so versions
 * stored before those rules stay readable.
 */
export const storyVersionIssues = Effect.fn("stories.versionIssues")(function* (input: unknown, files: VersionFiles) {
  const decoded = yield* Effect.result(Schema.decodeUnknownEffect(StoryManifest)(input, { errors: "all" }));
  if (decoded._tag === "Failure") {
    const draft = yield* Effect.result(decodeStoryDraft(input));
    return [
      ...schemaIssueLines(input, decoded.failure),
      // The trim decides the whole layout, so the author hears about it before the rest is done.
      ...(draft._tag === "Success" ? printTrimIssues(draft.success.trim) : []),
    ];
  }
  const manifest = decoded.success;
  const fonts = yield* Effect.forEach(
    manifest.fonts.filter((font) => files.has(font.asset)),
    (font) =>
      files.read(font.asset).pipe(Effect.map((body) => ({ asset: font.asset, variable: isVariableFont(body) }))),
  );
  return [
    ...manifestAssets(manifest)
      .filter((asset) => !files.has(asset))
      .map((asset) => `${asset}: file missing`),
    // Fonts must be static so PDFs embed them as real fonts, not Type 3 (D27).
    ...staticFontIssues(manifest),
    // Verbs must agree with every pronoun the cast may have.
    ...storyAgreementIssues(manifest.pages),
    // The trim must suit the printer: Lulu's bleed and safe margin (D35).
    ...printTrimIssues(manifest.trim),
    ...fonts.filter((font) => font.variable).map((font) => `${font.asset}: variable font; use static instances`),
  ];
});

export interface StoryVersionImport {
  readonly id: string;
  readonly storyId: string;
  readonly version: number;
  /** Unvalidated manifest JSON, as an author would upload it. */
  readonly manifest: unknown;
  /** Reads an asset the manifest references, by its path in the manifest; undefined when there's no such file. */
  readonly readAsset: (
    asset: string,
  ) => Promise<{ readonly body: Uint8Array; readonly contentType: string } | undefined>;
  readonly publishedAt: Date | null;
}

/**
 * Writes a version's files under its folder. A version's files never change once written, like its manifest: books,
 * proofs, and figures were drawn from them. Every file is compared before anything is written, so a
 * refused write changes nothing; only files still missing (an import that stopped partway) are uploaded.
 */
const storeVersionFiles = Effect.fn("stories.storeVersionFiles")(function* (
  storyId: string,
  version: number,
  files: ReadonlyArray<{ readonly asset: string; readonly body: Uint8Array; readonly contentType: string }>,
) {
  const storage = yield* ObjectStorage;
  const storedKeys = new Set((yield* storage.list(storyAssetKey(storyId, version, ""))).map((object) => object.key));
  const missing: Array<(typeof files)[number]> = [];
  const changed: Array<string> = [];
  for (const file of files) {
    const key = storyAssetKey(storyId, version, file.asset);
    if (!storedKeys.has(key)) missing.push(file);
    else if (!Buffer.from((yield* storage.get(key)).body).equals(file.body)) changed.push(file.asset);
  }
  if (changed.length > 0) {
    return yield* Effect.die(
      new Error(`story ${storyId} v${version} already has different files; add a new version:\n${changed.join("\n")}`),
    );
  }
  for (const file of missing)
    yield* storage.put(storyAssetKey(storyId, version, file.asset), file.body, file.contentType);
});

/**
 * Validates a story version, uploads its assets, and records it. Fails with StoryNotPublishable listing every issue
 * (storyVersionIssues, the checks Studio's Publish runs) before writing anything. Idempotent: assets are written to
 * keys derived from the story and version, and an existing version is left as it is. A version whose stored manifest
 * or files differ is a defect, because published versions never change; add a new version instead.
 */
export const importStoryVersion = Effect.fn("stories.importVersion")(function* (input: StoryVersionImport) {
  const shape = yield* Effect.result(decodeStoryDraft(input.manifest));
  const read = yield* Effect.forEach(shape._tag === "Success" ? manifestAssets(shape.success) : [], (asset) =>
    Effect.promise(() => input.readAsset(asset)).pipe(Effect.map((file) => (file ? [{ asset, ...file }] : []))),
  );
  const files = read.flat();
  const byAsset = new Map(files.map((file) => [file.asset, file.body]));
  const issues = yield* storyVersionIssues(input.manifest, {
    has: (asset) => byAsset.has(asset),
    read: (asset) => Effect.succeed(byAsset.get(asset)!),
  });
  if (issues.length > 0) return yield* new StoryNotPublishable({ issues });
  const manifest: StoryManifest = yield* decodeStoryManifest(input.manifest).pipe(Effect.orDie);
  yield* storeVersionFiles(input.storyId, input.version, files);
  const [stored] = yield* Database.query(async (db) => {
    await db
      .insert(schema.storyVersion)
      .values({
        id: input.id,
        storyId: input.storyId,
        version: input.version,
        manifest,
        publishedAt: input.publishedAt,
      })
      .onConflictDoNothing();
    return db
      .select({ manifest: schema.storyVersion.manifest })
      .from(schema.storyVersion)
      .where(and(eq(schema.storyVersion.storyId, input.storyId), eq(schema.storyVersion.version, input.version)));
  });
  // jsonb doesn't keep key order, so compare structurally, and decode the stored one the same way.
  const storedManifest = stored ? yield* decodeStoryManifest(stored.manifest).pipe(Effect.orDie) : undefined;
  if (!isDeepStrictEqual(storedManifest, manifest)) {
    return yield* Effect.die(
      new Error(`story ${input.storyId} v${input.version} already exists with a different manifest; add a new version`),
    );
  }
});
