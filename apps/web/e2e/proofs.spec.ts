import type { ServerServices } from "@lifestory/core";
import { expect, test } from "@playwright/test";
import { Effect } from "effect";

import { markDrawn } from "./drawn.ts";

// Chromium writes page dictionaries and font names uncompressed, so the PDF's structure can be read from its bytes.
const pdfFacts = (pdf: Buffer) => {
  const text = pdf.toString("latin1");
  return {
    pages: text.match(/\/Type\s*\/Page(?![a-zA-Z])/g)?.length ?? 0,
    fonts: [...new Set([...text.matchAll(/\/FontName\s*\/[A-Z]{6}\+([\w-]+)/g)].map((match) => match[1]))],
  };
};

test("a drawn book's print-ready PDF proof makes itself, and only the family downloads it", async ({
  page,
  browser,
  request,
}) => {
  // A book of the sample story with two new family members, made directly (books.spec.ts makes one in the UI).
  // Imported here, not at the top, so Playwright's runner doesn't load @lifestory/core to list the tests (parts.spec.ts).
  const { createBook, listBooks, makeServerRuntime } = await import("@lifestory/core");
  const runtime = makeServerRuntime();
  const run = <A, E>(effect: Effect.Effect<A, E, ServerServices>) => runtime.runPromise(effect);
  const suffix = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
  let bookId = "";
  try {
    const [parent, family] = ["user_parent", "org_example_family"];
    const hero = {
      name: `Ivy ${suffix}`,
      title: null,
      pronouns: "she/her",
      age: "young-child",
    } as const;
    const grown = {
      name: `Ray ${suffix}`,
      title: "Dad",
      pronouns: "he/him",
      age: "adult",
    } as const;
    // Another copy next to the family's books of the story from earlier tests and runs (D47).
    const existing = (await run(listBooks(parent, family))).books.map((book) => book.id);
    ({ id: bookId } = await run(
      createBook(parent, family, { slug: "the-kite-day", cast: { hero: hero, grownup: grown }, existing }),
    ));
    await markDrawn(bookId);
  } finally {
    await runtime.dispose();
  }

  await page.goto(`/__dev/log-me-in/parent@lifestory.dev?returnTo=/books/${bookId}`);
  const proofs = page.getByRole("region", { name: "PDF proofs" }).getByTestId("proof");
  await expect(proofs).toHaveCount(1);
  // The worker renders it with headless Chromium; the list polls until it's ready.
  await expect(proofs.first()).toHaveAttribute("data-status", "ready", { timeout: 60_000 });
  await expect(proofs.first()).toContainText(`Ivy ${suffix} & Ray ${suffix}`);
  await expect(proofs.first()).toContainText("3 pages");

  const href = await proofs
    .first()
    .getByRole("link", { name: /Download PDF/ })
    .getAttribute("href");
  expect(href).toMatch(/^\/api\/files\/families\/[^/]+\/proofs\/proof_[\w-]+\.pdf$/);
  const download = await page.request.get(href!);
  expect(download.status()).toBe(200);
  expect(download.headers()["content-type"]).toBe("application/pdf");
  expect(download.headers()["content-disposition"]).toMatch(/^attachment/);
  // One PDF page per book page, with the story's font, and print-ready for Lulu (D35): 8.5 in trim + 0.125 in bleed
  // per side with TrimBox and BleedBox, nothing transparent, fonts embedded, art at 300 ppi.
  const pdf = await download.body();
  const facts = pdfFacts(pdf);
  expect(facts.pages).toBe(3);
  expect(facts.fonts).toContain("Literata-Regular");
  // Imported here, not at the top, so Playwright's runner doesn't load @lifestory/core to list the tests (parts.spec.ts).
  const { checkPrintReady } = await import("@lifestory/core");
  const printReady = await checkPrintReady(pdf, { widthIn: 8.5, heightIn: 8.5 });
  expect(printReady.issues).toEqual([]);
  expect(printReady.images).toHaveLength(3);
  expect(printReady.images.every((image) => image.ppi === 300)).toBe(true);

  // The grandparent is a viewer in the same family: they can download proofs but not approve them.
  const viewer = await browser.newPage();
  await viewer.goto(`/__dev/log-me-in/grandparent@lifestory.dev?returnTo=/books/${bookId}`);
  await expect(viewer.getByTestId("proof").first()).toHaveAttribute("data-status", "ready");
  await expect(viewer.getByRole("button", { name: /^Approve/ })).toHaveCount(0);
  expect((await viewer.request.get(href!)).status()).toBe(200);
  await viewer.close();

  // Someone in another family can't, even with the link, and nobody signed out can.
  const outsider = await browser.newPage();
  await outsider.goto("/__dev/log-me-in/operator@lifestory.dev?returnTo=/");
  expect((await outsider.request.get(href!)).status()).toBe(404);
  await outsider.close();
  expect((await request.get(href!)).status()).toBe(401);
});

