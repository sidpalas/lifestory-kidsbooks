// Ordered books: the operator's overview of every book from "Continue to checkout" to delivery (`listOrderedBooks` in
// @lifestory/core): its stage, who acts next, what needs the operator, payment and printing, each linking to its
// review page. A sortable table on wide screens, cards on phones. Like Admin, only the operator reaches it: anyone
// else gets Forbidden from the server, so not found.
import { type BookStage, Forbidden, NotAuthenticated, type OrderedBook, unwrapResult } from "@lifestory/core/contracts";
import { createFileRoute, Link, notFound, redirect, useHydrated, useRouter } from "@tanstack/react-router";
import { Schema } from "effect";
import { useState } from "react";

import { ShellPage } from "~/components/app-shell";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { NativeSelect } from "~/components/ui/native-select";
import { cn } from "~/lib/utils";
import { listOrderedBooksFn, OrderedBooksResult, SetBookHiddenResult, setBookHiddenFn } from "~/server/printing";

const stages: ReadonlyArray<{ id: BookStage; label: string }> = [
  { id: "checkout", label: "Checkout" },
  { id: "making", label: "Making" },
  { id: "changes", label: "Family changes" },
  { id: "review", label: "Our review" },
  { id: "refused", label: "Refused" },
  { id: "printing", label: "Printing" },
  { id: "shipped", label: "Shipped" },
  { id: "delivered", label: "Delivered" },
];

const Show = Schema.Literals(["attention", "open", "all", "hidden", ...stages.map((stage) => stage.id)]);
type Show = typeof Show.Type;

/** What the table sorts by; without one, books needing the operator come first, then the latest changed. */
const columns = [
  { id: "book", label: "Book", value: (book: OrderedBook) => book.title.toLowerCase() },
  { id: "family", label: "Family", value: (book: OrderedBook) => book.familyName.toLowerCase() },
  {
    id: "stage",
    label: "Stage",
    value: (book: OrderedBook) => `${stages.findIndex((stage) => stage.id === book.stage)} ${book.label}`,
  },
  { id: "ordered", label: "Ordered", value: (book: OrderedBook) => book.order.createdAt },
  { id: "payment", label: "Payment", value: (book: OrderedBook) => book.order.status },
  { id: "print", label: "Print job", value: (book: OrderedBook) => book.print?.status ?? null },
  {
    id: "cost",
    label: "Our cost",
    value: (book: OrderedBook) => (book.print?.cost ? Number(book.print.cost.total) : null),
  },
  { id: "updated", label: "Changed", value: (book: OrderedBook) => book.updatedAt },
] as const;

const Sort = Schema.Literals(columns.map((column) => column.id));
type Sort = typeof Sort.Type;
type Dir = "asc" | "desc";

const waitingOnText: Record<NonNullable<OrderedBook["waitingOn"]>, string> = {
  family: "the family",
  operator: "you",
  lifestory: "Lifestory",
  printer: "the printer",
  carrier: "the carrier",
};

const orderStatusText: Record<string, string> = {
  awaiting_payment: "Not paid: checkout open",
  paid: "Paid",
  placed: "Placed, settled by hand",
};

/** Every book that isn't finished: delivered and refused books are done. */
const open = (book: OrderedBook) => book.stage !== "delivered" && book.stage !== "refused";

/** Hidden books (`setBookHidden`) show only under "Hidden"; every other filter, "All" included, leaves them out. */
const matches = (book: OrderedBook, show: Show) =>
  show === "hidden"
    ? book.hiddenAt !== null
    : book.hiddenAt === null &&
      (show === "all" ||
        (show === "attention" ? book.attention !== null : show === "open" ? open(book) : book.stage === show));

/** Sorts by one column, empty values last whichever way; the server's order breaks ties. */
const sorted = (books: ReadonlyArray<OrderedBook>, sort: Sort | undefined, dir: Dir) => {
  const column = columns.find((c) => c.id === sort);
  if (!column) return books;
  return books.toSorted((a, b) => {
    const [x, y] = [column.value(a), column.value(b)];
    if (x === y) return 0;
    if (x === null) return 1;
    if (y === null) return -1;
    return (x < y ? -1 : 1) * (dir === "asc" ? 1 : -1);
  });
};

