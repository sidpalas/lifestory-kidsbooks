// A photo book's steps on the book page (D56, D57): consent, a photo per role, each person's character sheet drawn
// when the parent asks (three drawings each: the first, then notes or new photos), "Continue to checkout", then page changes and sending the book for review. Everything here reads
// `view.flow`; while something is being checked or drawn, the page reloads its data every two seconds.
import {
  type BookFormat,
  type BookView,
  consentStatements,
  type DataRetention,
  type FamilyPrintStage,
  type LookChoices,
  type LookKey,
  lookOf,
  type PhotoPose,
  photoPoses,
  canChangePage,
  countsAsPageChange,
  MAX_PAGE_CHANGES,
  MAX_SHEET_DRAWS,
  type PageChangeChip,
  pageChangeChips,
  pageFigures,
  type ShippingSpeed,
  unwrapResult,
} from "@lifestory/core/contracts";
import { Link, useNavigate, useRouter } from "@tanstack/react-router";
import { CameraIcon } from "lucide-react";
import { type ChangeEvent, useCallback, useEffect, useState } from "react";

import { BookPage, ScaledPage } from "~/components/book/BookPage";
import { lookFields, LookSelect } from "~/components/book/look-fields";
import { dollars, formatPrice, unavailable } from "~/components/book/offer";
import { type ProofList, ProofPanel } from "~/components/book/ProofPanel";
import { Button } from "~/components/ui/button";
import { FileInput } from "~/components/ui/file-input";
import { Input } from "~/components/ui/input";
import { cn } from "~/lib/utils";
import { BookProofsResult, listBookProofsFn, RequestBookProofResult, requestBookProofFn } from "~/server/books";
import {
  choosePageVersionFn,
  drawSheetFn,
  FlowStepResult,
  OrderBookResult,
  orderBookFn,
  quoteCouponFn,
  QuoteResult,
  recordConsentFn,
  requestSampleFn,
  setLookFn,
  requestPageChangeFn,
  sendForReviewFn,
  withdrawPhotoReviewFn,
} from "~/server/photo-books";

type Flow = BookView["flow"];

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));
const fileUrl = (key: string) => `/api/files/${key}`;

/** Whether the server is still working on something the page shows. */
export const flowBusy = (flow: Flow) =>
  flow.sample?.status === "drawing" ||
  flow.likenesses.some(
    (likeness) =>
      likeness.checkStatus === "checking" ||
      likeness.drawing ||
      likeness.poses.some((pose) => pose.checkStatus === "checking"),
  ) ||
  flow.likenessStatus === "drawing" ||
  flow.status === "ordered" ||
  flow.status === "making" ||
  flow.pages.some((page) => !page.ready);

/** Reloads the page's data every two seconds while the server works. */
export function usePollWhileBusy(busy: boolean) {
  const router = useRouter();
  useEffect(() => {
    if (!busy) return;
    const timer = setInterval(() => void router.invalidate(), 2000);
    return () => clearInterval(timer);
  }, [busy, router]);
}

/** Runs one step, then reloads; returns the error message, if any. */
function useStep() {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const run = async (...calls: Array<() => Promise<unknown>>) => {
    setError(null);
    setPending(true);
    try {
      const results = await Promise.allSettled(calls.map((call) => call()));
      for (const result of results) {
        if (result.status === "rejected") throw result.reason;
        unwrapResult(FlowStepResult)(result.value as never);
      }
      await router.invalidate();
      return true;
    } catch (cause) {
      setError(message(cause));
      // A partial preview keeps successful drawings. Retry only the people still missing.
      if (calls.length > 1) await router.invalidate();
      return false;
    } finally {
      setPending(false);
    }
  };
  return { error, pending, run };
}

function Alert({ text }: { text: string | null }) {
  return text ? (
    <p role="alert" className="text-sm text-destructive">
      {text}
    </p>
  ) : null;
}

/** The book's current step, above the editor. */
type BookStepsProps = { view: BookView; canEdit: boolean; onProofs: (list: ProofList) => void; unsaved: boolean };
export function PhotoBookSteps({ view, canEdit, onProofs, unsaved }: BookStepsProps) {
  const { flow } = view;
  usePollWhileBusy(flowBusy(flow));
  if (flow.status === "draft") {
    if (!flow.formats.length) return <Notice title="Preview only">{unavailable}</Notice>;
    if (!canEdit)
      return <Notice title="Being made">Someone in your family is putting the family into this book.</Notice>;
    if (!flow.consented) return <ConsentStep bookId={view.book.id} retention={flow.retention} />;
    return (
      <div className="flex flex-col gap-6">
        <PhotoStep view={view} />
        <PreviewStep view={view} />
      </div>
    );
  }
  if (flow.status === "ordered" || flow.status === "making") {
    const drawn = flow.pages.filter((page) => page.ready).length;
    return (
      <Notice title="Drawing your book" status={flow.status}>
        Ordered. We're drawing every page from your characters: {drawn} of {flow.pages.length || "…"} pages so far. This
        takes about a minute. You can leave this page. We’ll email the person who ordered when the book is ready to
        read.
      </Notice>
    );
  }
  if (flow.status === "changes")
    return <FinishBook view={view} canEdit={canEdit} onProofs={onProofs} unsaved={unsaved} />;
  const proofs = <BookProofs view={view} canEdit={canEdit} />;
  if (flow.status === "in_review")
    return (
      <Notice title="With our team" status={flow.status}>
        <p>
          You approved your proof and sent the book. We're checking every page before it's printed, and we'll email you
          if anything needs changing. Nothing more to do for now.
        </p>
        <PhotoReviewNote view={view} canEdit={canEdit} />
        {proofs}
      </Notice>
    );
  if (flow.status === "approved")
    return (
      <Notice title="Approved for print" status={flow.status}>
        <p>We approved your book. Your approved proof is the file we print.</p>
        {flow.print && <PrintStatusLine print={flow.print} />}
        {proofs}
      </Notice>
    );
  return (
    <Notice title="We can't print this book" status={flow.status}>
      {flow.reviewNote && <p data-testid="refusal-note">{flow.reviewNote}</p>}
      {flow.pages.some((page) => page.reviewNote) && (
        <ul className="flex flex-col gap-1" aria-label="What's wrong on each page">
          {view.manifest.pages.flatMap((page, index) => {
            const note = flow.pages.find((candidate) => candidate.pageId === page.pageId)?.reviewNote;
            return note
              ? [
                  <li key={page.pageId} data-testid={`refusal-page-${page.pageId}`}>
                    <span className="font-medium">Page {index + 1}:</span> {note}
                  </li>,
                ]
              : [];
          })}
        </ul>
      )}
      {flow.refund === "issued" && <p>We issued a full refund. Allow 5 to 10 days for it to reach your card.</p>}
      {flow.refund === "pending" && (
        <p>Your full refund still needs our team’s attention. You don’t need to place another order.</p>
      )}
      <p>Reply to our email with any questions.</p>
      {proofs}
    </Notice>
  );
}

