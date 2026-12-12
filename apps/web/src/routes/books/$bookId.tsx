// A family's book in the editor: who plays each role, every page composed for the book, and the selected page shown
// as it will print, where its text can be edited. Server rendering is
// off (brief, "Recommended design"): the editor is interactive only, and BookPage measures in physical units.
import {
  ageLabel,
  type BookRole,
  type BookView,
  type CastPerson,
  type CharacterSlot,
  NotAuthenticated,
  NotFound,
  resolveText,
  storyAssetKey,
  unwrapResult,
} from "@lifestory/core/contracts";
import { createFileRoute, Link, notFound, redirect, useRouter } from "@tanstack/react-router";
import { Schema } from "effect";
import { type CSSProperties, useCallback, useEffect, useRef, useState } from "react";

import { BookPage, pageSizeIn, ScaledPage, StoryFonts } from "~/components/book/BookPage";
import { EDITOR_ID, FINISH_ID, PageChange, PhotoBookSteps, proofStamp } from "~/components/book/photo-book";
import { ProofPage } from "~/components/book/ProofPage";
import type { ProofList } from "~/components/book/ProofPanel";
import { confirmDeleteBook } from "~/components/family-library";
import { draftOf, PersonChooser, personOf, takenBy } from "~/components/make-book";
import { Button } from "~/components/ui/button";
import { BookResult, EditBookResult, getBookFn, saveTextEditFn, setBookCastFn } from "~/server/books";
import { settleCheckoutFn } from "~/server/photo-books";

export const Route = createFileRoute("/books/$bookId")({
  ssr: false,
  validateSearch: Schema.toStandardSchemaV1(
    // `checkout`: Stripe Checkout sends the parent back with its session (D64).
    Schema.Struct({ page: Schema.optional(Schema.String), checkout: Schema.optional(Schema.String) }),
  ),
  loader: async ({ params }) => {
    try {
      return unwrapResult(BookResult)(await getBookFn({ data: { bookId: params.bookId } }));
    } catch (error) {
      if (error instanceof NotAuthenticated) throw redirect({ to: "/sign-in", search: { book: params.bookId } });
      if (error instanceof NotFound) throw notFound();
      throw error;
    }
  },
  pendingComponent: () => <p className="p-8 text-sm">Composing pages…</p>,
  component: () => <BookEditor key={Route.useParams().bookId} />,
});

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