test("the print page needs the worker's print token, not a session", async ({ page }) => {
  await page.goto("/__dev/log-me-in/parent@lifestory.dev?returnTo=/");
  for (const query of ["", "?token=forged.signature"]) {
    expect((await page.request.get(`/print/proofs/proof_does-not-matter${query}`)).status()).toBe(404);
  }
});

test("a book's proof follows its changes: one draft of the book as it is, replaced when it changes", async () => {
  test.setTimeout(120_000);
  // Imported here, not at the top, so Playwright's runner doesn't load @lifestory/core to list the tests (parts.spec.ts).
  const core = await import("@lifestory/core");
  const runtime = core.makeServerRuntime();
  const run = <A, E>(effect: Effect.Effect<A, E, ServerServices>) => runtime.runPromise(effect);
  const outcome = <A, E>(effect: Effect.Effect<A, E, ServerServices>) =>
    run(effect.pipe(Effect.match({ onSuccess: () => "ok", onFailure: (error) => (error as { _tag: string })._tag })));
  const proofRows = async (bookId: string) =>
    (
      await run(
        core.Database.use(({ pool }) =>
          Effect.promise(() =>
            pool.query("select id, task_id, requested_by from proof where book_id = $1 order by created_at", [bookId]),
          ),
        ),
      )
    ).rows as Array<{ id: string; task_id: string; requested_by: string | null }>;
  const taskState = async (taskId: string) => (await run(core.Jobs.use((jobs) => jobs.status(taskId)))).state;
  try {
    const suffix = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
    const [parent, family] = ["user_parent", "org_example_family"];
    const existing = (await run(core.listBooks(parent, family))).books.map((book) => book.id);
    const { id: bookId } = await run(
      core.createBook(parent, family, {
        slug: "the-kite-day",
        cast: {
          hero: { name: `Nell ${suffix}`, title: null, pronouns: "she/her", age: "young-child" },
          grownup: { name: `Abe ${suffix}`, title: "Dad", pronouns: "he/him", age: "adult" },
        },
        existing,
      }),
    );
    // A draft book has no proof, whatever changes; drawing it makes one, which nobody asked for.
    await run(core.saveTextEdit(parent, { bookId, pageId: "p02", blockIndex: 0, content: "A draft's words." }));
    expect(await proofRows(bookId)).toEqual([]);
    await markDrawn(bookId);
    const [first, ...others] = await proofRows(bookId);
    expect(others).toEqual([]);
    expect(first!.requested_by).toBeNull();
    // Nothing changed, nothing new: refreshing again (a retried task step) finds the same proof.
    expect(await run(core.refreshBookProof(bookId, { requestedBy: null }))).toBe(first!.id);

    // A text edit replaces it: the old row goes and its render stops; the new one names who changed the book.
    await run(core.saveTextEdit(parent, { bookId, pageId: "p02", blockIndex: 0, content: "Nell flew the kite." }));
    const [second, ...more] = await proofRows(bookId);
    expect(more).toEqual([]);
    expect(second!.id).not.toBe(first!.id);
    expect(second!.requested_by).toBe(parent);
    expect(["cancelled", "completed"]).toContain(await taskState(first!.task_id));

    // A render that failed: the list says so, a viewer can't retry, the parent's "Try again" replaces it.
    await run(core.Jobs.use((jobs) => jobs.cancel(second!.task_id)));
    const failed = (await run(core.listBookProofs(parent, bookId))).proofs;
    expect(failed.map((proof) => [proof.id, proof.status, proof.current])).toEqual([[second!.id, "failed", true]]);
    expect(await outcome(core.requestBookProof("user_grandparent", bookId))).toBe("Forbidden");
    const retried = await run(core.requestBookProof(parent, bookId));
    expect((await proofRows(bookId)).map((row) => row.id)).toEqual([retried.id]);
    expect(retried.id).not.toBe(second!.id);
  } finally {
    await runtime.dispose();
  }
});