const printStages: Record<Exclude<FamilyPrintStage, "problem">, string> = {
  preparing: "Getting ready to print",
  printing: "Printing",
  shipped: "Shipped",
  delivered: "Delivered",
};
const shippingLabels: Record<ShippingSpeed, string> = { standard: "Standard shipping", faster: "Faster shipping" };

/** The printed book's one status line (D63): its stage, the shipping the parent chose, and tracking once shipped. */
function PrintStatusLine({ print }: { print: NonNullable<Flow["print"]> }) {
  if (print.stage === "problem")
    return (
      <p data-testid="print-status" data-stage={print.stage} className="font-medium">
        We hit a problem printing your book and we're on it. We'll email you.
      </p>
    );
  return (
    <p data-testid="print-status" data-stage={print.stage}>
      <span className="font-medium">{printStages[print.stage]}</span>
      {print.shipping && <span className="text-muted-foreground"> · {shippingLabels[print.shipping]}</span>}
      {print.trackingUrls.map((url, i) => (
        <span key={url}>
          {" · "}
          <a href={url} target="_blank" rel="noreferrer" className="underline">
            {print.trackingUrls.length > 1 ? `Track package ${i + 1}` : "Track your book"}
          </a>
        </span>
      ))}
    </p>
  );
}

/** Where a book is, from the photos to print, with the current stage marked. */
const stages = ["Photos and characters", "Drawing", "Read and approve", "Our review", "Print"] as const;
const stageOf: Record<Flow["status"], number> = {
  draft: 0,
  ordered: 1,
  making: 1,
  changes: 2,
  in_review: 3,
  refused: 3,
  approved: 4,
};

function BookProgress({ status }: { status: Flow["status"] }) {
  const current = stageOf[status];
  return (
    <ol className="flex flex-wrap gap-x-3 gap-y-1 text-xs" aria-label="Where your book is" data-testid="book-progress">
      {stages.map((stage, i) => {
        const done = i < current || status === "approved";
        return (
          <li
            key={stage}
            aria-current={i === current ? "step" : undefined}
            className={cn(
              "flex items-center gap-1",
              i === current ? "font-semibold text-foreground" : done ? "text-foreground" : "text-muted-foreground",
              i === current && status === "refused" && "text-destructive",
            )}
          >
            <span aria-hidden>{done ? "✓" : `${i + 1}.`}</span>
            {stage}
          </li>
        );
      })}
    </ol>
  );
}

/** The book's proofs from the server, for any member: listing, and for owners and editors approving. */
function BookProofs({
  view,
  canEdit,
  onProofs,
  approveBlocked = null,
}: {
  view: BookView;
  canEdit: boolean;
  onProofs?: (list: ProofList) => void;
  approveBlocked?: string | null;
}) {
  const router = useRouter();
  const bookId = view.book.id;
  // Reloads the list when the book changes (a page chosen, text saved): the server is making a new proof.
  const stamp = proofStamp(view);
  const load = useCallback(
    async () => unwrapResult(BookProofsResult)(await listBookProofsFn({ data: { bookId } })),
    [bookId],
  );
  return (
    <ProofPanel
      key={stamp}
      embedded
      hydrated
      load={load}
      retry={async () => {
        unwrapResult(RequestBookProofResult)(await requestBookProofFn({ data: { bookId } }));
      }}
      approveBlocked={approveBlocked}
      approve={async (proofId) => {
        unwrapResult(FlowStepResult)(await sendForReviewFn({ data: { bookId, proofId } }));
        await router.invalidate();
      }}
      onProofs={canEdit ? onProofs : undefined}
    />
  );
}

export const proofStamp = (view: BookView) =>
  JSON.stringify([view.book.id, view.cast, view.pages, view.flow.pages.map((page) => page.chosenVersion)]);

/** Scrolls to the book's pages, showing page `pageId` if given. */
export const EDITOR_ID = "book-pages";
export const FINISH_ID = "finish-book";

function Notice({ title, status, children }: { title: string; status?: Flow["status"]; children: React.ReactNode }) {
  return (
    <section className="flex min-w-0 flex-col gap-2 rounded-md border bg-muted/40 p-4 text-sm" data-testid="book-step">
      {status && <BookProgress status={status} />}
      <h2 className="text-base font-semibold">{title}</h2>
      <div className="flex flex-col gap-2">{children}</div>
    </section>
  );
}

const Policies = () => (
  <span>
    See our{" "}
    <Link to="/policies/$policy" params={{ policy: "terms" }} className="underline">
      terms
    </Link>
    ,{" "}
    <Link to="/policies/$policy" params={{ policy: "privacy" }} className="underline">
      privacy policy
    </Link>{" "}
    and{" "}
    <Link to="/policies/$policy" params={{ policy: "child-safety" }} className="underline">
      child safety and AI policy
    </Link>
    .
  </span>
);

function ConsentStep({ bookId, retention }: { bookId: string; retention: DataRetention }) {
  const statements = consentStatements(retention);
  const [ticked, setTicked] = useState<ReadonlyArray<string>>([]);
  const { error, pending, run } = useStep();
  const ready = statements.every((s) => !s.required || ticked.includes(s.id));
  return (
    <section className="flex flex-col gap-3 rounded-md border p-4 text-sm" data-testid="book-step">
      <h2 className="text-base font-semibold">Before you add photos</h2>
      <p className="text-muted-foreground">
        You'll add up to three photos of each person, and we draw them into the story. <Policies />
      </p>
      {statements.map((statement) => (
        <label key={statement.id} className="flex items-start gap-2">
          <input
            type="checkbox"
            className="mt-1"
            checked={ticked.includes(statement.id)}
            onChange={(event) =>
              setTicked(event.target.checked ? [...ticked, statement.id] : ticked.filter((id) => id !== statement.id))
            }
          />
          <span>{statement.text}</span>
        </label>
      ))}
      <Button
        className="w-fit"
        disabled={!ready || pending}
        onClick={() => run(() => recordConsentFn({ data: { bookId, statements: ticked } }))}
      >
        Agree and add photos
      </Button>
      <Alert text={error} />
    </section>
  );
}

