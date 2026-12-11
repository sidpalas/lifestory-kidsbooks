// A book's PDF proof (D27): the worker renders one by itself whenever the book's pages settle (Sid, 2026-12-11), so
// while the parent reads the book the panel shows one proof of the book as it is, to download and approve, which sends
// the book for review. After that the list is a record. The page passes how to list, retry, and approve them.
import type { ProofSummary } from "@lifestory/core/contracts";
import { useEffect, useState } from "react";

import { Button } from "~/components/ui/button";

const formatBytes = (bytes: number) =>
  bytes < 1024 * 1024 ? `${Math.round(bytes / 1024)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`;

export interface ProofList {
  /** Whether the caller may approve the proof: an owner or editor while the book waits for page changes. */
  readonly canRequest: boolean;
  readonly proofs: ReadonlyArray<ProofSummary>;
}

export function ProofPanel({
  load,
  retry,
  approve,
  hydrated,
  embedded = false,
  onProofs,
  reloadKey,
  approveBlocked = null,
}: {
  /** Lists the proofs. Must be stable for the same subject (the panel reloads when it changes). */
  load: () => Promise<ProofList>;
  /** Renders the book again after a failed render; rejects with a message for the parent. */
  retry: () => Promise<void>;
  /** Approves a ready proof for print and sends the book for review, in one action (D57). */
  approve: (proofId: string) => Promise<void>;
  hydrated: boolean;
  /** Inside the book's "Finish your book" steps, which give the heading. */
  embedded?: boolean;
  /** Told the list each time it loads, so the steps around the panel can follow it. */
  onProofs?: (list: ProofList) => void;
  /** Reloads the list when it changes: the book changed, so a new proof is on its way. */
  reloadKey?: string;
  /** Why the proof can't be approved and sent yet (a page still redrawing), shown instead of the button. */
  approveBlocked?: string | null;
}) {
  const [state, setState] = useState<ProofList | null>(null);
  const [retrying, setRetrying] = useState(false);
  const [approving, setApproving] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Polls while a proof renders, and while the parent reads a book whose proof hasn't started yet: the worker makes
  // it right after drawing the last page.
  const waiting =
    (state?.proofs.some((proof) => proof.status === "rendering") ?? false) ||
    (state !== null && state.canRequest && !state.proofs.some((proof) => proof.current));
  useEffect(() => {
    if (state) onProofs?.(state);
  }, [state, onProofs]);

  // Loads the list, and polls it while waiting (a book takes a few seconds).
  useEffect(() => {
    let cancelled = false;
    const fetchProofs = async () => {
      const next = await load();
      if (!cancelled) setState(next);
    };
    void fetchProofs();
    const timer = waiting ? setInterval(() => void fetchProofs(), 1000) : undefined;
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
    // reloadKey isn't read: a new one only asks for the list again.
    // oxlint-disable-next-line react/exhaustive-effect-dependencies
  }, [load, waiting, reloadKey]);

  const approveProof = async (proofId: string) => {
    setApproving(proofId);
    setError(null);
    try {
      await approve(proofId);
      setState(await load());
    } catch (cause) {
      setError(cause instanceof Error && cause.message ? cause.message : "The book couldn't be sent.");
      setState(await load());
    } finally {
      setApproving(null);
    }
  };

  const retryProof = async () => {
    setRetrying(true);
    setError(null);
    try {
      await retry();
      setState(await load());
    } catch (cause) {
      setError(cause instanceof Error && cause.message ? cause.message : "The proof couldn't be started.");
    } finally {
      setRetrying(false);
    }
  };

  // While the parent reads the book, only its current proof matters; later, every proof is part of the record.
  const shown = state?.canRequest ? state.proofs.filter((proof) => proof.current) : (state?.proofs ?? []);

  return (
    <section
      className={embedded ? "flex min-w-0 flex-col gap-3" : "flex flex-col gap-3 rounded-md border p-4"}
      aria-label="PDF proofs"
      data-testid="proofs"
    >
      {!embedded && (
        <div>
          <h2 className="font-medium">Print proof</h2>
          <p className="text-sm text-muted-foreground">
            A print-ready PDF of the whole book with the characters as shown, with bleed. Download it and check every
            page, then approve it for print.
          </p>
        </div>
      )}
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      {/* Laid out like a proof's row (a line, then a row of actions), so the page doesn't move when the list loads
          or the proof arrives while the parent reads. */}
      {(!state || shown.length === 0) && (
        <div className="flex flex-col gap-2 py-2 text-sm text-muted-foreground">
          <span>{!state ? "\u00a0" : state.canRequest ? "Making your proof…" : "No proofs yet."}</span>
          <span className="min-h-8" />
        </div>
      )}
      {state && shown.length > 0 && (
        <ul className="flex flex-col divide-y text-sm">
          {shown.map((proof) => (
            <li
              key={proof.id}
              className="flex flex-col gap-2 py-2"
              data-testid="proof"
              data-proof-id={proof.id}
              data-status={proof.status}
              data-approved={proof.approvedAt ? "true" : "false"}
            >
              <span className="flex min-w-0 flex-col">
                <span>
                  {proof.castNames.join(" & ")} · {new Date(proof.createdAt).toLocaleString()}
                </span>
                {proof.approvedAt && (
                  <span className="font-medium text-emerald-700" data-testid="proof-approval">
                    ✓ Approved for print by {proof.approvedBy ?? "a former member"} on{" "}
                    {new Date(proof.approvedAt).toLocaleString()}
                  </span>
                )}
              </span>
              <span className="flex min-h-8 flex-wrap items-center gap-3">
                {proof.status === "ready" ? (
                  <>
                    <a className="font-medium underline" href={`/api/files/${proof.objectKey}`} download>
                      Download PDF ({proof.pageCount} pages, {formatBytes(proof.bytes ?? 0)})
                    </a>
                    {state.canRequest &&
                      (approveBlocked ? (
                        <span className="text-muted-foreground">{approveBlocked}</span>
                      ) : (
                        <Button
                          size="sm"
                          onClick={() => void approveProof(proof.id)}
                          disabled={!hydrated || approving !== null}
                        >
                          {approving === proof.id ? "Sending…" : "Approve and send for review"}
                        </Button>
                      ))}
                  </>
                ) : proof.status === "rendering" ? (
                  <span className="text-muted-foreground">Making the PDF…</span>
                ) : (
                  <>
                    <span className="text-destructive">We couldn't make this proof.</span>
                    {state.canRequest && (
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => void retryProof()}
                        disabled={!hydrated || retrying}
                      >
                        {retrying ? "Starting…" : "Try again"}
                      </Button>
                    )}
                  </>
                )}
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
