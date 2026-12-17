# Photo books

## What it is

A parent puts their family into a story (D56, D62): a main photo per role and two recommended extra photos (smiling,
and the full body), each checked in seconds (`photo.check`), then one "Preview my family" for all missing character sheets
(`likeness.sheet`), at the likeness level the story's author set (storybook or faithful), with no cover preview: the
cover is drawn with the pages after the order; three drawings per person, where "Draw {name} again" (a fresh sheet
from the same photos), "Draw again with another photo", a note that edits their sheet, or a new photo uses one, and
an optional free sample page on selected stories, then "Continue to checkout", where the parent confirms delivery details and pays any balance (D64). The order deletes the photos, unless the parent
opted in to photo review, and draws every figure on every page from the approved sheets (`book.make`,
`page.figure`). The parent then changes up to 3 pages, each with feedback chips and words and drawn twice (D62), keeping the
original or either new version, approves a
proof, which sends the book for review. The operator only decides: approves it for print (`book.release`), sends it
back for changes with a reason on the book, on pages, or both (each noted page gets one more change), or refuses it,
which refunds a paid order. Built on the fakes; the Dream Adventure import and a real-provider run are still to come.

## Routes and roles

- After the sheets, an editor can choose "Draw my free sample page" once per draft. `book.sample` draws only the
  designated scene from its character sheet and expressions. The sample appears above checkout and in the reader.
  Adjusting that character hides the old illustration without granting another sample. Completed checkout reuses
  matching art for version 1. A skipped or failed sample never blocks ordering. Samples follow the same file access
  and draft expiry as other book art.
- `/admin` → Book coupons (operator only): create, count uses and open reservations, or disable a code.
  A family editor applies one code after drawing the characters. The summary shows the discount, standard shipping
  or the optional faster rate, and the total. Free books include standard US shipping only. Every order still goes
  through Stripe Checkout, proof approval and operator review.
- Story page: sample pages, roles, printable formats at Stripe's prices, shipping and both approvals come before the form.
  "Create your characters" starts a draft for owners and editors. Unprintable stories allow a names-only preview without photos or checkout.
  Drafts with an older policy version ask for consent again before photos or checkout.
- `/books/<id>`: the steps above the editor (`components/book/photo-book.tsx`): consent, a photo per role
  (`POST /api/books/<id>/photos`, resized to 1536 px in the browser; chosen with the button or dropped on that
  person's card, where a drop of several files or a non-photo uploads nothing and says why; on touch screens a
  "Take a photo" button opens the rear camera, since Android 14+ Chrome's picker doesn't offer it), up to three optional extra photos per person, one slot per pose with its own buttons and drop target ("Smiling,
  turned a little" and "Full body or waist up" marked recommended, then the hair; the full-body and hair slots need
  no face in view). "Improve likeness" reveals extra photos and look corrections. "Preview my family" starts the first drawings together, keeping completed sheets on retry. Each sheet and six expressions come with "Draw {name} again", "Draw again with another photo" (opens the
  next empty extra slot's picker; the drawing starts once that photo passes) and a note for another drawing (drawings
  left shown),
  "Continue to checkout" once everyone is drawn. An unfinished checkout keeps the selected format and shipping when available.
  Only the editor who started checkout gets the coupon restored. Checkout verifies the code and total again.
  After ordering, the page-change form under each page (chips "Doesn't look like
  {names}", which opens face, hair, age, build and skin, "Looks out of place in the book" and "Something's wrong in
  the picture", plus optional words; two new versions to choose from) and "Read your book": the ordering editor gets an email link
  when the initial pages finish, not on subsequent changes. Check the proof inline, jump to changed or returned pages,
  and approve the current file to send it to our team. The
  worker makes the proof by itself once the pages settle and again after each change (cast, text, chosen drawing),
  replacing the previous draft, so the step shows one proof of the book as it is; it offers "Approve and send for
  review" once ready, none while a page redraws, and "Try again" after a failed render. The server refuses a replaced
  proof too. The last page offers "Done reading: check your proof ↑".
  A refused book shows the operator's note and each page's reason. For paid orders it distinguishes a recorded refund from one needing follow-up. Free orders show no refund promise. From the order on, a strip of the book's stages (photos, drawing, read and
  approve, our review, print) marks where it is.
  From the order on, each cast card shows that role's approved sheet as a thumbnail that opens it across the card,
  with the six expressions drawn with it underneath (sheets drawn before the expressions show alone), each with a
  full-size link, for every family member, viewers included; display only, never a printed page.
