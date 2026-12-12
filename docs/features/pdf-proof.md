# PDF proof

## What it is

A family's book gets its proof by itself (Sid, 2026-12-11): once every page is drawn, and after each change to what a
proof shows (a text edit, a cast change, a chosen drawing, a redrawn page settling), `refreshBookProof` asks the
worker (`proof.render`, D27) to print every page with headless Chromium from a token-gated print page and deletes the
draft it replaces. The result is the print-ready file (D35): flattened 300 ppi art, live text in the story's static
fonts, TrimBox and BleedBox. Members download it; an owner or editor approves it, which sends the book for review
(D57), or presses "Try again" after a failed render.

## Routes and roles

- `/books/<id>` (a family's book): during approval the editor overlays the selected page of the actual PDF using PDF.js once ready.
  The reader shows the family's words until an editor chooses "Edit words". An unsaved edit on any page hides the PDF and blocks approval until saved or discarded.
  The accessible HTML stays underneath and provides the live preview during edits.
  If the browser cannot render the PDF, it directs the reader to the download. The "PDF proofs" list sits in the card above the editor
  (photo-books.md), and stays there as a record once the book is sent. While the parent reads the book it lists one
  proof, of the book as it is now (cast, text and chosen drawings): "Making the PDF…", then Download and "Approve and
  send for review". The server refuses a proof that a later change replaced. Story previews have no proof panel: make
  a book first.
- Download: `/api/files/families/<familyId>/proofs/<proofId>.pdf`; any member of that family, 404 for others.
- Owner and editor approve the proof and retry a failed one; a viewer downloads only. A replaced proof's download is
  404, and so is any PDF whose proof row is gone. Deleting a book deletes its proofs (cascaded) and their PDFs. The
  30-day expiry of unapproved proofs (D32) skips a book still waiting for page changes, so its proof stays current.
- The worker opens `PRINT_APP_URL/print/proofs/<id>?token=…`; that origin must be the web app the run drives.

## Seed data

- Story `the-kite-day` (placeholder SVG art, 3 pages, stock figures), from `fixtures/stories`.

## Verify

`mise run verify -- proof [--story the-kite-day] [--config dev|image|live]`

Opens an existing book of the story, or makes one with a placeholder cast, waits for the proof the worker makes once
the book is drawn, downloads the PDF, and checks:

- **print-ready**: `checkPrintReady` against Lulu's requirements, one PDF page per book page.
- **inline PDF**: for a book awaiting approval, the reader paints the selected PDF page before the comparison.
- **pixels**: each editor page (full Chromium at 192 dpi with thumbnail scaling undone) against the PDF page
  (`pdftoppm`), both downscaled to 96 dpi; fails above 10% of pixels off by more than 5%. Measured before photo
  books: 1.1–1.5% on placeholder SVG art, 3.1–4.8% on painted art (resampled edges).
- **line breaks** and **word positions**: each word's line, left edge, and top in the editor DOM (every text frame,
  D54) against `pdftotext -bbox`, paired in reading order; fails above 0.5 pt across or 1 pt down from the median
  offset of the word's font size. Measured 0.01 pt across and 0.22–0.43 pt down; without `geometricPrecision`
  (c9a06f1) it measures 5.11 pt across and fails, and a frame printed 2 pt low measures 2.22 pt and fails.

Evidence: `proof.pdf`, `print-ready.json`, `screen-<n>.png`, `pdf-<n>.png`, `diff-<n>.png` (red = differing).
It leaves a book, if it made one, in the signed-in family (live: the agent family's), with its proof. The family needs
a character of each role's accepted age to make a book.

## Gotchas

- Drive in full Chromium, never Playwright's headless shell: the shell rounds words to whole pixels, so a comparison
  inside it can't see screen-versus-print drift. The CLI launches `channel: "chromium"`.
- Proofs fail if any live worker prints from an origin where nothing answers; `doctor` checks this first.
- Needs poppler (`pdftoppm`, `pdftotext`); `.agents/setup` installs it.
- Text drift shows in the word check, not the pixel check: shifted glyphs are a fraction of a page's pixels.
