import {
  MAX_PAGE_CHANGES,
  NotAuthenticated,
  NotFound,
  resolvePageText,
  storyAssetKey,
  unwrapResult,
} from "@lifestory/core/contracts";
import { createFileRoute, Link, notFound, redirect } from "@tanstack/react-router";

import { BookPage, ScaledPage, StoryFonts } from "~/components/book/BookPage";
import { formatPrice, shippingNote, unavailable } from "~/components/book/offer";
import { StoryCast } from "~/components/make-book";
import { Button } from "~/components/ui/button";
import { cn } from "~/lib/utils";
import { getStoryPreviewFn, StoryPreviewResult } from "~/server/functions";

// A story's pages with the illustrator's own characters (D56), and the family's choice of who plays each role.
// Making the book keeps the cast; the family's people are drawn from their photos.
export const Route = createFileRoute("/stories/$slug")({
  loader: async ({ params }) => {
    try {
      return unwrapResult(StoryPreviewResult)(await getStoryPreviewFn({ data: { slug: params.slug } }));
    } catch (error) {
      if (error instanceof NotAuthenticated) throw redirect({ to: "/sign-in" });
      if (error instanceof NotFound) throw notFound();
      throw error;
    }
  },
  component: StoryPreview,
});

/** Page indexes by the book's spreads: the cover alone, then pairs, [[0], [1, 2], [3, 4], …], the last maybe alone. */
const spreads = (count: number) => {
  const rows = [[0]];
  for (let i = 1; i < count; i += 2) rows.push(i + 1 < count ? [i, i + 1] : [i]);
  return rows;
};

function StoryPreview() {
  const { story, archived, operatorOnly, version, manifest, cast, pages, people, canEdit, books, offer } =
    Route.useLoaderData();
  const { slug } = Route.useParams();
  const assetUrl = (asset: string) => `/api/files/${storyAssetKey(story.id, version, asset)}`;
  const { widthIn, heightIn } = manifest.trim;
  const slots = manifest.characterSlots;
  const shown = slots.map((slot) => cast[slot.slotId]!.name).join(" and ");

  return (
    <main className="mx-auto flex max-w-5xl flex-col gap-6 p-4 sm:p-8">
      <StoryFonts fonts={manifest.fonts} assetUrl={assetUrl} />
      <header className="flex flex-col gap-2">
        <Link to="/stories" className="text-sm text-muted-foreground hover:underline">
          ← All stories
        </Link>
        <h1 className="text-3xl font-semibold tracking-tight">{story.title}</h1>
        <p className="text-sm text-muted-foreground" data-testid="story-meta">
          by {story.authorName} · {widthIn} × {heightIn} in · {manifest.pages.length} pages
        </p>
        {archived && (
          <p
            className="rounded-md border border-amber-300 bg-amber-50 p-3 text-sm"
            data-testid="story-archived"
            role="status"
          >
            <span className="font-medium">Archived.</span> Families can't find this story or make new books of it; the
            books they made stay theirs. You see it because you wrote it.{" "}
            <Link to="/author/$storyId" params={{ storyId: story.id }} className="underline">
              Restore it in Studio
            </Link>
          </p>
        )}
        {operatorOnly && (
          <p
            className="rounded-md border border-violet-300 bg-violet-50 p-3 text-sm"
            data-testid="story-operator-only"
            role="status"
          >
            <span className="font-medium">Operator only.</span> Families can't find this story, open its page, or make
            books of it; operators can, to try the pipeline.{" "}
            <Link to="/author/$storyId" params={{ storyId: story.id }} className="underline">
              Change it in Studio
            </Link>
          </p>
        )}
      </header>

      <section aria-label="Pages" className="flex flex-col gap-4">
        {/* As in the printed book: page 1, the cover, is a right-hand page on its own, and every later left-hand
            (even) page faces the next one, 2–3 … 16–17. On a phone the pages stack, a spread at a time. */}
        <ol className="flex flex-col gap-8">
          {spreads(manifest.pages.length).map((spread) => (
            <li
              key={spread[0]}
              data-testid="spread"
              className={cn("flex flex-col gap-3 md:flex-row md:gap-0", spread[0] === 0 && "items-center md:gap-8")}
            >
              {spread.map((i) => (
                <div
                  key={manifest.pages[i]!.pageId}
                  className={cn(
                    "flex min-w-0 flex-col md:basis-1/2",
                    // Each page of a spread meets the other at the gutter.
                    i === 0 ? "md:items-center" : i % 2 === 1 ? "md:items-end" : "md:items-start",
                  )}
                >
                  <div className="flex max-w-full flex-col gap-2">
                    <div
                      className={cn(
                        "w-fit max-w-full overflow-hidden rounded-sm shadow-md ring-1 ring-black/10",
                        i > 0 && (i % 2 === 1 ? "md:rounded-r-none" : "md:rounded-l-none"),
                      )}
                    >
                      <ScaledPage trim={manifest.trim} scale={0.5}>
                        <BookPage
                          manifest={manifest}
                          page={manifest.pages[i]!}
                          text={resolvePageText(manifest.pages[i]!, cast)}
                          illustration={pages[i]!.layers.map((layer) => ({
                            url: `/api/files/${layer.key}`,
                            rect: layer.rect,
                          }))}
                          cast={cast}
                        />
                      </ScaledPage>
                    </div>
                    {/* The number at the page's outer edge, as a book prints it. */}
                    <p
                      className={cn(
                        "text-xs text-muted-foreground",
                        i === 0 ? "md:text-center" : i % 2 === 0 && "md:text-right",
                      )}
                    >
                      {i === 0 ? `Cover · Sample with ${shown}` : `Page ${i + 1}`}
                    </p>
                  </div>
                </div>
              ))}
              {spread[0] === 0 && !archived && (
                <div
                  data-testid="book-offer"
                  className="flex w-full min-w-0 flex-col gap-4 text-sm leading-relaxed wrap-anywhere md:basis-1/2"
                >
                  <p>{story.summary}</p>
                  <p>
                    <strong>Family roles:</strong> {slots.map((slot) => slot.label).join(" · ")}
                  </p>
                  {offer.formats.length ? (
                    <>
                      <div className="border-y py-3">
                        {offer.formats.map((option) => (
                          <p key={option.format} className="text-xl font-semibold">
                            {formatPrice(option)}
                          </p>
                        ))}
                        <p className="text-muted-foreground">{shippingNote(offer.fasterShippingCents)}</p>
                      </div>
                      <ol className="list-decimal space-y-2 pl-5 marker:font-semibold">
                        <li>
                          <strong>See your characters for free.</strong> Upload photos to see how your family will look
                          in the story.
                        </li>
                        <li>
                          <strong>Order your book.</strong> Complete checkout to have us illustrate the full book with
                          your family’s characters.
                        </li>
                        <li>
                          <strong>Review before printing.</strong> Request changes to drawings on up to{" "}
                          {MAX_PAGE_CHANGES} pages and approve your final proof. Our team reviews it before we print and
                          ship.
                        </li>
                      </ol>
                    </>
                  ) : (
                    <p className="font-medium">{unavailable}</p>
                  )}
                  {canEdit && (
                    <Button asChild className="self-start">
                      <a href="#cast">Choose who’s in the book</a>
                    </Button>
                  )}
                </div>
              )}
            </li>
          ))}
        </ol>
      </section>
      <StoryCast
        slug={slug}
        version={version}
        slots={slots}
        people={people}
        books={books}
        canEdit={canEdit}
        archived={archived}
        printable={offer.formats.length > 0}
      />
    </main>
  );
}