/** Resizes a photo to at most 1536 px and drops its metadata, in the browser (D56). */
const preparePhoto = async (file: File) => {
  const bitmap = await createImageBitmap(file).catch(() => {
    throw new Error("This photo's format can't be read here. Save it as a JPEG and try again.");
  });
  const scale = Math.min(1, 1536 / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  canvas.getContext("2d")!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  const blob = await new Promise<Blob>((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("Couldn't read the photo."))), "image/jpeg", 0.9),
  );
  return new File([blob], file.name.replace(/\.[^.]+$/, "") + ".jpg", { type: "image/jpeg" });
};

const photoTypes = ["image/jpeg", "image/png", "image/webp", "image/heic"];
/** The file picker's types; some systems give a dropped HEIC no type, so its extension counts too. */
const isPhotoFile = (file: File) => photoTypes.includes(file.type) || /\.hei[cf]$/i.test(file.name);
const isFileDrag = (event: { dataTransfer: DataTransfer | null }) =>
  event.dataTransfer?.types.includes("Files") ?? false;

const optionLabel = (options: (typeof lookFields)[number]["options"], id: string | boolean | null | undefined) =>
  options.find((option) => option.id === id)?.label ?? "Not sure";

/**
 * How a person looks (D56): what the photo showed, which the parent confirms or corrects before the first drawing.
 * Each attribute says where it came from; where the parent's choice differs from the photo, both show.
 */
function LookConfirm({ view, slotId, name }: { view: BookView; slotId: string; name: string }) {
  const likeness = view.flow.likenesses.find((candidate) => candidate.slotId === slotId)!;
  const choices: LookChoices = view.roles.find((candidate) => candidate.slotId === slotId)?.person.look ?? {};
  const photo = likeness.check?.report ?? null;
  const look = lookOf(photo, choices);
  const locked = likeness.drawing || likeness.sheetKey !== null;
  const { error, pending, run } = useStep();
  const set = (key: LookKey, value: string | boolean | undefined) => {
    const next: Record<string, unknown> = { ...choices };
    if (value === undefined) delete next[key];
    else next[key] = value;
    void run(() => setLookFn({ data: { bookId: view.book.id, slotId, look: next as LookChoices } }));
  };
  return (
    <div className="@container flex flex-col gap-2" data-testid={`look-${slotId}`}>
      <p className="text-xs text-muted-foreground">
        {locked
          ? `How we drew ${name}. To change it, write a note under their sheet.`
          : `How ${name} looks, from the photo. Fix anything that's wrong before you draw them: it goes along with the photo.`}
      </p>
      {/* Two columns by the card's width, not the window's: from 768 px two cards share the row. */}
      <dl className="grid grid-cols-1 gap-x-3 gap-y-2 @[22rem]:grid-cols-2">
        {lookFields.map((field) => {
          const chosen = choices[field.key] !== undefined;
          const fromPhoto = photo?.[field.key] ?? null;
          const value = look[field.key];
          return (
            <div key={field.key} className="flex flex-col gap-0.5 text-xs">
              <dt className="flex items-center justify-between gap-2 font-medium">
                {field.label}
                <span className={cn("font-normal", chosen ? "text-primary" : "text-muted-foreground")}>
                  {chosen ? "You set this" : fromPhoto === null ? "Not in the photo" : "From the photo"}
                </span>
              </dt>
              <LookSelect
                field={field}
                value={value}
                emptyLabel={fromPhoto === null ? "Not sure" : "As in the photo"}
                ariaLabel={`${name}'s ${field.label.toLowerCase()}`}
                idPrefix={`look-${slotId}`}
                disabled={locked || pending}
                onChange={(next) => set(field.key, next)}
              />
              {chosen && fromPhoto !== null && fromPhoto !== value && (
                <dd className="text-amber-700">
                  The photo looked {optionLabel(field.options, fromPhoto).toLowerCase()}.
                </dd>
              )}
            </div>
          );
        })}
      </dl>
      <Alert text={error} />
    </div>
  );
}

function PhotoStep({ view }: { view: BookView }) {
  // A file dropped beside a photo card would make the browser open it in place of the page; refuse it instead.
  useEffect(() => {
    const refuse = (event: DragEvent) => {
      if (event.defaultPrevented || !isFileDrag(event)) return;
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = "none";
    };
    window.addEventListener("dragover", refuse);
    window.addEventListener("drop", refuse);
    return () => {
      window.removeEventListener("dragover", refuse);
      window.removeEventListener("drop", refuse);
    };
  }, []);
  return (
    <section className="flex flex-col gap-3" aria-labelledby="photos-heading" data-testid="book-step">
      <h2 id="photos-heading" className="text-base font-semibold">
        Photos of each person
      </h2>
      <p className="text-sm text-muted-foreground">
        Start with one photo of each person's face: just them, facing the camera, in good light. Two more of each make a
        much better likeness. We check each photo in a few seconds.
      </p>
      <div className="grid grid-cols-1 items-start gap-3 md:grid-cols-2">
        {view.manifest.characterSlots.map((slot) => (
          <PhotoCard key={slot.slotId} view={view} slotId={slot.slotId} />
        ))}
      </div>
      <PhotoReviewNote view={view} canEdit />
    </section>
  );
}

/**
 * One photo's upload, for the main photo or an extra pose (D56): the chosen or dropped file is resized and sent.
 * Each slot holds one photo, so a drop of several files, or of a non-photo, uploads nothing and says why.
 */
