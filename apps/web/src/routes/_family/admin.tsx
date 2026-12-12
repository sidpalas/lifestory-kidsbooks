// Admin: the operator's tools, apart from Studio (making stories) and Sharing (one's own family). Only the
// operator reaches it: listing authors fails with Forbidden for anyone else, so the page is not found for them, and
// every action below checks the operator role on the server again.
import {
  type Coupon,
  Forbidden,
  NotAuthenticated,
  NotFound,
  type OrderedBook,
  unwrapResult,
} from "@lifestory/core/contracts";
import { createFileRoute, Link, notFound, redirect, useHydrated, useRouter } from "@tanstack/react-router";
import { useState } from "react";

import { ShellPage } from "~/components/app-shell";
import { message } from "~/components/authoring/fields";
import { dollars } from "~/components/book/offer";
import { Button } from "~/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "~/components/ui/card";
import { Input } from "~/components/ui/input";
import { Label } from "~/components/ui/label";
import { cn } from "~/lib/utils";
import { AuthorsResult, ChangeAuthorsResult, grantAuthorFn, listAuthorsFn, revokeAuthorFn } from "~/server/authoring";
import { inviteFamilyFn, InviteFamilyResult } from "~/server/families";
import {
  listReviewQueueFn,
  ReviewQueueResult,
  CouponsResult,
  listCouponsFn,
  createCouponFn,
  disableCouponFn,
  FlowStepResult,
} from "~/server/photo-books";
import { listOrderedBooksFn, OrderedBooksResult } from "~/server/printing";

export const Route = createFileRoute("/_family/admin")({
  loader: async () => {
    try {
      const [authors, queue, books, coupons] = await Promise.all([
        listAuthorsFn(),
        listReviewQueueFn(),
        listOrderedBooksFn(),
        listCouponsFn(),
      ]);
      return {
        coupons: unwrapResult(CouponsResult)(coupons),
        authors: unwrapResult(AuthorsResult)(authors),
        queue: unwrapResult(ReviewQueueResult)(queue),
        books: unwrapResult(OrderedBooksResult)(books),
      };
    } catch (error) {
      if (error instanceof NotAuthenticated) throw redirect({ to: "/sign-in" });
      if (error instanceof Forbidden) throw notFound();
      throw error;
    }
  },
  component: function Admin() {
    const { authors, queue, books, coupons } = Route.useLoaderData();
    return (
      <ShellPage
        title="Admin"
        description="Operator only: ordered books and what needs you, who can use Lifestory and who can write stories."
      >
        <Books books={books} queue={queue} />
        <Coupons coupons={coupons} />
        <div className="grid gap-6 lg:grid-cols-2">
          <section className="flex flex-col gap-3" aria-labelledby="admin-families">
            <h2 id="admin-families" className="text-lg font-semibold">
              Families
            </h2>
            <InviteFamilyCard />
          </section>
          <section className="flex flex-col gap-3" aria-labelledby="admin-authors">
            <h2 id="admin-authors" className="text-lg font-semibold">
              Authors
            </h2>
            <Authors authors={authors} />
          </section>
        </div>
      </ShellPage>
    );
  },
});