export const Route = createFileRoute("/_family/admin_/books")({
  validateSearch: Schema.toStandardSchemaV1(
    Schema.Struct({
      show: Schema.optional(Show),
      q: Schema.optional(Schema.String),
      sort: Schema.optional(Sort),
      dir: Schema.optional(Schema.Literals(["asc", "desc"])),
    }),
  ),
  loader: async () => {
    try {
      return unwrapResult(OrderedBooksResult)(await listOrderedBooksFn());
    } catch (error) {
      if (error instanceof NotAuthenticated) throw redirect({ to: "/sign-in" });
      if (error instanceof Forbidden) throw notFound();
      throw error;
    }
  },
  component: function OrderedBooks() {
    const books = Route.useLoaderData();
    const { show = "open", q = "", sort, dir = "asc" } = Route.useSearch();
    const navigate = Route.useNavigate();
    const query = q.trim().toLowerCase();
    const shown = sorted(
      books.filter(
        (book) =>
          matches(book, show) &&
          (!query ||
            `${book.title} ${book.familyName} ${book.print?.providerJobId ?? ""}`.toLowerCase().includes(query)),
      ),
      sort,
      dir,
    );
    const filters: ReadonlyArray<{ id: Show; label: string }> = [
      { id: "attention", label: "Needs you" },
      { id: "open", label: "Open" },
      ...stages,
      { id: "all", label: "All" },
      { id: "hidden", label: "Hidden" },
    ];
    return (
      <ShellPage
        wide
        title="Ordered books"
        description="Operator only: every ordered book from payment to delivery, with what each is waiting for."
        actions={
          <Link to="/admin" className="text-sm underline">
            Back to Admin
          </Link>
        }
      >
        <div className="flex flex-col gap-3">
          <nav aria-label="Show" className="flex flex-wrap gap-1.5" data-testid="ordered-filters">
            {filters.map((filter) => {
              const count = books.filter((book) => matches(book, filter.id)).length;
              const current = filter.id === show;
              return (
                <Link
                  key={filter.id}
                  to="/admin/books"
                  search={(prev) => ({ ...prev, show: filter.id })}
                  replace
                  aria-current={current ? "page" : undefined}
                  className={cn(
                    "rounded-full border px-3 py-1 text-sm whitespace-nowrap hover:bg-accent",
                    current && "border-primary bg-primary text-primary-foreground hover:bg-primary/90",
                    !current && count === 0 && "text-muted-foreground",
                    !current && filter.id === "attention" && count > 0 && "border-amber-600 text-amber-800",
                  )}
                >
                  {filter.label} <span className="tabular-nums">{count}</span>
                </Link>
              );
            })}
          </nav>
          <div className="flex flex-wrap items-center gap-2">
            <Input
              type="search"
              aria-label="Find a book"
              placeholder="Find by title, family or print job"
              className="max-w-sm"
              defaultValue={q}
              onChange={(event) =>
                void navigate({ search: (prev) => ({ ...prev, q: event.target.value || undefined }), replace: true })
              }
            />
            <NativeSelect
              aria-label="Sort by"
              className="lg:hidden"
              value={sort ? `${sort}:${dir}` : ""}
              onChange={(event) => {
                const [nextSort, nextDir] = event.target.value.split(":") as [Sort | "", Dir];
                void navigate({
                  search: (prev) => ({ ...prev, sort: nextSort || undefined, dir: nextSort ? nextDir : undefined }),
                  replace: true,
                });
              }}
            >
              <option value="">Needs you first</option>
              <option value="updated:desc">Latest changed</option>
              <option value="ordered:asc">Oldest order</option>
              <option value="ordered:desc">Newest order</option>
              <option value="stage:asc">Stage</option>
              <option value="book:asc">Title</option>
              <option value="family:asc">Family</option>
            </NativeSelect>
          </div>
        </div>
        {shown.length === 0 ? (
          <p className="text-sm text-muted-foreground" data-testid="ordered-empty">
            {books.length === 0 ? "No book has been ordered yet." : "No ordered book matches."}
          </p>
        ) : (
          <>
            <BooksTable books={shown} sort={sort} dir={dir} />
            <ul className="flex flex-col gap-3 lg:hidden" data-testid="ordered-cards">
              {shown.map((book) => (
                <BookCard key={book.bookId} book={book} />
              ))}
            </ul>
          </>
        )}
      </ShellPage>
    );
  },
});