function usePhotoUpload(view: BookView, slotId: string, name: string, pose?: PhotoPose) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [dragging, setDragging] = useState(false);

  const upload = async (file: File) => {
    setError(null);
    setUploading(true);
    try {
      const form = new FormData();
      form.set("file", await preparePhoto(file));
      form.set("slotId", slotId);
      if (pose) form.set("pose", pose);
      const response = await fetch(`/api/books/${view.book.id}/photos`, {
        method: "POST",
        headers: { "x-lifestory-upload": "1" },
        body: form,
      });
      const body = (await response.json()) as { error?: string };
      if (!response.ok) throw new Error(body.error ?? "The upload failed.");
      await router.invalidate();
    } catch (cause) {
      setError(message(cause));
    } finally {
      setUploading(false);
    }
  };

  const drop = (files: ReadonlyArray<File>) => {
    if (uploading) return setError(`Wait for ${name}'s photo to finish uploading.`);
    if (files.length !== 1)
      return setError(`That's ${files.length} files. Drop one photo here: each slot takes one photo of ${name}.`);
    if (!isPhotoFile(files[0]!)) return setError("That isn't a photo we can use. Drop a JPEG, PNG, WebP or HEIC.");
    void upload(files[0]!);
  };

  const pick = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.currentTarget.files?.[0];
    if (file) void upload(file);
  };

  /** Makes an element this slot's drop target. */
  const dropTarget = {
    onDragOver: (event: React.DragEvent) => {
      if (!isFileDrag(event)) return;
      event.preventDefault();
      event.stopPropagation();
      event.dataTransfer.dropEffect = "copy";
      setDragging(true);
    },
    onDragLeave: (event: React.DragEvent) => {
      if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false);
    },
    onDrop: (event: React.DragEvent) => {
      if (!isFileDrag(event)) return;
      event.preventDefault();
      event.stopPropagation();
      setDragging(false);
      drop([...event.dataTransfer.files]);
    },
  };
  return { error, uploading, dragging, pick, dropTarget };
}

const checkText = (uploading: boolean, status: string | null) =>
  uploading
    ? "Uploading…"
    : status === "checking"
      ? "Checking the photo…"
      : status === "passed"
        ? "This photo works."
        : status === "refused"
          ? "We can't use this photo."
          : "No photo yet.";

const poseInputId = (slotId: string, pose: PhotoPose) => `pose-input-${slotId}-${pose}`;

/** An extra photo's slot (D56): optional, one photo, with its own buttons and drop target. */
function PoseSlot({ view, slotId, name, pose }: { view: BookView; slotId: string; name: string; pose: PhotoPose }) {
  const info = photoPoses.find((candidate) => candidate.id === pose)!;
  const likeness = view.flow.likenesses.find((candidate) => candidate.slotId === slotId)!;
  const photo = likeness.poses.find((candidate) => candidate.pose === pose);
  const { error, uploading, dragging, pick, dropTarget } = usePhotoUpload(view, slotId, name, pose);
  const busy = uploading || likeness.drawing;
  return (
    <li
      className={cn(
        "flex min-w-0 flex-col gap-1.5 rounded border p-2 text-xs",
        dragging && "border-dashed border-primary bg-accent",
      )}
      data-testid={`pose-${slotId}-${pose}`}
      {...dropTarget}
    >
      {/* The buttons sit beside the label when the card has room and wrap below it when it doesn't. */}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <div className="flex min-w-0 grow basis-48 flex-col gap-0.5">
          <p className="font-medium">
            {info.label}
            {info.recommended && <span className="font-normal text-muted-foreground"> · recommended</span>}
          </p>
          <p className="text-muted-foreground">{info.hint}</p>
          {(uploading || photo) && (
            <p data-testid={`pose-status-${slotId}-${pose}`}>{checkText(uploading, photo?.checkStatus ?? null)}</p>
          )}
        </div>
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          {photo?.photoKey && (
            <img src={fileUrl(photo.photoKey)} alt={`${name}: ${info.label.toLowerCase()}`} className="h-12 rounded" />
          )}
          <FileInput
            id={poseInputId(slotId, pose)}
            label=""
            aria-label={`${info.label} (${name})`}
            buttonText={photo?.photoKey ? "Choose another" : "Choose a photo"}
            emptyText=""
            accept={photoTypes.join(",")}
            disabled={busy}
            onChange={pick}
          />
          <FileInput
            className="hidden pointer-coarse:flex"
            label=""
            icon={<CameraIcon />}
            aria-label={`Use the camera for ${name}, ${info.label.toLowerCase()}`}
            buttonText="Take a photo"
            emptyText=""
            accept="image/*"
            capture="environment"
            disabled={busy}
            onChange={pick}
          />
        </div>
      </div>
      {photo?.check?.refusals.map((issue) => (
        <p key={issue.code} className="text-destructive">
          {issue.message}
        </p>
      ))}
      {photo?.check?.warnings.map((issue) => (
        <p key={issue.code} className="text-amber-700">
          {issue.message}
        </p>
      ))}
      <Alert text={error} />
    </li>
  );
}

function PhotoCard({ view, slotId }: { view: BookView; slotId: string }) {
  const slot = view.manifest.characterSlots.find((candidate) => candidate.slotId === slotId)!;
  const role = view.roles.find((candidate) => candidate.slotId === slotId);
  const likeness = view.flow.likenesses.find((candidate) => candidate.slotId === slotId)!;
  const name = role?.person.name ?? slot.label;
  const { error, uploading, dragging, pick, dropTarget } = usePhotoUpload(view, slotId, name);
  const [improving, setImproving] = useState(false);

  const check = likeness.check;
  return (
    <div
      className={cn(
        "flex flex-col gap-2 rounded-md border p-3 text-sm",
        dragging && "border-dashed border-primary bg-accent",
      )}
      data-testid={`photo-${slotId}`}
      {...dropTarget}
    >
      <p className="font-medium">
        {slot.label}: {role?.person.name}
      </p>
      <FileInput
        label={`Photo of ${role?.person.name ?? slot.label}`}
        buttonText={likeness.photoKey ? "Choose another photo" : "Choose a photo"}
        emptyText={likeness.photoKey ? "Photo added" : undefined}
        accept={photoTypes.join(",")}
        disabled={uploading}
        onChange={pick}
      />
      {/* Phones: a plain picker doesn't offer the camera on Android 14+ Chrome, so the camera gets its own button. */}
      <FileInput
        className="hidden pointer-coarse:flex"
        label="Or use the camera"
        icon={<CameraIcon />}
        aria-label={`Take ${name}'s photo with the camera`}
        buttonText={likeness.photoKey ? "Take another photo" : "Take a photo"}
        emptyText=""
        accept="image/*"
        capture="environment"
        disabled={uploading}
        onChange={pick}
      />
      <p className="text-xs text-muted-foreground pointer-coarse:hidden">
        {dragging ? `Drop the photo of ${name}` : "Or drag a photo onto this card."}
      </p>
      {likeness.photoKey && (
        <img src={fileUrl(likeness.photoKey)} alt={`Photo of ${role?.person.name}`} className="h-28 w-fit rounded" />
      )}
      <p data-testid={`photo-status-${slotId}`} className="text-xs">
        {checkText(uploading, likeness.checkStatus)}
      </p>
      {check?.refusals.map((issue) => (
        <p key={issue.code} className="text-xs text-destructive">
          {issue.message}
        </p>
      ))}
      {check?.warnings.map((issue) => (
        <p key={issue.code} className="text-xs text-amber-700">
          {issue.message}
        </p>
      ))}
      {likeness.checkStatus === "passed" && (
        <details className="space-y-2" open={improving} onToggle={(event) => setImproving(event.currentTarget.open)}>
          <summary className="cursor-pointer font-medium text-primary">Improve likeness · optional</summary>
          <p className="text-xs text-muted-foreground">
            Two more photos make a much better likeness of {name}: smiling, and the whole body. They're optional, so you
            can go on with one.
          </p>
          <ul className="flex flex-col gap-2" aria-label={`More photos of ${name}`}>
            {photoPoses.map((pose) => (
              <PoseSlot key={pose.id} view={view} slotId={slotId} name={name} pose={pose.id} />
            ))}
          </ul>
          <LookConfirm view={view} slotId={slotId} name={name} />
        </details>
      )}
      <Alert text={error} />
    </div>
  );
}