function BookEditor() {
  const { view, canEdit, people } = Route.useLoaderData();
  const editable = canEdit && (view.flow.status === "changes" || view.flow.status === "draft");
  const stamp = proofStamp(view);
  const [proof, setProof] = useState<{ stamp: string; key: string | null }>();
  const onProofs = useCallback(
    (list: ProofList) => {
      setProof({ stamp, key: list.proofs.find((item) => item.current && item.status === "ready")?.objectKey ?? null });
    },
    [stamp],
  );
  const [drafts, setDrafts] = useState(new Map<string, string>());
  const setDraft = (key: string, value: string | null) =>
    setDrafts((old) => {
      const next = new Map(old);
      if (value === null) next.delete(key);
      else next.set(key, value);
      return next;
    });
  const [zoom, setZoom] = useState(false);
  const { page: selected, checkout } = Route.useSearch();
  const router = useRouter();
  const navigate = Route.useNavigate();
  // Back from Checkout (D64): settle the payment now instead of waiting for Stripe's webhook, then drop the session.
  useEffect(() => {
    if (!checkout) return;
    void settleCheckoutFn({ data: { sessionId: checkout } })
      .catch(() => undefined)
      .then(() => navigate({ search: (search) => ({ ...search, checkout: undefined }), replace: true }))
      .then(() => router.invalidate());
  }, [checkout, navigate, router]);
  const [error, setError] = useState<string | null>(null);
  /** Paragraphs of the shown page whose frame their text runs past, with this family's names and edits. */
  const [overflowing, setOverflowing] = useState<ReadonlyArray<number>>([]);
  const { manifest, story, version } = view;
  const assetUrl = (asset: string) => `/api/files/${storyAssetKey(story.id, version, asset)}`;
  const pageIndex = Math.max(
    0,
    manifest.pages.findIndex((page) => page.pageId === selected),
  );
  const page = manifest.pages[pageIndex]!;
  // Changing pages keeps the window where it is (the router would scroll to the top on every search change).
  const show = (index: number) =>
    void navigate({ search: { page: manifest.pages[index]!.pageId }, replace: true, resetScroll: false });
  // Scrolls the page strip, and only the strip, so the shown page's thumbnail is in view.
  const strip = useRef<HTMLOListElement>(null);
  useEffect(() => {
    const list = strip.current!;
    const box = list.getBoundingClientRect();
    const item = list.children[pageIndex]!.getBoundingClientRect();
    const by =
      item.left < box.left ? item.left - box.left - 8 : item.right > box.right ? item.right - box.right + 8 : 0;
    if (by) list.scrollBy({ left: by, behavior: "smooth" });
  }, [pageIndex]);

  const run = async (call: () => Promise<unknown>) => {
    setError(null);
    try {
      unwrapResult(EditBookResult)((await call()) as never);
      await router.invalidate();
      return true;
    } catch (cause) {
      setError(message(cause));
      return false;
    }
  };

  const illustration = (index: number) =>
    view.pages[index]!.layers.map((layer) => ({ url: `/api/files/${layer.key}`, rect: layer.rect }));

  return (
    <main className="mx-auto flex max-w-6xl flex-col gap-5 p-4 sm:p-8">
      <StoryFonts fonts={manifest.fonts} assetUrl={assetUrl} />
      <header className="flex flex-col gap-1">
        <Link to="/" className="text-sm text-muted-foreground hover:underline">
          ← Home
        </Link>
        <h1 className="text-2xl font-semibold" data-testid="book-title">
          {view.book.title}
        </h1>
        <p className="text-sm text-muted-foreground">
          Our edition of {story.title} by {story.authorName} · version {version}
          {!canEdit && " · you're a viewer, so you can read it but not change it"}
        </p>
        {editable && view.flow.status === "draft" && !view.flow.pendingCheckout && (
          <Button
            variant="ghost"
            size="sm"
            className="w-fit"
            onClick={async () => {
              setError(null);
              try {
                const cast = view.roles.map((role) => role.member.name).join(", ");
                if (await confirmDeleteBook({ id: view.book.id, title: view.book.title, cast }))
                  await router.navigate({ to: "/" });
              } catch (cause) {
                setError(message(cause));
              }
            }}
          >
            Delete this book
          </Button>
        )}
      </header>

      <section aria-label="Cast" className="grid items-start gap-3 md:grid-cols-2">
        {manifest.characterSlots.map((slot) => {
          const role = view.roles.find((candidate) => candidate.slotId === slot.slotId);
          // The sheets the order approved (D57); before it, the preview step shows the sheets still being changed.
          const likeness =
            view.flow.status === "draft"
              ? undefined
              : view.flow.likenesses.find((candidate) => candidate.slotId === slot.slotId);
          return role ? (
            <RoleCard
              key={slot.slotId}
              role={role}
              label={slot.label}
              slot={slot}
              sheetUrl={likeness?.sheetKey ? `/api/files/${likeness.sheetKey}` : null}
              expressionsUrl={likeness?.expressionsKey ? `/api/files/${likeness.expressionsKey}` : null}
              canEdit={editable}
              people={people}
              taken={takenBy(
                manifest.characterSlots,
                Object.fromEntries(view.roles.map((other) => [other.slotId, other.person])),
                slot.slotId,
              )}
              onSave={async (person) => {
                await run(() => setBookCastFn({ data: { bookId: view.book.id, slotId: slot.slotId, person } }));
              }}
            />
          ) : null;
        })}
      </section>
      {error && (
        <p className="text-sm text-destructive" role="alert">
          {error}
        </p>
      )}

      {checkout && view.flow.status === "draft" ? (
        <p role="status">Confirming your order…</p>
      ) : (
        <PhotoBookSteps view={view} canEdit={canEdit} onProofs={onProofs} unsaved={drafts.size > 0} />
      )}

      {/* Beside the text on desktop, the page's column is as wide as the page at the editor's scale, not as its widest
          line of words, and gives way (the page shrinks) before the text column narrows past 18rem. */}
      <section
        id={EDITOR_ID}
        aria-label="Editor"
        className="grid scroll-mt-4 gap-6 lg:grid-cols-[minmax(0,var(--page-width))_minmax(18rem,1fr)]"
        style={{ "--page-width": `${pageSizeIn(manifest.trim).widthIn * EDITOR_SCALE}in` } as CSSProperties}
      >
        <div className="group/reader flex min-w-0 flex-col gap-2">
          <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
            <span>
              Page {pageIndex + 1} of {manifest.pages.length}
              {view.flow.status === "draft" ? " · Sample illustrations" : ""}
              {view.flow.status === "changes" && canEdit && (
                <>
                  <span className="group-has-[canvas:not([hidden])]/reader:hidden"> · Preview</span>
                  <span className="hidden group-has-[canvas:not([hidden])]/reader:inline"> · Print PDF</span>
                </>
              )}
            </span>
            <span className="flex shrink-0 gap-1">
              <Button variant="outline" size="sm" aria-pressed={zoom} onClick={() => setZoom(!zoom)}>
                {zoom ? "Fit page" : "Zoom in"}
              </Button>
              <Button variant="outline" size="sm" disabled={pageIndex === 0} onClick={() => show(pageIndex - 1)}>
                ← Previous
              </Button>
              <Button
                variant="outline"
                size="sm"
                disabled={pageIndex === manifest.pages.length - 1}
                onClick={() => show(pageIndex + 1)}
              >
                Next →
              </Button>
            </span>
          </div>
          <div className="max-w-full overflow-auto rounded-sm shadow-md ring-1 ring-black/10">
            <div className={zoom ? "relative w-[200%]" : "relative w-fit"} data-testid="editor-page">
              <ScaledPage trim={manifest.trim} scale={zoom ? EDITOR_SCALE * 2 : EDITOR_SCALE}>
                <TextDraftPage
                  key={page.pageId}
                  current={editable ? drafts : new Map()}
                  view={view}
                  pageIndex={pageIndex}
                  illustration={illustration(pageIndex)}
                  onOverflow={setOverflowing}
                />
              </ScaledPage>
              {view.flow.status === "changes" && proof?.stamp === stamp && proof.key && !drafts.size && (
                <ProofPage key={proof.key} url={`/api/files/${proof.key}`} number={pageIndex + 1} />
              )}
            </div>
          </div>
          <PageChange key={`change-${page.pageId}`} view={view} pageId={page.pageId} canEdit={canEdit} />
          {/* The last page leads back to the proof, the next step, instead of leaving the parent to find it. */}
          {view.flow.status === "changes" && canEdit && pageIndex === manifest.pages.length - 1 && (
            <Button
              className="w-fit"
              onClick={() => document.getElementById(FINISH_ID)?.scrollIntoView({ behavior: "smooth", block: "start" })}
            >
              Done reading: check your proof ↑
            </Button>
          )}
          {/* Under the page, in its column: the text editor beside or below it can grow and shrink with each page's
              paragraphs without moving the strip. As wide as the page, not as all the thumbnails in one row. */}
          <section aria-label="All pages" className="w-0 min-w-full">
            <ol ref={strip} className="flex gap-2 overflow-x-auto p-1 pb-2">
              {manifest.pages.map((candidate, i) => (
                <li key={candidate.pageId} className="shrink-0">
                  <button
                    type="button"
                    aria-label={`Page ${i + 1}`}
                    aria-current={i === pageIndex ? "page" : undefined}
                    onClick={() => show(i)}
                    className="group flex flex-col items-center gap-1"
                  >
                    <span
                      className={`block w-fit rounded-sm ring-1 ring-black/10 ${i === pageIndex ? "ring-2 ring-foreground" : "group-hover:ring-black/40"}`}
                    >
                      <ScaledPage trim={manifest.trim} scale={0.14}>
                        <BookPage
                          manifest={manifest}
                          page={candidate}
                          text={view.pages[i]!.text.map((block) => ({ style: block.style, text: block.text }))}
                          illustration={illustration(i)}
                          cast={view.cast}
                        />
                      </ScaledPage>
                    </span>
                    <span
                      className={`text-xs tabular-nums ${i === pageIndex ? "font-semibold text-foreground" : "text-muted-foreground group-hover:text-foreground"}`}
                    >
                      {i + 1}
                      {view.pages[i]!.text.some((_, block) => drafts.has(`${candidate.pageId}/${block}`)) &&
                        " · Unsaved"}
                    </span>
                  </button>
                </li>
              ))}
            </ol>
          </section>
        </div>
        <TextEditor
          key={`${page.pageId}`}
          view={view}
          pageIndex={pageIndex}
          canEdit={editable}
          drafts={drafts}
          setDraft={setDraft}
          overflowing={overflowing}
          onSave={(blockIndex, content) =>
            run(() => saveTextEditFn({ data: { bookId: view.book.id, pageId: page.pageId, blockIndex, content } }))
          }
        />
      </section>
    </main>
  );
}