function Coupons({ coupons }: { coupons: readonly Coupon[] }) {
  const router = useRouter();
  const hydrated = useHydrated();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [free, setFree] = useState(false);
  async function save(action: () => ReturnType<typeof createCouponFn>, form?: HTMLFormElement) {
    setPending(true);
    setError(null);
    try {
      unwrapResult(FlowStepResult)(await action());
      form?.reset();
      if (form) setFree(false);
      await router.invalidate();
    } catch (cause) {
      setError(message(cause));
    } finally {
      setPending(false);
    }
  }
  return (
    <Card data-testid="coupons">
      <CardHeader>
        <CardTitle>Book coupons</CardTitle>
        <CardDescription>
          Set the price for one printed book, including standard US shipping. Anyone with the code can use it up to the
          shared limit.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <form
          onSubmit={(event) => {
            event.preventDefault();
            const form = event.currentTarget;
            const fields = new FormData(form);
            const data = {
              code: String(fields.get("code")),
              priceCents: free ? 0 : Math.round(Number(fields.get("price")) * 100),
              maxUses: Number(fields.get("uses")),
            };
            void save(() => createCouponFn({ data }), form);
          }}
        >
          <fieldset
            disabled={!hydrated || pending}
            className="grid min-w-0 items-end gap-3 sm:grid-cols-2 lg:grid-cols-[2fr_1fr_1fr_auto]"
          >
            <label className="grid gap-2 text-sm font-medium">
              Coupon code
              <Input
                name="code"
                required
                minLength={6}
                maxLength={32}
                autoComplete="off"
                placeholder="6–32 characters"
                className="uppercase placeholder:normal-case"
              />
            </label>
            <label className="grid gap-2 text-sm font-medium">
              Book price ($)
              <Input
                type="number"
                name="price"
                min="0.50"
                step="0.01"
                required
                disabled={free}
                placeholder={free ? "0.00" : "18.75"}
                key={String(free)}
              />
            </label>
            <label className="grid gap-2 text-sm font-medium">
              Use limit
              <Input type="number" name="uses" min={1} max={10000} required defaultValue="1" />
            </label>
            <Button type="submit">Create coupon</Button>
            <label className="flex items-center gap-2 text-sm sm:col-span-2">
              <input type="checkbox" checked={free} onChange={(e) => setFree(e.target.checked)} />
              Free book and standard shipping
            </label>
          </fieldset>
        </form>
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        {coupons.length > 0 && (
          <>
            <ul className="max-h-72 divide-y overflow-auto border-y text-sm">
              {coupons.map((c) => (
                <li key={c.code} className="flex flex-wrap items-center justify-between gap-2 py-3">
                  <div className="min-w-0">
                    <strong className="wrap-anywhere">{c.code}</strong> ·{" "}
                    {c.priceCents ? dollars(c.priceCents) : "Free"}
                    <p className="text-muted-foreground">
                      {c.used} of {c.maxUses} used · {c.reserved} in checkout
                    </p>
                  </div>
                  {c.disabled ? (
                    "Disabled"
                  ) : c.used >= c.maxUses ? (
                    "Used up"
                  ) : (
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={pending}
                      aria-label={`Disable ${c.code}`}
                      onClick={() => void save(() => disableCouponFn({ data: { code: c.code } }))}
                    >
                      Disable
                    </Button>
                  )}
                </li>
              ))}
            </ul>
            <p className="text-xs text-muted-foreground">
              Disabling stops new checkouts. Open checkouts keep their price for up to an hour.
            </p>
          </>
        )}
      </CardContent>
    </Card>
  );
}

/** How many "Needs you" rows Admin shows before sending the operator to the full list. */
const NEEDS_YOU_SHOWN = 8;

/**
 * Ordered books at a glance: counts per stage that open the full list (`/admin/books`) filtered, and every book that
 * needs the operator, reviews included with what the review queue knows about them (photos shared, clipped pages).
 */