function PhotoReviewNote({ view, canEdit }: { view: BookView; canEdit: boolean }) {
  const { error, pending, run } = useStep();
  if (!view.flow.photoReview) return null;
  return (
    <p className="text-xs text-muted-foreground">
      You let our team see the photos while reviewing this book; they're deleted when it's approved.{" "}
      {canEdit && (
        <button
          type="button"
          className="underline"
          disabled={pending}
          onClick={() => run(() => withdrawPhotoReviewFn({ data: { bookId: view.book.id } }))}
        >
          Withdraw and delete them
        </button>
      )}
      <Alert text={error} />
    </p>
  );
}

function PreviewStep({ view }: { view: BookView }) {
  const { flow, manifest } = view;
  const preview = useStep();
  const missing = flow.likenesses.filter((person) => !person.sheetKey);
  const canPreview =
    !flowBusy(flow) &&
    missing.every((person) => person.checkStatus === "passed" && person.photoKey && person.draws < MAX_SHEET_DRAWS);
  if (!flow.likenesses.some((likeness) => likeness.checkStatus === "passed" || likeness.sheetKey)) return null;
  const ready = flow.likenessStatus === "ready";
  return (
    <section className="flex flex-col gap-3" aria-labelledby="preview-heading" data-testid="book-step">
      <h2 id="preview-heading" className="text-base font-semibold">
        Your characters
      </h2>
      <p className="text-sm text-muted-foreground">
        You get {MAX_SHEET_DRAWS} drawings per person. The first preview uses one each. After that, redraw only the
        people you want to change.
      </p>
      {missing.length > 0 && (
        <Button
          className="w-fit"
          disabled={preview.pending || !canPreview}
          onClick={() =>
            preview.run(
              ...missing.map(
                ({ slotId }) =>
                  () =>
                    drawSheetFn({ data: { bookId: view.book.id, slotId, firstOnly: true } }),
              ),
            )
          }
        >
          {preview.pending || missing.some((person) => person.drawing) ? "Drawing your family…" : "Preview my family"}
        </Button>
      )}
      <Alert text={preview.error} />
      <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
        {manifest.characterSlots.map((slot) => (
          <SheetCard key={slot.slotId} view={view} slotId={slot.slotId} />
        ))}
      </div>
      {flow.likenessStatus === "failed" && (
        <p role="alert" className="text-sm text-destructive">
          We couldn't finish that drawing; it didn't use one of your drawings. Try again, or reply to any of our emails
          and we'll look into it.
        </p>
      )}
      {flow.sample && <SamplePage view={view} sample={flow.sample} />}
      {ready && flow.formats.length > 0 && <Checkout key={view.book.id} view={view} />}
    </section>
  );
}

function SamplePage({ view, sample }: { view: BookView; sample: NonNullable<Flow["sample"]> }) {
  const { pending, error, run } = useStep();
  const { slotId, pageId, status } = sample;
  const name = view.cast[slotId]!.name;
  const person = view.flow.likenesses.find((row) => row.slotId === slotId)!;
  const index = view.pages.findIndex((page) => page.pageId === pageId);
  return (
    <section
      data-testid="sample-page"
      aria-labelledby="sample-title"
      className="flex max-w-2xl min-w-0 flex-col gap-3 rounded-xl border bg-muted/40 p-4 text-sm [overflow-wrap:anywhere]"
    >
      <h3 id="sample-title" className="text-base font-semibold">
        {name} in {view.story.title}
      </h3>
      {status === "available" && (
        <>
          <p>
            See {name} on a page of the story. You get one free sample per draft, so make any changes to the character
            first.
          </p>
          <Button
            className="w-fit"
            disabled={pending}
            onClick={() => run(() => requestSampleFn({ data: { bookId: view.book.id } }))}
          >
            {pending ? "Starting…" : "Draw my free sample page"}
          </Button>
          <Alert text={error} />
        </>
      )}
      {status === "drawing" && (
        <p role="status">Drawing your sample page… You can come back to this draft while we work.</p>
      )}
      {status === "failed" && (
        <p role="alert">We couldn’t draw the sample. You can still adjust your characters and order the book.</p>
      )}
      {status === "changed" && (
        <p role="status">
          We’ve hidden the sample because you changed {name}. Your book will use the new drawing. Each draft includes
          one sample.
        </p>
      )}
      {status === "ready" && (
        <>
          <div className="w-fit max-w-full overflow-hidden rounded-sm shadow-sm ring-1 ring-black/10">
            <ScaledPage trim={view.manifest.trim} scale={0.8}>
              <BookPage
                manifest={view.manifest}
                page={view.manifest.pages[index]!}
                text={view.pages[index]!.text}
                illustration={view.pages[index]!.layers.map((layer) => ({ url: fileUrl(layer.key), rect: layer.rect }))}
                cast={view.cast}
              />
            </ScaledPage>
          </div>
          <p>
            Page {index + 1} ·{" "}
            {person.draws < MAX_SHEET_DRAWS
              ? "Changing the character will hide this one-time sample. Your book will use the new drawing."
              : "We’ll use this drawing in your book."}
          </p>
          {person.draws < MAX_SHEET_DRAWS && (
            <Button
              variant="outline"
              className="w-fit"
              onClick={() => {
                const details = document.getElementById(`change-${slotId}`);
                details?.setAttribute("open", "");
                details?.querySelector("summary")?.focus();
                details?.scrollIntoView({ block: "center" });
              }}
            >
              Adjust {name}’s character
            </Button>
          )}
        </>
      )}
    </section>
  );
}