- The draft book's photo, preview and order steps, then its page-change and review steps: owner and editor. They can
  resume drafts from Home and Our books. The story page still counts only ordered books.
- `/author/<storyId>` (D37), Photo style: the likeness level, "Storybook (recommended)" or "Faithful" (D62), stored
  as `photo.likeness`; choosing one moves the draft to prompt version `photo-hero-v4`, which reads it.
- `/policies/terms`, `/policies/privacy`, `/policies/child-safety` (D58), public, from `apps/web/src/policies/*.md`
  rendered with marked; linked from the landing footer, the photo step and the order step. Bump `POLICY_VERSION`
  in `contracts.ts` with any text change.
- `/admin` "Needs you" (books in review, with photos shared and clipped pages noted) and `/review/<id>`: the operator only, through `reviewBook`; sheets, pages with the
  parent's notes, the approved proof, and photos only on an opted-in book. Each character's photo, sheet and six
  expressions fit their card at any width. Each page shows as the approved proof prints it, drawing and text with the
  family's names and edits, and a paragraph the parent rewrote is flagged beside the story's wording, for the
  content check without the PDF (Sid, 2026-11-25). The operator never changes the book (Sid, 2026-11-25): they approve it, "Send back for changes", or
  "Refuse and refund" ("Refuse the book" when unpaid), with a "Note to the family" on the book, under pages
  (`book_page.review_note`), or both, emailed to the owners. A reason under a page turns approval off. A book sent
  back shows the reasons in an amber box, and each noted page offers one more change beyond the 3. The decision box stays in view beside the pages from 1024 px and comes after them
  on a phone.

## Seed data

- `samplePages` in `packages/core/src/books.ts` maps `storyId:version` to a page ID outside the frozen manifest.
  Choose a page with one figure. Missing or unsuitable selections leave the original checkout flow intact.
  The Kite Day v1 uses p02. Dream Adventure v5 and v6 use p06: the child rides Tiny through the jungle under a tiger.
  The face is smaller than in the bedtime close-up, but the eyes and smile are visible and the child is in the action.
- The fake `PhotoCheck` refuses any photo whose file name contains `two-faces`.
- `IMAGE_PROVIDER=fake` and the fake `PhotoCheck` are the defaults; no API calls in orbs or CI.

## Verify

`mise run verify -- e2e -- photo-book -g coupon` checks operator access, discounted and free orders, invalid,
disabled and exhausted codes, concurrent checkouts, expiry, retries, incorrect totals and the free order's print hold.
It also checks that the sample survives reload, stays private, creates no paid pages or proof before $0 checkout,
and becomes the ordered illustration. The parent photo test below checks changing a character from the sample,
the one-scene limit and a fresh ordered drawing. Set `E2E_SCREENSHOTS` to an absolute directory for the sample
and coupon cards at every layout width.