const day = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString() : null);

const money = (cents: number, currency: string) =>
  new Intl.NumberFormat("en-US", { style: "currency", currency: currency.toUpperCase() }).format(cents / 100);

/** The table on wide screens: a column header sorts by it, and again the other way. */
function BooksTable({ books, sort, dir }: { books: ReadonlyArray<OrderedBook>; sort: Sort | undefined; dir: Dir }) {
  return (
    <table className="hidden w-full text-left text-sm lg:table" data-testid="ordered-books">
      <thead className="border-b text-xs text-muted-foreground">
        <tr>
          {columns.map((column) => {
            const current = column.id === sort;
            return (
              <th
                key={column.id}
                scope="col"
                className="py-2 pr-4 font-medium whitespace-nowrap"
                aria-sort={current ? (dir === "asc" ? "ascending" : "descending") : undefined}
              >
                <Link
                  to="/admin/books"
                  search={(prev) => ({ ...prev, sort: column.id, dir: current && dir === "asc" ? "desc" : "asc" })}
                  replace
                  className={cn("hover:text-foreground", current && "text-foreground")}
                >
                  {column.label}
                  <span aria-hidden className="ml-1 inline-block w-2">
                    {current ? (dir === "asc" ? "▲" : "▼") : ""}
                  </span>
                </Link>
              </th>
            );
          })}
          <th scope="col" className="py-2 font-medium">
            <span className="sr-only">Hide or show</span>
          </th>
        </tr>
      </thead>
      <tbody>
        {books.map((book) => (
          <tr
            key={book.bookId}
            className={cn("border-b align-top", book.attention && "bg-amber-50/70")}
            data-testid="ordered-book"
            data-book-id={book.bookId}
            data-stage={book.stage}
            data-attention={book.attention !== null}
          >
            <td className="py-2.5 pr-4">
              <Link
                to="/review/$bookId"
                params={{ bookId: book.bookId }}
                className="font-medium wrap-anywhere underline"
              >
                {book.title}
              </Link>
            </td>
            <td className="py-2.5 pr-4 wrap-anywhere text-muted-foreground">{book.familyName}</td>
            <td className="max-w-72 py-2.5 pr-4">
              <Stage book={book} />
            </td>
            <td className="py-2.5 pr-4 whitespace-nowrap text-muted-foreground">{day(book.order.createdAt)}</td>
            <td className="py-2.5 pr-4">
              <Payment order={book.order} />
            </td>
            <td className="py-2.5 pr-4">
              <Print print={book.print} />
            </td>
            <td className="py-2.5 pr-4 whitespace-nowrap tabular-nums">
              {book.print?.cost ? `${book.print.cost.total} ${book.print.cost.currency}` : "—"}
            </td>
            <td className="py-2.5 pr-4 whitespace-nowrap text-muted-foreground">{day(book.updatedAt)}</td>
            <td className="py-1.5 text-right">
              <HideButton book={book} />
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function BookCard({ book }: { book: OrderedBook }) {
  return (
    <li
      className={cn(
        "flex flex-col gap-3 rounded-lg border p-3 text-sm",
        book.attention && "border-amber-500 bg-amber-50/60",
      )}
      data-testid="ordered-card"
      data-book-id={book.bookId}
    >
      <div className="flex min-w-0 flex-col gap-0.5">
        <Link to="/review/$bookId" params={{ bookId: book.bookId }} className="font-medium wrap-anywhere underline">
          {book.title}
        </Link>
        <span className="wrap-anywhere text-muted-foreground">{book.familyName}</span>
        <span className="text-xs text-muted-foreground">
          Ordered {day(book.order.createdAt)} · changed {day(book.updatedAt)}
        </span>
      </div>
      <Stage book={book} />
      <Labelled label="Payment">
        <Payment order={book.order} />
      </Labelled>
      <Labelled label="Printing">
        <Print print={book.print} />
      </Labelled>
      <HideButton book={book} />
    </li>
  );
}

function Stage({ book }: { book: OrderedBook }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5" data-testid="ordered-stage">
      <span className="font-medium">{book.label}</span>
      {book.waitingOn && <span className="text-muted-foreground">Waiting on {waitingOnText[book.waitingOn]}</span>}
      {book.attention && (
        <span className="font-medium wrap-anywhere text-amber-800" data-testid="ordered-attention">
          ⚠ {book.attention}
        </span>
      )}
      <span className="text-xs text-muted-foreground">
        {book.proofApprovedAt ? `Proof approved ${day(book.proofApprovedAt)}` : "No approved proof"}
        {book.reviewedAt && ` · reviewed ${day(book.reviewedAt)}`}
      </span>
    </div>
  );
}

function Payment({ order }: { order: OrderedBook["order"] }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <span className={cn(order.status !== "paid" && "text-amber-800")}>
        {orderStatusText[order.status] ?? order.status}
      </span>
      <span className="text-xs text-muted-foreground">
        {money(order.priceCents, order.currency)} · {order.format}
        {order.shippingSpeed && ` · ${order.shippingSpeed} shipping`}
        {order.paidAt && ` · paid ${day(order.paidAt)}`}
      </span>
    </div>
  );
}

function Print({ print }: { print: OrderedBook["print"] }) {
  if (!print) return <span className="text-muted-foreground">No print order yet</span>;
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <span className="whitespace-nowrap">
        {print.provider}
        {print.providerJobId ? ` job ${print.providerJobId}` : ", no job yet"}
      </span>
      <span className="text-xs wrap-anywhere text-muted-foreground">
        {print.status.replace("_", " ")}
        {print.providerStatus && ` · ${print.providerStatus}`}
        {print.shippedAt && ` · shipped ${day(print.shippedAt)}`}
      </span>
      {print.trackingUrls.map((url) => (
        <a key={url} href={url} target="_blank" rel="noreferrer" className="w-fit text-xs underline">
          Track the parcel
        </a>
      ))}
    </div>
  );
}

/** A label above a value, on cards. */
function Labelled({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <span className="text-xs font-medium text-muted-foreground">{label}</span>
      {children}
    </div>
  );
}

/**
 * Hides a book from Admin's lists, such as a test order, or shows a hidden one again. Hiding a paid book that's
 * printing or shipped asks first: it's probably a real order, and hiding it changes nothing but what Admin shows.
 */
function HideButton({ book }: { book: OrderedBook }) {
  const hydrated = useHydrated();
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const hidden = book.hiddenAt !== null;
  const real = book.order.status === "paid" && (book.stage === "printing" || book.stage === "shipped");
  const toggle = async () => {
    if (
      !hidden &&
      real &&
      !window.confirm(
        `${book.title} is paid and not delivered yet. Hide it from Admin anyway? It still prints and ships as before.`,
      )
    )
      return;
    setPending(true);
    setError(null);
    try {
      unwrapResult(SetBookHiddenResult)(await setBookHiddenFn({ data: { bookId: book.bookId, hidden: !hidden } }));
      await router.invalidate();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setPending(false);
    }
  };
  return (
    <div className="flex flex-col items-start gap-1 lg:items-end">
      <Button
        size="sm"
        variant="outline"
        className="min-h-7 py-1"
        disabled={!hydrated || pending}
        onClick={() => void toggle()}
        aria-label={`${hidden ? "Show" : "Hide"} ${book.title} ${hidden ? "in Admin again" : "from Admin"}`}
      >
        {hidden ? "Show again" : "Hide"}
      </Button>
      {hidden && <span className="text-xs text-muted-foreground">Hidden {day(book.hiddenAt)}</span>}
      {error && (
        <span role="alert" className="text-xs text-destructive">
          {error}
        </span>
      )}
    </div>
  );
}
