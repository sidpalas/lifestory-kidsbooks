import { readFile } from "node:fs/promises";

import { Cause, Effect, Exit, Layer } from "effect";
import { describe, expect, it } from "vitest";

import { manifestAssets, storyAssetKey } from "../src/book-format/manifest.ts";
import { Database } from "../src/database.ts";
import { StoryNotPublishable } from "../src/errors.ts";
import type { StoredObject } from "../src/storage.ts";
import { importStoryVersion } from "../src/stories.ts";
import { memoryObjectStorage } from "../src/testing.ts";

const dir = new URL("../../../fixtures/stories/kite-day/", import.meta.url);
const read = (asset: string) => readFile(new URL(asset, dir));
const key = (asset: string) => storyAssetKey("story_kite_day", 1, asset);

describe("importStoryVersion", () => {
  it("lists every issue Studio's publish would, of every kind at once, and writes nothing", async () => {
    const manifest = JSON.parse(await readFile(new URL("manifest.json", dir), "utf8"));
    manifest.trim.bleedIn = 0;
    manifest.pages[0].frames[0].paragraphs[1].content = "{{hero.they}}'s up the hill.";
    const [variableFont] = manifest.fonts.map((font: { asset: string }) => font.asset);
    const missing = manifest.pages[1].illustration.layers[0].asset;
    // A WOFF2 header with one table, fvar: what a variable font's directory starts with.
    const fvar = new Uint8Array(48 + 5);
    new DataView(fvar.buffer).setUint32(0, 0x774f4632);
    new DataView(fvar.buffer).setUint16(12, 1);
    fvar.set([47, 0x10], 48);
    const objects = new Map<string, StoredObject>();

    const exit = await Effect.runPromiseExit(
      importStoryVersion({
        id: "story_kite_day_v1",
        storyId: "story_kite_day",
        version: 1,
        manifest,
        readAsset: async (asset) =>
          asset === missing
            ? undefined
            : { body: asset === variableFont ? fvar : await read(asset), contentType: "application/octet-stream" },
        publishedAt: new Date("2026-11-24T12:00:00Z"),
      }).pipe(
        Effect.provide(
          Layer.mergeAll(memoryObjectStorage(objects), Layer.succeed(Database, {} as Database["Service"])),
        ),
      ),
    );

    const failure = Exit.isFailure(exit) ? Cause.squash(exit.cause) : undefined;
    expect(failure).toBeInstanceOf(StoryNotPublishable);
    expect((failure as StoryNotPublishable).issues).toEqual([
      `${missing}: file missing`,
      expect.stringMatching(/^p01: \{\{hero\.they\}\}'s/),
      "trim.bleedIn: 0 in; Lulu prints a 0.125 in bleed",
      `${variableFont}: variable font; use static instances`,
    ]);
    expect(objects.size).toBe(0);
  });

  it("lists every problem with the manifest's shape, not only the first", async () => {
    const manifest = JSON.parse(await readFile(new URL("manifest.json", dir), "utf8"));
    delete manifest.textStyles.body;
    delete manifest.pages[1].frames;
    const exit = await Effect.runPromiseExit(
      importStoryVersion({
        id: "story_kite_day_v1",
        storyId: "story_kite_day",
        version: 1,
        manifest,
        readAsset: async () => undefined,
        publishedAt: null,
      }).pipe(
        Effect.provide(
          Layer.mergeAll(memoryObjectStorage(new Map()), Layer.succeed(Database, {} as Database["Service"])),
        ),
      ),
    );
    const failure = Exit.isFailure(exit) ? Cause.squash(exit.cause) : undefined;
    expect((failure as StoryNotPublishable).issues).toEqual([
      "textStyles › body: Missing key",
      "pages › p02 › frames: Missing key",
    ]);
  });

  it("refuses changed files under a stored version and writes nothing, not even the missing ones", async () => {
    const manifest = JSON.parse(await readFile(new URL("manifest.json", dir), "utf8"));
    const [changedAsset, missingAsset, ...rest] = manifestAssets(manifest);
    // The stored version: every file as the fixture has it, except one with different bytes and one never uploaded.
    const objects = new Map<string, StoredObject>();
    for (const asset of rest) objects.set(key(asset), { body: await read(asset), contentType: "image/svg+xml" });
    const oldBytes = new TextEncoder().encode("the art as first published");
    objects.set(key(changedAsset!), { body: oldBytes, contentType: "image/svg+xml" });

    const exit = await Effect.runPromiseExit(
      importStoryVersion({
        id: "story_kite_day_v1",
        storyId: "story_kite_day",
        version: 1,
        manifest,
        readAsset: async (asset) => ({ body: await read(asset), contentType: "image/svg+xml" }),
        publishedAt: new Date("2026-11-24T12:00:00Z"),
      }).pipe(
        // The refusal comes before any database access; a query would fail on this empty service.
        Effect.provide(
          Layer.mergeAll(memoryObjectStorage(objects), Layer.succeed(Database, {} as Database["Service"])),
        ),
      ),
    );

    expect(Exit.isFailure(exit)).toBe(true);
    expect(String(Exit.isFailure(exit) && exit.cause)).toContain(
      `already has different files; add a new version:\n${changedAsset}`,
    );
    expect(objects.get(key(changedAsset!))?.body).toBe(oldBytes);
    expect(objects.has(key(missingAsset!))).toBe(false);
  });
});