/** The page in the editor, at its widest, as a share of its printed size. */
const EDITOR_SCALE = 0.72;

function TextDraftPage({
  current,
  view,
  pageIndex,
  illustration,
  onOverflow,
}: {
  current: ReadonlyMap<string, string>;
  view: BookView;
  pageIndex: number;
  illustration: ReadonlyArray<{ url: string; rect: readonly [number, number, number, number] }>;
  /** Told which paragraphs (in pageText order) sit in a frame their text runs past. */
  onOverflow: (blocks: ReadonlyArray<number>) => void;
}) {
  const page = view.manifest.pages[pageIndex]!;
  const text = view.pages[pageIndex]!.text.map((block, i) => {
    const draft = current.get(`${page.pageId}/${i}`);
    return { style: block.style, text: draft === undefined ? block.text : resolveText(draft, view.cast) };
  });
  return (
    <BookPage
      manifest={view.manifest}
      page={page}
      text={text}
      illustration={illustration}
      cast={view.cast}
      // BookPage names frames; the text editor lists paragraphs, so a frame's overflow marks each of its paragraphs.
      onOverflow={(frames) =>
        onOverflow(
          page.frames.flatMap((frame, f) => {
            const first = page.frames.slice(0, f).reduce((n, earlier) => n + earlier.paragraphs.length, 0);
            return frames.includes(f) ? frame.paragraphs.map((_p, i) => first + i) : [];
          }),
        )
      }
    />
  );
}

