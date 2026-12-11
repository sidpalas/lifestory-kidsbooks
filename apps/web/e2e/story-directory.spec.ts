import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { crc32, deflateRawSync } from "node:zlib";

import { expect, type Page, test } from "@playwright/test";

// Importing a story directory in Studio (D65): the zip story-from-export.ts's output makes, laid out as macOS's
// Compress writes it (one top folder, plus __MACOSX), arrives as a draft; Check lists every issue the script import
// would (the shared checker), importing again at the same address replaces the draft, and it publishes.
const kiteDay = resolve("fixtures/stories/kite-day");

/** A zip of `files` (path to bytes), deflated, with a central directory: what `zip` and macOS write. */
const zipOf = (files: Record<string, Buffer>) => {
  const parts: Array<Buffer> = [];
  const central: Array<Buffer> = [];
  let offset = 0;
  for (const [path, body] of Object.entries(files)) {
    const name = Buffer.from(path);
    const data = deflateRawSync(body);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x800, 6);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(crc32(body), 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(body.length, 22);
    local.writeUInt16LE(name.length, 26);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(20, 4);
    entry.writeUInt16LE(20, 6);
    entry.writeUInt16LE(0x800, 8);
    entry.writeUInt16LE(8, 10);
    entry.writeUInt32LE(crc32(body), 16);
    entry.writeUInt32LE(data.length, 20);
    entry.writeUInt32LE(body.length, 24);
    entry.writeUInt16LE(name.length, 28);
    entry.writeUInt32LE(offset, 42);
    parts.push(local, name, data);
    central.push(entry, name);
    offset += 30 + name.length + data.length;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(central.length / 2, 8);
  end.writeUInt16LE(central.length / 2, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, directory, end]);
};

/** Kite Day's directory under `kite/`, at `slug`, with `edit` applied to its manifest and `drop` left out. */
const kiteZip = (slug: string, edit: (manifest: any) => void = () => {}, drop: ReadonlyArray<string> = []) => {
  const files: Record<string, Buffer> = { "__MACOSX/kite/._story.json": Buffer.from("resource fork") };
  const walk = (dir: string): Array<string> =>
    readdirSync(dir).flatMap((name) =>
      statSync(join(dir, name)).isDirectory() ? walk(join(dir, name)) : [join(dir, name)],
    );
  for (const file of walk(kiteDay)) {
    const path = relative(kiteDay, file);
    if (!drop.includes(path)) files[`kite/${path}`] = readFileSync(file);
  }
  const story = JSON.parse(files["kite/story.json"]!.toString());
  files["kite/story.json"] = Buffer.from(JSON.stringify({ ...story, slug, title: `Kite ${slug}` }));
  const manifest = JSON.parse(files["kite/manifest.json"]!.toString());
  edit(manifest);
  files["kite/manifest.json"] = Buffer.from(JSON.stringify(manifest));
  return { name: `${slug}.zip`, mimeType: "application/zip", buffer: zipOf(files) };
};

const importZip = async (page: Page, zip: ReturnType<typeof kiteZip>) => {
  await page.goto("/author");
  // Enabled once the page is interactive; a file chosen before that is never read.
  const input = page.getByLabel("Story folder as a zip");
  await expect(input).toBeEnabled();
  await input.setInputFiles(zip);
};

test("Studio imports a story directory as a draft, checks it like any draft, and publishes it", async ({ browser }) => {
  test.setTimeout(120_000);
  const slug = `kite-import-${Date.now().toString(36)}`;
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto("/__dev/log-me-in/operator@lifestory.dev?returnTo=/author");

  // A manifest that isn't book format 4's shape names every problem and creates nothing.
  await importZip(
    page,
    kiteZip(slug, (manifest) => {
      delete manifest.textStyles.body;
      delete manifest.pages[1].frames;
    }),
  );
  const refused = page.getByTestId("import-story").getByRole("alert");
  await expect(refused).toContainText("manifest.json isn't a book format 4 story");
  await expect(refused).toContainText("textStyles › body: Missing key");
  await expect(refused).toContainText("pages › p02 › frames: Missing key");
  await expect(page.getByText(`/${slug}`)).toHaveCount(0);

  // A missing file and a bleed Lulu doesn't print: it arrives as a draft, and Check lists both.
  await importZip(
    page,
    kiteZip(slug, (manifest) => (manifest.trim.bleedIn = 0), ["pages/p02/plate.svg"]),
  );
  await expect(page).toHaveURL(/\/author\/story_/);
  const storyUrl = page.url();
  await expect(page.getByTestId("authoring-meta")).toContainText("drafting version 1");
  await page.getByRole("button", { name: "Check" }).click();
  const issues = page.getByTestId("publish-issues");
  await expect(issues).toHaveAttribute("data-count", "2");
  await expect(issues).toContainText("pages/p02/plate.svg: file missing");
  await expect(issues).toContainText("trim.bleedIn: 0 in; Lulu prints a 0.125 in bleed");

  // The fixed directory at the same address replaces that draft, passes, and publishes.
  await importZip(page, kiteZip(slug));
  await expect(page).toHaveURL(storyUrl);
  await page.getByRole("button", { name: "Check" }).click();
  await expect(issues).toContainText("Ready to publish");
  await page.getByRole("button", { name: "Publish version 1" }).click();
  await expect(page.getByTestId("published-versions")).toContainText("Version 1 is published");
  await page.goto(`/stories/${slug}`);
  await expect(page.getByRole("heading", { name: `Kite ${slug}` })).toBeVisible();
  await context.close();
});