function Checkout({ view }: { view: BookView }) {
  const { flow } = view;
  const bookId = view.book.id;
  const previous = flow.pendingCheckout;
  const [format, setFormat] = useState<BookFormat>(
    (flow.formats.find((option) => option.format === previous?.format) ?? flow.formats[0]!).format,
  );
  const [code, setCode] = useState(previous?.coupon?.code ?? "");
  const [coupon, setCoupon] = useState(previous?.format === format ? previous.coupon : null);
  const [faster, setFaster] = useState(previous?.faster ?? false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const router = useRouter();
  const price = flow.formats.find((o) => o.format === format)!.priceCents;
  const free = coupon?.priceCents === 0;
  const shipping = faster && !free ? (flow.fasterShippingCents ?? 0) : 0;
  const total = (coupon?.priceCents ?? price) + shipping;
  async function submit(apply: boolean) {
    setError(null);
    setPending(true);
    try {
      if (apply) {
        const quote = unwrapResult(QuoteResult)(await quoteCouponFn({ data: { bookId, format, code } }));
        setCoupon(quote);
        if (!quote.priceCents) setFaster(false);
      } else {
        const result = await orderBookFn({
          data: {
            bookId,
            format,
            code: coupon?.code ?? null,
            shippingSpeed: shipping ? "faster" : "standard",
            expectedTotal: total,
          },
        });
        const { checkoutUrl } = unwrapResult(OrderBookResult)(result);
        if (checkoutUrl) window.location.assign(checkoutUrl);
        else await router.invalidate();
      }
    } catch (cause) {
      setError(message(cause));
    } finally {
      setPending(false);
    }
  }
  return (
    <fieldset
      disabled={pending}
      data-testid="order-summary"
      className="flex max-w-lg min-w-0 flex-col gap-3 rounded-xl border bg-card p-4 text-sm"
    >
      {previous && <p role="status">Order not confirmed. Return to checkout to finish.</p>}
      {flow.formats.length === 1 ? (
        <p className="font-semibold">{formatPrice(flow.formats[0]!)}</p>
      ) : (
        <fieldset className="flex flex-col gap-2 text-sm">
          <legend className="mb-1 font-medium">Your printed book</legend>
          {flow.formats.map((option) => (
            <label key={option.format} className="flex items-center gap-2">
              <input
                type="radio"
                name="book-format"
                value={option.format}
                checked={format === option.format}
                onChange={() => {
                  setFormat(option.format);
                  setCoupon(null);
                  setError(null);
                }}
              />
              {formatPrice(option)}
            </label>
          ))}
        </fieldset>
      )}
      {coupon ? (
        <div className="flex items-center justify-between gap-2">
          <span className="wrap-anywhere">Coupon {coupon.code}</span>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              setCoupon(null);
              setCode("");
              setError(null);
            }}
          >
            Remove
          </Button>
        </div>
      ) : (
        <form
          className="flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            void submit(true);
          }}
        >
          <Input
            aria-label="Coupon code"
            placeholder="Coupon code"
            autoComplete="off"
            maxLength={32}
            value={code}
            onChange={(e) => {
              setCode(e.target.value);
              setError(null);
            }}
          />
          <Button variant="outline" type="submit" disabled={!code.trim()}>
            Apply
          </Button>
        </form>
      )}
      <Alert text={error} />
      <div aria-live="polite" className="grid gap-2 tabular-nums">
        {coupon && (
          <p className="flex justify-between font-medium text-emerald-800">
            <span>Discount</span>
            <span>−{dollars(price - coupon.priceCents)}</span>
          </p>
        )}
        {!shipping && <p>Standard US shipping is included.</p>}
        {!free && flow.fasterShippingCents !== null && (
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={faster} onChange={(e) => setFaster(e.target.checked)} />
            Faster US shipping (+{dollars(flow.fasterShippingCents)})
          </label>
        )}
        <p className="flex justify-between border-t pt-3 text-base font-semibold">
          <span>Total</span>
          <span>{dollars(total)}</span>
        </p>
        {free && <p>No payment needed. Enter your delivery details at checkout.</p>}
      </div>
      <Button disabled={!!code.trim() && !coupon} onClick={() => void submit(false)}>
        Continue to checkout
      </Button>
      <p className="text-xs text-muted-foreground">
        After checkout, we finish illustrating your book and delete your photos
        {flow.photoReview ? " after our team reviews the book" : ""}. You can change up to {MAX_PAGE_CHANGES} pages
        before you approve the proof. Our team reviews it before printing. <Policies />
      </p>
    </fieldset>
  );
}