function TextEditor({
  drafts,
  setDraft,
  view,
  pageIndex,
  canEdit,
  overflowing,
  onSave,
}: {
  view: BookView;
  pageIndex: number;
  canEdit: boolean;
  overflowing: ReadonlyArray<number>;
  drafts: ReadonlyMap<string, string>;
  setDraft: (key: string, value: string | null) => void;
  onSave: (blockIndex: number, content: string | null) => Promise<boolean>;
}) {
  const page = view.manifest.pages[pageIndex]!;
  const blocks = view.pages[pageIndex]!.text;
  const tokens = view.manifest.characterSlots.map((slot) => `{{${slot.slotId}.name}}`).join(", ");
  const [editing, setEditing] = useState(() => blocks.some((_, index) => drafts.has(`${page.pageId}/${index}`)));
  if (!blocks.length) return null;
  if (!canEdit || !editing)
    return (
      <div className="flex min-w-0 flex-col gap-3" aria-label="Page text">
        <p className="text-sm font-medium">Text on this page</p>
        {blocks.map((block, index) => (
          <p key={index} className="wrap-anywhere whitespace-pre-line">
            {block.text}
          </p>
        ))}
        {overflowing.length > 0 && (
          <p role="alert" className="text-sm text-destructive">
            The words don’t fit on this page.
          </p>
        )}
        {canEdit && (
          <Button variant="outline" size="sm" className="w-fit" onClick={() => setEditing(true)}>
            Edit words
          </Button>
        )}
      </div>
    );

  return (
    <div className="flex flex-col gap-4" aria-label="Page text">
      <p className="text-sm font-medium">Text on this page</p>
      {blocks.map((block, i) => {
        const key = `${page.pageId}/${i}`;
        const saved = block.edited ?? block.original;
        const value = drafts.get(key) ?? saved;
        const dirty = drafts.has(key);
        return (
          <div key={key} className="flex flex-col gap-2">
            <label className="flex flex-col gap-1 text-xs">
              <span className="text-muted-foreground">
                {block.style === "title" ? "Title" : `Paragraph ${i + 1}`}
                {block.edited !== null && " · edited"}
              </span>
              <textarea
                aria-label={`Text block ${i + 1}`}
                className="field-sizing-content min-h-24 rounded-md border bg-transparent p-2 text-sm"
                value={value}
                onChange={(event) => {
                  setDraft(key, event.target.value === saved ? null : event.target.value);
                }}
              />
            </label>
            {overflowing.includes(i) && (
              <p role="alert" className="text-xs text-destructive">
                This text runs past the space the story gives it on the page. Shorten it, or use the story's text.
              </p>
            )}
            <div className="flex flex-wrap gap-2">
              <Button
                size="sm"
                aria-label={`Save text block ${i + 1}`}
                disabled={!dirty}
                onClick={async () => {
                  if (await onSave(i, value)) setDraft(key, null);
                }}
              >
                Save text
              </Button>
              {dirty && (
                <Button size="sm" variant="outline" onClick={() => setDraft(key, null)}>
                  Discard edit
                </Button>
              )}
              {block.edited !== null && (
                <Button
                  size="sm"
                  variant="outline"
                  aria-label={`Use the story's text for block ${i + 1}`}
                  onClick={async () => {
                    if (await onSave(i, null)) setDraft(key, null);
                  }}
                >
                  Use the story's text
                </Button>
              )}
            </div>
          </div>
        );
      })}
      <details className="text-xs text-muted-foreground">
        <summary className="cursor-pointer">How to keep names and pronouns in sync</summary>
        Names, titles, and pronouns fill in from the cast: {tokens},{" "}
        {`{{${view.manifest.characterSlots.at(-1)!.slotId}.title}}`} (what the kids call them), {`{{hero.they}}`},{" "}
        {`{{hero.their}}`}…; a verb after a pronoun: {`{{hero:knows|know}}`} (she knows, they know).
      </details>
      {!blocks.some((_, index) => drafts.has(`${page.pageId}/${index}`)) && (
        <Button variant="outline" size="sm" className="w-fit" onClick={() => setEditing(false)}>
          Back to reading
        </Button>
      )}
    </div>
  );
}

