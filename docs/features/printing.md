# Printing

## What it is

Once the operator approves a book (D57), payment marks its order paid, and a proof is approved, `print.submit` cuts two print files from the
approved proof (an interior and a back-and-front cover spread) and sends them to the print provider (D63). The
provider's status webhook moves the print order forward (submitted, in production, shipped, delivered), and a
shipment emails the family's owners with tracking. `PRINT_PROVIDER` is `off` (the default: orders are held), `fake`
(development and CI), or `lulu` (sandbox unless `LULU_ENV=production`).

## Routes and roles

- `/review/<bookId>` (operator): after approval, the "Printing" part of the decision panel shows the payment status,
  the print order's status, product, job, cost and tracking, and "Send to the printer again" for an order that never
  reached the printer.
- `POST /api/print/webhook`: Lulu's `PRINT_JOB_STATUS_CHANGED`, signed with the API secret; 401 otherwise.
- `GET /__dev/print/<bookId>?status=shipped&tracking=<url>` (dev only): reports a status for the book's fake job.
- Families see nothing new yet, apart from the shipping email.

## Seed data

- None of its own. A book in review with an approved proof (`e2e -- milestone1` leaves one) plus a `book_order` with
  `status = 'paid'` and a Stripe-shaped `shipping_address` (name, phone, US address with a state).

## Verify

- Unit tests: `packages/core/test/printing.test.ts` (product and page padding, both files, status order, webhook
  signatures, Lulu create, retry and refusal against a stand-in API).
- By hand, with `PRINT_PROVIDER=fake`: approve such a book at `/review/<bookId>`, check `print_order` turns
  `submitted` with files under `families/<id>/print/`, then walk it with `/__dev/print`.

## Gotchas

- The allowed status moves are `PRINT_TRANSITIONS` (`packages/core/src/printing.ts`); a report it doesn't allow is
  ignored, so a late or repeated webhook changes nothing.
- Payment owns `book_order`; printing never writes it. An order `placed` without payment never prints.
- Lulu fetches the files from presigned S3 URLs, so `S3_PUBLIC_ENDPOINT` must be reachable from the internet.
- Saddle stitch takes at most 48 interior pages; `printIssues` refuses longer books, and payment should check it
  before charging.