/** One person's preview and individual redraw controls. */
function SheetCard({ view, slotId }: { view: BookView; slotId: string }) {
  const slot = view.manifest.characterSlots.find((candidate) => candidate.slotId === slotId)!;
  const name = view.roles.find((candidate) => candidate.slotId === slotId)?.person.name ?? slot.label;
  const likeness = view.flow.likenesses.find((candidate) => candidate.slotId === slotId)!;
  const [note, setNote] = useState("");
  const { error, pending, run } = useStep();
  const left = MAX_SHEET_DRAWS - likeness.draws;
  const drawingsLeft = `${left} ${left === 1 ? "drawing" : "drawings"} left`;
  // "Draw again with another photo" (D62) fills the next empty extra-photo slot; the check starts the drawing.
  const emptyPose = photoPoses.find(
    (pose) => !likeness.poses.some((photo) => photo.pose === pose.id && photo.checkStatus !== "refused"),
  );
  return (
    <figure className="flex flex-col gap-2 rounded-md border p-3 text-sm" data-testid={`sheet-card-${slotId}`}>
      {likeness.sheetKey && (
        <img
          src={fileUrl(likeness.sheetKey)}
          alt={`${name}'s character sheet`}
          className="w-full rounded"
          data-testid={`sheet-${slotId}`}
        />
      )}
      {likeness.expressionsKey && (
        <img
          src={fileUrl(likeness.expressionsKey)}
          alt={`${name} in six expressions`}
          className="w-full rounded"
          data-testid={`expressions-${slotId}`}
        />
      )}
      <figcaption className="font-medium">{name}</figcaption>
      {likeness.drawing ? (
        <p>Drawing {name}: about 20 seconds.</p>
      ) : likeness.checkStatus !== "passed" || !likeness.photoKey ? (
        !likeness.sheetKey && <p className="text-muted-foreground">Add a photo of {name} that passes the check.</p>
      ) : left <= 0 ? (
        <p className="text-muted-foreground">That was the last drawing of {name}.</p>
      ) : !likeness.sheetKey ? (
        <p className="text-muted-foreground">Ready to draw · {drawingsLeft}</p>
      ) : (
        <details id={`change-${slotId}`} className="space-y-2">
          <summary className="cursor-pointer font-medium text-primary">Change drawing · {drawingsLeft}</summary>
          <div className="flex flex-wrap gap-2">
            <Button
              variant="outline"
              className="w-fit"
              disabled={pending}
              onClick={() => run(() => drawSheetFn({ data: { bookId: view.book.id, slotId } }))}
            >
              Draw {name} again ({drawingsLeft})
            </Button>
            {emptyPose && (
              <Button
                variant="outline"
                className="w-fit"
                disabled={pending}
                onClick={() => {
                  const input = document.getElementById(poseInputId(slotId, emptyPose.id));
                  input?.closest("details")?.setAttribute("open", "");
                  input?.scrollIntoView({ behavior: "smooth", block: "center" });
                  input?.click();
                }}
              >
                Draw again with another photo
              </Button>
            )}
          </div>
          <p className="text-xs text-muted-foreground">
            Draw again starts afresh from the same photos.
            {emptyPose &&
              ` With another photo, add "${emptyPose.label.toLowerCase()}" and we draw ${name} once it passes.`}{" "}
            Or say what to change:
          </p>
          <textarea
            aria-label={`What to change about ${name}`}
            placeholder="Anything to change? For example: curlier hair, freckles."
            className="min-h-16 rounded-md border bg-transparent p-2 text-sm"
            value={note}
            maxLength={300}
            onChange={(event) => setNote(event.target.value)}
          />
          <Button
            variant="outline"
            className="w-fit"
            disabled={pending || note.trim() === ""}
            onClick={async () => {
              if (await run(() => drawSheetFn({ data: { bookId: view.book.id, slotId, note } }))) setNote("");
            }}
          >
            Redraw {name} with this note ({drawingsLeft})
          </Button>
        </details>
      )}
      <Alert text={error} />
    </figure>
  );
}

function FinishBook({ view, canEdit, onProofs, unsaved }: BookStepsProps) {
  const { flow, manifest } = view;
  const navigate = useNavigate();
  const used = flow.pages.filter(countsAsPageChange).length;
  const redrawing = flow.pages.filter((page) => !page.ready);
  const changed = flow.pages.filter((page) => page.latestVersion > 1);
  const pageNumber = (pageId: string) => manifest.pages.findIndex((page) => page.pageId === pageId) + 1;
  const redrawingPages = redrawing.map((page) => pageNumber(page.pageId)).join(", ");
  const showPage = (pageId?: string) => {
    void navigate({
      to: "/books/$bookId",
      params: { bookId: view.book.id },
      search: pageId ? { page: pageId } : {},
      replace: true,
      resetScroll: false,
    }).then(() => document.getElementById(EDITOR_ID)?.scrollIntoView({ behavior: "smooth", block: "start" }));
  };

  return (
    <section
      id={FINISH_ID}
      className="flex min-w-0 scroll-mt-4 flex-col gap-3 rounded-md border bg-muted/40 p-4 text-sm"
      aria-labelledby="finish-heading"
      data-testid="book-step"
    >
      <BookProgress status={flow.status} />
      <h2 id="finish-heading" className="text-base font-semibold">
        Read your book
      </h2>
      <p className="text-muted-foreground">
        {!canEdit
          ? "A family editor can make changes and approve this book."
          : flow.pages.some((page) => page.reviewChange === "open")
            ? "You can redraw each marked page once more, even if you’ve used all your changes."
            : used === MAX_PAGE_CHANGES
              ? "You’ve used all your redraws. You can still choose between drawings and edit the words."
              : `Check the words and pictures below. You can request drawings for ${MAX_PAGE_CHANGES - used} more ${MAX_PAGE_CHANGES - used === 1 ? "page" : "pages"}.`}
      </p>
      {(flow.reviewNote || flow.pages.some((page) => page.reviewNote)) && (
        <div
          className="flex flex-col gap-1 rounded-md border-l-2 border-amber-500 bg-amber-50 p-3"
          data-testid="sent-back"
        >
          <p className="font-medium">We sent your book back for a change:</p>
          {flow.reviewNote && <p data-testid="sent-back-note">{flow.reviewNote}</p>}
          {manifest.pages.flatMap((page, index) => {
            const note = flow.pages.find((candidate) => candidate.pageId === page.pageId)?.reviewNote;
            return note
              ? [
                  <p key={page.pageId} data-testid={`sent-back-page-${page.pageId}`}>
                    <button type="button" onClick={() => showPage(page.pageId)} className="font-medium underline">
                      Page {index + 1}:
                    </button>{" "}
                    {note}
                  </p>,
                ]
              : [];
          })}
          {canEdit && <p className="text-muted-foreground">Make the change below, then approve your proof again.</p>}
        </div>
      )}
      <div className="grid gap-4 lg:grid-cols-2">
        <div className="flex min-w-0 flex-col gap-2" data-testid="finish-pages">
          {redrawing.length > 0 && (
            <p data-testid="finish-redrawing">
              Redrawing page {redrawingPages}: about 20 seconds. You can keep reading meanwhile.
            </p>
          )}
          {changed.length > 0 && (
            <ul className="flex flex-wrap gap-2" aria-label="Pages you changed">
              {changed.map((page) => (
                <li key={page.pageId}>
                  <Button size="sm" variant="outline" onClick={() => showPage(page.pageId)}>
                    Page {pageNumber(page.pageId)}:{" "}
                    {!page.ready ? "redrawing" : page.chosenVersion === 1 ? "original kept" : "new drawing"}
                  </Button>
                </li>
              ))}
            </ul>
          )}
          {/* Always outlined: the proof arrives seconds after the pages, and a variant change would move the page. */}
          <Button size="sm" variant="outline" className="w-fit" onClick={() => showPage()}>
            Read the pages
          </Button>
        </div>
        <div className="min-w-0 rounded-md border bg-background p-3" data-testid="finish-proof">
          {canEdit && (
            <p>
              We update the print file after each saved change. Approve only when every page looks right. Our team
              checks it before printing.
            </p>
          )}
          <BookProofs
            view={view}
            canEdit={canEdit}
            onProofs={onProofs}
            approveBlocked={
              unsaved
                ? "Save or discard your text changes before approving."
                : redrawing.length > 0
                  ? `Wait for page ${redrawingPages} to finish redrawing.`
                  : null
            }
          />
        </div>
      </div>
      <PhotoReviewNote view={view} canEdit={canEdit} />
    </section>
  );
}

