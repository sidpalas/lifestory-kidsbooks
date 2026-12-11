// Importing a story directory into Studio (D65): a zip of story.json, manifest.json and the files it names, as
// story-from-export.ts writes it. The browser reads the zip and sends each file through the draft's ordinary upload
// route, one request per file, so the per-file limits and checks (D37) hold and the server never holds the whole book;
// then it saves the manifest, pointed at the uploaded files, as the draft. The author previews it, checks, and
// publishes it in the editor like any draft.
import { manifestAssets, schemaIssueLines, StoryDraft, unwrapResult, withAssetPaths } from "@lifestory/core/contracts";
import { useHydrated, useRouter } from "@tanstack/react-router";
import { Cause, Exit, Schema } from "effect";
import { useState } from "react";

import { Button } from "~/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "~/components/ui/card";
import { FileInput } from "~/components/ui/file-input";
import { readZip } from "~/lib/zip";
import { DraftForImportResult, draftForImportFn, SaveDraftResult, saveDraftFn } from "~/server/authoring";

import { message, uploadDraftFile } from "./fields";

/** What story.json says that Studio uses; its ID, version and date don't apply to a draft. */
const StoryFile = Schema.Struct({ slug: Schema.String, title: Schema.String, summary: Schema.String });

/** Files uploaded at once: enough to keep the line busy, few enough that the web server holds little at a time. */
const UPLOADS_AT_ONCE = 3;

/** Fails with what's wrong with the zip as an Error, or with `lines` when the manifest isn't book format 4's shape. */
class ImportProblem extends Error {
  readonly lines: ReadonlyArray<string>;
  constructor(text: string, lines: ReadonlyArray<string> = []) {
    super(text);
    this.lines = lines;
  }
}

async function importStoryZip(zip: File, progress: (text: string) => void) {
  progress("Reading the zip…");
  const entries = await readZip(zip);
  // story.json at the top, or in the one folder the zip holds (as macOS's Compress makes it).
  const storyPath = [...entries.keys()]
    .filter((name) => name === "story.json" || name.endsWith("/story.json"))
    .toSorted((a, b) => a.length - b.length)[0];
  if (!storyPath) throw new ImportProblem("The zip has no story.json. Zip the story's folder as it was built.");
  const root = storyPath.slice(0, -"story.json".length);
  const json = async (name: string) => {
    const entry = entries.get(root + name);
    if (!entry) throw new ImportProblem(`The zip has no ${name} next to story.json.`);
    try {
      return JSON.parse(await (await entry()).text()) as unknown;
    } catch {
      throw new ImportProblem(`${name} isn't valid JSON.`);
    }
  };
  const storyExit = Schema.decodeUnknownExit(StoryFile)(await json("story.json"));
  if (Exit.isFailure(storyExit)) throw new ImportProblem("story.json needs a slug, a title and a summary.");
  const story = storyExit.value;
  const manifest = await json("manifest.json");
  const draftExit = Schema.decodeUnknownExit(StoryDraft)(manifest, { errors: "all" });
  if (Exit.isFailure(draftExit)) {
    const error = Cause.squash(draftExit.cause);
    throw new ImportProblem(
      "manifest.json isn't a book format 4 story, so nothing was imported:",
      Schema.isSchemaError(error) ? schemaIssueLines(manifest, error) : [message(error)],
    );
  }
  const draft = draftExit.value;

  const target = unwrapResult(DraftForImportResult)(
    await draftForImportFn({ data: { title: story.title, slug: story.slug, summary: story.summary } }),
  );
  // Files the zip lacks aren't uploaded; the draft keeps their paths, and Check lists each as missing.
  const queue = manifestAssets(draft).filter((asset) => entries.has(root + asset));
  const total = queue.length;
  const uploaded = new Map<string, string>();
  const failed: Array<string> = [];
  await Promise.all(
    Array.from({ length: UPLOADS_AT_ONCE }, async () => {
      for (let asset = queue.shift(); asset; asset = queue.shift()) {
        const slash = asset.lastIndexOf("/");
        try {
          const body = await entries.get(root + asset)!();
          const file = new File([body], asset.slice(slash + 1));
          uploaded.set(asset, await uploadDraftFile(target.storyId, asset.slice(0, Math.max(slash, 0)), file));
        } catch (cause) {
          failed.push(`${asset}: ${message(cause)}`);
        }
        progress(`Uploading files: ${uploaded.size + failed.length} of ${total}…`);
      }
    }),
  );
  progress("Saving the draft…");
  unwrapResult(SaveDraftResult)(
    await saveDraftFn({
      data: {
        storyId: target.storyId,
        revision: target.revision,
        draft: withAssetPaths(draft, (asset) => uploaded.get(asset) ?? asset),
        title: story.title,
        summary: story.summary,
      },
    }),
  );
  return { ...target, failed };
}

export function ImportStory() {
  const router = useRouter();
  const hydrated = useHydrated();
  const [progress, setProgress] = useState<string | null>(null);
  const [problem, setProblem] = useState<{
    readonly text: string;
    readonly lines: ReadonlyArray<string>;
    readonly storyId?: string;
  } | null>(null);
  const choose = async (input: HTMLInputElement) => {
    const zip = input.files?.[0];
    input.value = "";
    if (!zip) return;
    setProblem(null);
    try {
      const imported = await importStoryZip(zip, setProgress);
      if (imported.failed.length === 0) {
        await router.navigate({ to: "/author/$storyId", params: { storyId: imported.storyId } });
        return;
      }
      setProblem({
        text: `Version ${imported.version} is a draft now, but ${imported.failed.length === 1 ? "1 file" : `${imported.failed.length} files`} didn't upload; the draft lists them as missing until you upload them there:`,
        lines: imported.failed,
        storyId: imported.storyId,
      });
    } catch (cause) {
      setProblem({ text: message(cause), lines: cause instanceof ImportProblem ? cause.lines : [] });
    }
    setProgress(null);
  };
  return (
    <Card>
      <CardHeader>
        <CardTitle>Import a story</CardTitle>
        <CardDescription>
          A zip of a story's folder: story.json, manifest.json and the files it names, as the art converter builds it.
          It becomes a draft for you to preview, check and publish. A story of yours at the same address gets it as its
          next version, replacing any draft open there; otherwise it starts a new story.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3" data-testid="import-story">
        <FileInput
          label="Story folder as a zip"
          buttonText="Choose a zip"
          accept=".zip,application/zip"
          disabled={!hydrated || progress !== null}
          onChange={(event) => void choose(event.currentTarget)}
        />
        {progress && (
          <p role="status" className="text-sm text-muted-foreground">
            {progress}
          </p>
        )}
        {problem && (
          <div role="alert" className="text-sm">
            <p className="text-destructive">{problem.text}</p>
            {problem.lines.length > 0 && (
              <ul className="mt-1 max-h-64 list-disc overflow-auto pl-5 text-xs">
                {problem.lines.map((line) => (
                  <li key={line}>{line}</li>
                ))}
              </ul>
            )}
            {problem.storyId && (
              <Button
                size="sm"
                variant="outline"
                className="mt-2"
                onClick={() => void router.navigate({ to: "/author/$storyId", params: { storyId: problem.storyId! } })}
              >
                Open the draft
              </Button>
            )}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