function Books({
  books,
  queue,
}: {
  books: ReadonlyArray<OrderedBook>;
  queue: ReadonlyArray<{
    id: string;
    title: string;
    familyName: string;
    photoReview: boolean;
    sentAt: string;
    flagged: boolean;
  }>;
}) {
  // Books the operator hid (test orders) count nowhere here; the tracker's "Hidden" filter lists them.
  const visible = books.filter((book) => book.hiddenAt === null);
  const needsYou = visible.filter((book) => book.attention !== null);
  // A book in review always has an order, so it's in `books`; one that somehow isn't still shows here.
  const unordered = queue.filter((review) => !books.some((book) => book.bookId === review.id));
  const count = (stage: OrderedBook["stage"]) => visible.filter((book) => book.stage === stage).length;
  const tiles = [
    { show: "attention", label: "Need you", count: needsYou.length, warn: needsYou.length > 0 },
    { show: "review", label: "In our review", count: count("review") },
    {
      show: "open",
      label: "Open orders",
      count: visible.filter((b) => b.stage !== "delivered" && b.stage !== "refused").length,
    },
    { show: "printing", label: "Printing", count: count("printing") },
    { show: "shipped", label: "Shipped", count: count("shipped") },
  ] as const;
  return (
    <section className="flex flex-col gap-3" aria-labelledby="admin-books">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 id="admin-books" className="text-lg font-semibold">
          Books
        </h2>
        <Link to="/admin/books" search={{ show: "all" }} className="text-sm underline">
          All {visible.length} ordered books
        </Link>
      </div>
      <nav
        aria-label="Books by stage"
        className="grid grid-cols-2 gap-2 sm:grid-cols-5"
        data-testid="admin-book-stages"
      >
        {tiles.map((tile) => (
          <Link
            key={tile.show}
            to="/admin/books"
            search={{ show: tile.show }}
            className={cn(
              "flex flex-col rounded-lg border px-3 py-2 hover:bg-accent",
              "warn" in tile && tile.warn && "border-amber-500 bg-amber-50/70 text-amber-900",
            )}
          >
            <span className="text-2xl font-semibold tabular-nums">{tile.count}</span>
            <span className="text-sm">{tile.label}</span>
          </Link>
        ))}
      </nav>
      {needsYou.length === 0 && unordered.length === 0 ? (
        <p className="text-sm text-muted-foreground" data-testid="needs-you-empty">
          Nothing needs you: no book is waiting for review, and every order is moving.
        </p>
      ) : (
        <ul className="flex flex-col divide-y rounded-lg border text-sm" data-testid="needs-you">
          {needsYou.slice(0, NEEDS_YOU_SHOWN).map((book) => {
            const review = queue.find((item) => item.id === book.bookId);
            return (
              <NeedsYouRow
                key={book.bookId}
                bookId={book.bookId}
                title={book.title}
                familyName={book.familyName}
                action={book.attention!}
                detail={review ? reviewDetail(review) : book.label}
                clipped={review?.flagged ?? false}
              />
            );
          })}
          {unordered.map((review) => (
            <NeedsYouRow
              key={review.id}
              bookId={review.id}
              title={review.title}
              familyName={review.familyName}
              action="Review the book"
              detail={reviewDetail(review)}
              clipped={review.flagged}
            />
          ))}
          {needsYou.length > NEEDS_YOU_SHOWN && (
            <li className="px-3 py-2">
              <Link to="/admin/books" search={{ show: "attention" }} className="underline">
                {needsYou.length - NEEDS_YOU_SHOWN} more need you
              </Link>
            </li>
          )}
        </ul>
      )}
    </section>
  );
}

const reviewDetail = (review: { sentAt: string; photoReview: boolean }) =>
  `Sent for review ${new Date(review.sentAt).toLocaleDateString()}${review.photoReview ? " · photos shared" : ""}`;

function NeedsYouRow(props: {
  bookId: string;
  title: string;
  familyName: string;
  action: string;
  detail: string;
  clipped: boolean;
}) {
  return (
    <li className="flex flex-col gap-0.5 px-3 py-2 sm:flex-row sm:items-baseline sm:gap-4" data-book-id={props.bookId}>
      <div className="flex min-w-0 flex-col sm:w-2/5">
        <Link to="/review/$bookId" params={{ bookId: props.bookId }} className="font-medium wrap-anywhere underline">
          {props.title}
        </Link>
        <span className="wrap-anywhere text-muted-foreground">{props.familyName}</span>
      </div>
      <div className="flex min-w-0 flex-1 flex-col">
        <span className="font-medium wrap-anywhere text-amber-800">{props.action}</span>
        <span className="text-xs text-muted-foreground">
          {props.detail}
          {props.clipped && <span className="text-amber-700"> · a page lost pixels to the clip</span>}
        </span>
      </div>
    </li>
  );
}