/**
 * Who plays a role, with their approved character sheet once the book is ordered (a thumbnail that opens it across
 * the card), and for an owner or editor, a form to change their name, title, pronouns or age.
 */
function RoleCard({
  role,
  label,
  slot,
  sheetUrl,
  expressionsUrl,
  canEdit,
  people,
  taken,
  onSave,
}: {
  role: BookRole;
  label: string;
  slot: CharacterSlot;
  sheetUrl: string | null;
  /** The person's six expressions, drawn with the sheet; null on sheets drawn before them. */
  expressionsUrl: string | null;
  canEdit: boolean;
  /** The family's people (D61), to pick instead of typing. */
  people: ReadonlyArray<CastPerson>;
  /** People who play the book's other roles, offered but not pickable here. */
  taken: ReadonlyMap<string, string>;
  onSave: (person: CastPerson) => Promise<void>;
}) {
  const [editing, setEditing] = useState(false);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [edited, setPerson] = useState(() => draftOf(role.person));
  const { person } = role;
  const sheetAlt = `${person.name}'s character sheet`;
  return (
    <div className="flex flex-col gap-2 rounded-md border p-3 text-sm" data-testid={`role-${role.slotId}`}>
      <div className="flex items-center gap-3">
        {sheetUrl && (
          <button
            type="button"
            aria-expanded={sheetOpen}
            aria-label={sheetAlt}
            onClick={() => setSheetOpen(!sheetOpen)}
            className="shrink-0 overflow-hidden rounded ring-1 ring-black/10 hover:ring-black/40"
          >
            <img src={sheetUrl} alt="" className="aspect-[3/2] w-20 object-cover sm:w-24" />
          </button>
        )}
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <span className="font-medium">{label}:</span>
          <span>
            {person.name}
            <span className="text-muted-foreground">
              {" · "}
              {[person.title, person.pronouns, ageLabel(person.age).toLowerCase()].filter(Boolean).join(" · ")}
            </span>
          </span>
          {canEdit && !editing && (
            <button
              type="button"
              className="text-xs text-muted-foreground underline"
              onClick={() => {
                setPerson(draftOf(person));
                setEditing(true);
              }}
            >
              Change
            </button>
          )}
        </div>
      </div>
      {sheetUrl && sheetOpen && (
        <div className="flex flex-col gap-3">
          <figure className="flex flex-col gap-1">
            <img src={sheetUrl} alt={sheetAlt} className="w-full rounded ring-1 ring-black/10" />
            <figcaption className="flex flex-wrap justify-between gap-2 text-xs text-muted-foreground">
              <span>Every page of this book is drawn from this sheet.</span>
              <a href={sheetUrl} target="_blank" rel="noreferrer" className="underline">
                Open full size
              </a>
            </figcaption>
          </figure>
          {expressionsUrl && (
            <figure className="flex flex-col gap-1">
              <img
                src={expressionsUrl}
                alt={`${person.name} in six expressions`}
                className="w-full rounded ring-1 ring-black/10"
              />
              <figcaption className="flex flex-wrap justify-between gap-2 text-xs text-muted-foreground">
                <span>The same face in six expressions, drawn with the sheet.</span>
                <a href={expressionsUrl} target="_blank" rel="noreferrer" className="underline">
                  Open full size
                </a>
              </figcaption>
            </figure>
          )}
        </div>
      )}
      {editing && (
        <form
          className="flex flex-col gap-2"
          onSubmit={async (event) => {
            event.preventDefault();
            await onSave(personOf(edited));
            setEditing(false);
          }}
        >
          <PersonChooser slot={slot} value={edited} onChange={setPerson} people={people} taken={taken} />
          <div className="flex gap-2">
            <Button type="submit" size="sm" disabled={edited.name.trim() === ""}>
              Save
            </Button>
            <Button type="button" size="sm" variant="outline" onClick={() => setEditing(false)}>
              Cancel
            </Button>
          </div>
        </form>
      )}
    </div>
  );
}