/** The chips' labels, with the people on the page for "Doesn't look like them". */
const chipLabel = (chip: (typeof pageChangeChips)[number], names: string) =>
  chip.id === "likeness" && names ? `Doesn't look like ${names}` : chip.label;

/** What the parent asked for on a changed page: the chips they picked, then their words. */
const askedFor = (page: Flow["pages"][number], names: string) =>
  [
    ...pageChangeChips.filter((chip) => page.changeChips.includes(chip.id)).map((chip) => chipLabel(chip, names)),
    ...(page.changeNote ? [`"${page.changeNote}"`] : []),
  ].join(", ");

/**
 * Under the shown page: ask for a change to it, with feedback chips and words, or choose between its versions (D57).
 * A change draws two new versions (D62), so the parent keeps the original or either new one.
 */
export function PageChange({ view, pageId, canEdit }: { view: BookView; pageId: string; canEdit: boolean }) {
  const page = view.flow.pages.find((candidate) => candidate.pageId === pageId);
  const [note, setNote] = useState("");
  const [chips, setChips] = useState<ReadonlyArray<PageChangeChip>>([]);
  const { error, pending, run } = useStep();
  if (!page || view.flow.status !== "changes" || !canEdit) return null;
  const used = view.flow.pages.filter(countsAsPageChange).length;
  // A page we sent back with a note can be redrawn once more, whatever it used before (D57).
  const extra = page.reviewChange === "open";
  const index = view.manifest.pages.findIndex((candidate) => candidate.pageId === pageId);
  const names = [...new Set(pageFigures(view.manifest.pages[index]!).map((figure) => figure.slotId))]
    .map((slotId) => view.roles.find((role) => role.slotId === slotId)?.person.name)
    .filter(Boolean)
    .join(" or ");
  if (page.latestVersion > 1 && !extra) {
    if (!page.ready) return <p className="text-sm">Drawing two new versions of this page: {askedFor(page, names)}…</p>;
    return (
      <div className="flex flex-col gap-2 text-sm" data-testid="page-versions">
        <p>You asked: {askedFor(page, names)}. Keep the one you like.</p>
        <div className="flex flex-wrap gap-3">
          {page.versions.map((version) => (
            <div key={version.version} className="flex flex-col items-start gap-1">
              <span className="w-fit rounded-sm ring-1 ring-black/10">
                <ScaledPage trim={view.manifest.trim} scale={0.2}>
                  <BookPage
                    manifest={view.manifest}
                    page={view.manifest.pages[index]!}
                    text={view.pages[index]!.text.map((block) => ({ style: block.style, text: block.text }))}
                    illustration={version.layers.map((layer) => ({ url: fileUrl(layer.key), rect: layer.rect }))}
                    cast={view.cast}
                  />
                </ScaledPage>
              </span>
              <Button
                size="sm"
                variant={version.version === page.chosenVersion ? "default" : "outline"}
                disabled={pending || version.version === page.chosenVersion}
                onClick={() =>
                  run(() => choosePageVersionFn({ data: { bookId: view.book.id, pageId, version: version.version } }))
                }
              >
                {version.version === page.chosenVersion
                  ? "Chosen"
                  : version.version === 1
                    ? "Keep the original"
                    : page.versions.length > 2
                      ? `Use new version ${version.version - 1}`
                      : "Use the new one"}
              </Button>
            </div>
          ))}
        </div>
        <Alert text={error} />
      </div>
    );
  }
  if (!canChangePage(page, view.flow.pages)) return null;
  const toggle = (id: PageChangeChip) =>
    setChips((current) =>
      current.includes(id)
        ? // Turning off "doesn't look like" turns off what it narrowed to.
          current.filter((chip) => chip !== id && !(id === "likeness" && chip.startsWith("likeness-")))
        : [...current, id],
    );
  const chip = (option: (typeof pageChangeChips)[number]) => (
    <Button
      key={option.id}
      type="button"
      size="sm"
      variant={chips.includes(option.id) ? "default" : "outline"}
      aria-pressed={chips.includes(option.id)}
      onClick={() => toggle(option.id)}
    >
      {chipLabel(option, names)}
    </Button>
  );
  return (
    <form
      className="flex flex-col gap-2 text-sm"
      data-testid="page-change"
      onSubmit={async (event) => {
        event.preventDefault();
        if (await run(() => requestPageChangeFn({ data: { bookId: view.book.id, pageId, note, chips } }))) {
          setNote("");
          setChips([]);
        }
      }}
    >
      {extra ? (
        <p className="text-xs" data-testid="page-review-change">
          We asked for a change here: "{page.reviewNote}". Redraw it once more (it doesn't count toward your{" "}
          {MAX_PAGE_CHANGES}): we draw it twice, and you keep the one you like.
        </p>
      ) : (
        <p className="text-xs text-muted-foreground">
          Change the drawing on this page ({MAX_PAGE_CHANGES - used} of {MAX_PAGE_CHANGES} left): we draw it twice more,
          and you keep the one you like. For something wrong on every page, such as the hair, write to us instead.
        </p>
      )}
      <div className="flex flex-wrap gap-2" role="group" aria-label="What's wrong with this drawing">
        {pageChangeChips.filter((option) => !("parent" in option)).map(chip)}
      </div>
      {chips.includes("likeness") && (
        <div className="flex flex-wrap items-center gap-2" role="group" aria-label="What doesn't look right">
          <span className="text-xs text-muted-foreground">What most?</span>
          {pageChangeChips.filter((option) => "parent" in option).map(chip)}
        </div>
      )}
      <label className="flex flex-col gap-1 text-xs">
        <span className="text-muted-foreground">Anything else (optional)</span>
        <textarea
          aria-label="What to change on this page"
          className="min-h-16 rounded-md border bg-transparent p-2 text-sm"
          value={note}
          maxLength={300}
          onChange={(event) => setNote(event.target.value)}
        />
      </label>
      <Button
        type="submit"
        size="sm"
        className="w-fit"
        disabled={pending || (note.trim() === "" && chips.length === 0)}
      >
        Redraw this page
      </Button>
      <Alert text={error} />
    </form>
  );
}