test("deleting a book deletes its proofs' PDFs, and no PDF is served without its proof", async ({ page }) => {
  test.setTimeout(150_000);
  // Imported here, not at the top, so Playwright's runner doesn't load @lifestory/core to list the tests (parts.spec.ts).
  const core = await import("@lifestory/core");
  const runtime = core.makeServerRuntime();
  const run = <A, E>(effect: Effect.Effect<A, E, ServerServices>) => runtime.runPromise(effect);
  const stored = (key: string) =>
    run(
      core.ObjectStorage.use((storage) => storage.get(key)).pipe(
        Effect.match({ onSuccess: () => true, onFailure: () => false }),
      ),
    );
  try {
    const suffix = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
    const [parent, family] = ["user_parent", "org_example_family"];
    const hero = {
      name: `Wren ${suffix}`,
      title: null,
      pronouns: "she/her",
      age: "young-child",
    } as const;
    const grown = {
      name: `Otto ${suffix}`,
      title: "Dad",
      pronouns: "he/him",
      age: "adult",
    } as const;
    const existing = (await run(core.listBooks(parent, family))).books.map((book) => book.id);
    const { id: bookId } = await run(
      core.createBook(parent, family, {
        slug: "the-kite-day",
        cast: { hero: hero, grownup: grown },
        existing,
      }),
    );
    await markDrawn(bookId);
    const [proof] = (await run(core.listBookProofs(parent, bookId))).proofs;
    let objectKey = "";
    await expect
      .poll(
        async () => {
          const ready = (await run(core.listBookProofs(parent, bookId))).proofs.find((p) => p.id === proof!.id);
          objectKey = ready?.objectKey ?? "";
          return ready?.status;
        },
        { timeout: 90_000 },
      )
      .toBe("ready");
    await run(core.approveProof(parent, proof!.id));

    await page.goto("/__dev/log-me-in/grandparent@lifestory.dev?returnTo=/");
    const href = `/api/files/${objectKey}`;
    // A viewer of the family downloads it while the proof exists.
    expect((await page.request.get(href)).status()).toBe(200);

    // A PDF under the family with no proof row (one a render wrote after its proof was deleted) isn't served.
    const orphan = `families/${family}/proofs/proof_orphan-${suffix}.pdf`;
    await run(
      core.ObjectStorage.use((storage) => storage.put(orphan, new Uint8Array([37, 80, 68, 70]), "application/pdf")),
    );
    expect((await page.request.get(`/api/files/${orphan}`)).status()).toBe(404);
    await run(core.ObjectStorage.use((storage) => storage.delete(orphan)));

    // Deleting the book deletes its approved proof and the PDF itself, not just the row.
    await run(core.deleteBook(parent, bookId));
    expect(await stored(objectKey)).toBe(false);
    expect((await page.request.get(href)).status()).toBe(404);
  } finally {
    await runtime.dispose();
  }
});