`mise run verify -- e2e -- photo-book` (`apps/web/e2e/photo-book.spec.ts`, about 60 s): a two-role book through the check with one
bad photo, a refused two-file drop, a dropped photo and one from the camera input, a corrected hair length that reaches the sheet prompt, an extra photo of someone else refused, a back-of-head hair photo the comparison can't place passing with a warning, a new main photo rechecking the extra photos, and the passing ones sent to the sheet, "Preview my family", the recommended extra slots, a note and then "Draw again with another photo" under "Change drawing" using the child's last drawings (the full-body photo
added after the main and smiling ones, drawn without the note), "Draw {name} again" for the grown-up from the same photos and prompt, no cover generated through those drawings, a refused new photo for the child, the order with the photos gone from storage and the cover page drawn from the final sheets and each person's sheet and expressions kept and shown with the cast, three page changes, each drawing two versions (one with the likeness chip narrowed to the face and words, one in
words, one with a chip alone), the chips stored and turned into the figure prompt's sentences, with keep and use-new, the
"Read your book" steps (no proof button, the last page leading back to the proof, the proof made by itself with the
chosen drawings, a text edit replacing it with one that has the edit and the server refusing the replaced one, the card
contained at 320 and 390 px, then "Approve and send for review"), the operator's character cards and decision contained at 320 and 390 px, the parent's rewritten text on the
operator's page and flagged, a send-back
with a page reason and a book note that the parent sees, the noted page redrawn once more beyond the 3 and the book
approved and sent again, a refusal (not refunded on the emulator), operator approval, a second book opted in to photo review whose photos the operator sees and approval
deletes, and the 24 h sweep of an abandoned draft. A second test covers the upload limits (D59): a refused request
not counted, a refused photo counted, a burst sent at once of which exactly the limit is stored, a check task for each stored upload and none for a refused one (the 21st in 10 minutes), the total allowance
with the message on the person's card, and that an unpaid order raises nothing while an approved book does. Other book specs start from a drawn book with `markDrawn`
(`e2e/drawn.ts`).

## Gotchas

- "Continue to checkout" opens Stripe Checkout (D64) and the book is ordered once the payment settles (the webhook or the
  return to the book, whichever is first). Locally that's Vercel's emulator (`mise run dev` starts it; the `stripe`
  orb service), whose page says "Pay $0.00" even for a free book. It omits shipping, totals and currency in its
  response, so only the local test adapter reads the price from session metadata. A real free Checkout returns
  `no_payment_required`; only a matching zero-dollar coupon order accepts it. Checkout sends the parent back to `BETTER_AUTH_URL`, the orb
  portal in an orb. The e2e specs start their own emulator and pay there, and refuse to run while `.env` sets a
  `STRIPE_` setting other than `STRIPE_LIVE`.
- Every photo the server stores counts toward the uploader's limits (D59, `photo_upload`): a burst per 10 minutes
  and a total that approved books raise. A test account that hits them: `delete from photo_upload where user_id = …`
  in a dev database.
- `OPENAI_DATA_RETENTION` (`standard` or `zero`) states what the OpenAI project keeps; it blocks nothing (Sid,
  2026-11-24). The policies (`{{openai-retention}}`), the consent statement and the landing page take their retention
  sentence from `retentionCopy` by it, and each consent records `<POLICY_VERSION>/standard` or `/zero`. Production
  says `standard` until zero data retention is on for the project. Don't run them unless asked: a book costs about US$1.24 worst case.
- Photos are deleted right after the order by default. If the parent opts in to photo review, the operator sees
  them beside the sheets, and they go at approval, refusal, or 30 days after the order.
- Each person's photo and sheet cards fit their column at 320 and 390 px (`photo-book.spec.ts`, `expectContained`):
  buttons named after the person wrap, and a select is as wide as its longest option unless it may shrink (`min-w-0`).
  Keep that when the photo step changes.
- Figures on one page must not touch or overlap; the import refuses such pages.
- A generated figure keeps only the parts of the drawing attached to the bald figure, within a generous backstop
  (the bald figure dilated, plus an ellipse round the head for hair, hats and helmets) that fades instead of
  cutting: on p04 the model once redrew the elephant behind the hero, which this drops whole. A figure that loses
  more than 5% to the clip, or runs off its window, is drawn again; the least clipped of three tries is kept and
  flagged in review. Art for photo stories needs tight figure cuts and a scenery occluder over any body edge the
  scenery hides (D56).