/** The operator invites a new family: the account and its family are created now. */
function InviteFamilyCard() {
  const hydrated = useHydrated();
  const [status, setStatus] = useState<{ ok: boolean; text: string } | null>(null);

  const submit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const formElement = event.currentTarget;
    const form = new FormData(formElement);
    try {
      const { email } = unwrapResult(InviteFamilyResult)(
        await inviteFamilyFn({ data: { name: String(form.get("name")), email: String(form.get("email")) } }),
      );
      setStatus({ ok: true, text: `Invitation sent to ${email}. They choose a password from the emailed link.` });
      formElement.reset();
    } catch (error) {
      setStatus({ ok: false, text: message(error) });
    }
  };

  return (
    <Card data-testid="invite-family">
      <CardHeader>
        <CardTitle>Invite a new family</CardTitle>
        <CardDescription>
          Creates the account and its family; the invitee sets a password from the email.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <form className="flex flex-wrap items-end gap-2" onSubmit={submit} aria-label="Invite a new family">
          <div className="flex min-w-40 flex-1 flex-col gap-2">
            <Label htmlFor="family-name">Name</Label>
            <Input id="family-name" name="name" required />
          </div>
          <div className="flex min-w-48 flex-1 flex-col gap-2">
            <Label htmlFor="family-email">Email</Label>
            <Input id="family-email" name="email" type="email" required />
          </div>
          <Button type="submit" disabled={!hydrated}>
            Invite family
          </Button>
        </form>
        {status && (
          <p className={status.ok ? "text-sm" : "text-sm text-destructive"} role="status">
            {status.text}
          </p>
        )}
      </CardContent>
    </Card>
  );
}

function Authors({ authors }: { authors: ReadonlyArray<{ userId: string; name: string; email: string }> }) {
  const hydrated = useHydrated();
  const router = useRouter();
  const [status, setStatus] = useState<string | null>(null);
  const load = () => router.invalidate();
  const grant = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const formElement = event.currentTarget;
    const email = String(new FormData(formElement).get("email") ?? "").trim();
    try {
      unwrapResult(ChangeAuthorsResult)(await grantAuthorFn({ data: { email } }));
      setStatus(`${email} can author stories now.`);
      formElement.reset();
      await load();
    } catch (cause) {
      setStatus(
        cause instanceof NotFound
          ? `No account uses ${email}; invite them first.`
          : cause instanceof Forbidden
            ? cause.message
            : message(cause),
      );
    }
  };
  return (
    <Card data-testid="authors">
      <CardHeader>
        <CardTitle>Who can write stories</CardTitle>
        <CardDescription>
          You can always author. Let other accounts write and publish stories of their own in Studio.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        <ul className="flex flex-col gap-1 text-sm">
          {authors.map((author) => (
            <li key={author.userId} className="flex flex-wrap items-center gap-x-2">
              {author.name} <span className="break-all text-muted-foreground">{author.email}</span>
              <Button
                size="sm"
                variant="ghost"
                className="min-h-7 py-1"
                onClick={() => void revokeAuthorFn({ data: { userId: author.userId } }).then(load)}
              >
                Remove
              </Button>
            </li>
          ))}
        </ul>
        <form
          aria-label="Let someone author"
          className="flex flex-wrap items-end gap-2"
          onSubmit={(event) => void grant(event)}
        >
          <label className="flex min-w-48 flex-1 flex-col gap-1 text-sm font-medium">
            Account email
            <Input name="email" type="email" required />
          </label>
          <Button type="submit" disabled={!hydrated}>
            Let them author
          </Button>
        </form>
        {status && (
          <p role="status" className="text-sm">
            {status}
          </p>
        )}
      </CardContent>
    </Card>
  );
}
