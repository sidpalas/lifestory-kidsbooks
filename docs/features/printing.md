# Printing

## What it is

Once the operator approves a book (D57), payment marks its order paid, and a proof is approved, `print.submit` cuts two print files from the
approved proof (an interior and a back-and-front cover spread) and sends them to the print provider (D63). The
provider's status webhook moves the print order forward (submitted, in production, shipped, delivered). The family's
owners get one email when the printer starts (in production) and one with tracking when it ships; nothing else is
emailed (the operator writes about a problem, the carrier about delivery). `PRINT_PROVIDER` is `off` (the default: orders are held), `fake`
(development and CI), or `lulu` (sandbox unless `LULU_ENV=production`).

## Routes and roles

- `/review/<bookId>` (operator): after approval, the "Printing" part of the decision panel shows the payment status,
  the print order's status, product, job, cost and tracking, and "Send to the printer again" for an order that never
  reached the printer.
- `/admin/books` (operator; Admin's stage counts open it filtered): every ordered book in one list, with its stage (checkout, making,
  family changes, our review, refused, printing, shipped, delivered), who it waits on, payment, proof approval, and
  the print job, status, cost and tracking. Books needing the operator come first and are flagged: in review,
  approved but unpaid or without an approved proof, held, rejected, cancelled or failed at the printer, a send that
  gave up, no print order an hour after approval, or paid for, refused and not refunded (Stripe failed, so refund it by hand). Filter by stage or "Needs you" and search
  by title, family or print job; each title opens `/review/<bookId>`. "Hide" takes a book (a test order) out of Admin's lists and
  counts into "Hidden", where "Show again" brings it back; it asks first for a paid book at the printer or shipped, and
  changes nothing the family, payment or printing see (`book.admin_hidden_at`). The stage is read from the book, order, proof
  and print order (`bookStage` in `packages/core/src/book-orders.ts`); nothing new is stored.
- `POST /api/print/webhook`: Lulu's `PRINT_JOB_STATUS_CHANGED`, signed with the API secret; 401 otherwise.
- `GET /__dev/print/<bookId>?status=shipped&tracking=<url>` (dev only): reports a status for the book's fake job.
- `/books/<bookId>` (family): under "Approved for print", one status line: "Getting ready to print" (preparing,
  held, submitted), "Printing", "Shipped" with a tracking link, "Delivered", or for rejected, canceled and failed
  "We hit a problem printing your book and we're on it. We'll email you." It shows Standard or Faster shipping
  (`book_order.shipping_speed`) and never the printer, job, product, cost, the printer's messages, or why an order
  is held (`familyPrintStage` in `printing.ts`, `BookFlow.print`).

## Seed data

- None of its own. A book in review with an approved proof (`e2e -- milestone1` leaves one) plus a `book_order` with
  `status = 'paid'` and a Stripe-shaped `shipping_address` (name, phone, US address with a state).

## Verify

- Unit tests: `packages/core/test/printing.test.ts` (product and page padding, both files, status order, webhook
  signatures, Lulu create, retry and refusal against a stand-in API).
- `bookStage` cases in the same file; `e2e -- photo-book` (the overview flags the approved, hand-settled book and
  opens its review) and `e2e -- families` (a parent gets not found).
- E2E: `photo-book.spec.ts`, "a parent follows the printed book in four plain stages" walks a fake job through
  every stage on the parent's page and checks the two emails go once each.
- By hand, with `PRINT_PROVIDER=fake`: approve such a book at `/review/<bookId>`, check `print_order` turns
  `submitted` with files under `families/<id>/print/`, then walk it with `/__dev/print`.

## Gotchas

- The allowed status moves are `PRINT_TRANSITIONS` (`packages/core/src/printing.ts`); a report it doesn't allow is
  ignored, so a late or repeated webhook changes nothing.
- Payment owns `book_order`; printing never writes it. An order `placed` without payment never prints.
- Lulu fetches the files from presigned S3 URLs, so `S3_PUBLIC_ENDPOINT` must be reachable from the internet. The
  post-deploy check fetches `/api/health`'s presigned `storageProbe` (written by the worker at start) the same way.
- Lulu production and a live Stripe account go together: with `LULU_ENV=production` and Stripe not live (or the
  reverse), the web app and the worker refuse to start (`LiveTogether`, `packages/core/src/payments.ts`).
- Saddle stitch takes at most 48 interior pages; `printIssues` refuses longer books, and payment should check it
  before charging.
