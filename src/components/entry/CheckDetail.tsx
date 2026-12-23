"use client";

import { Card } from "@/components/ui";
import { formatDateTime, formatQty } from "@/lib/format";
import { differenceLabel } from "@/lib/transferCheck";
import type { EntryCheckDetail, EntryCheckSummary } from "@/lib/types";
import CheckBadge, { CheckAction, CheckStatusIcon } from "./CheckBadge";
import NotMatching from "./NotMatching";

/**
 * Transfer-check section on the Stock Out entry detail screen:
 * status badge, who checked last and when, the per-item
 * Sent / Received result, earlier checks (history), and the big
 * Check / Check again button. Owner and staff see the same detail;
 * it carries sent/received quantities only, never stock totals.
 */

function CheckLines({ check }: { check: EntryCheckDetail }) {
  return (
    <div className="mt-3 divide-y divide-line border-y border-line">
      {check.lines.map((line) => (
        <div
          key={line.itemId}
          className="flex items-center justify-between gap-3 py-2.5"
        >
          <span className="min-w-0">
            <span className="block truncate text-[length:calc(15px_*_var(--st-font-scale,1))] font-semibold text-ink">
              {line.name}
            </span>
            <span
              className={`flex items-center gap-1 text-[length:calc(13px_*_var(--st-font-scale,1))] font-semibold ${
                line.diff === 0 ? "text-accent" : "text-danger"
              }`}
            >
              <CheckStatusIcon matched={line.diff === 0} />
              {differenceLabel(line)}
            </span>
          </span>
          <span className="shrink-0 text-right text-[length:calc(13px_*_var(--st-font-scale,1))] text-muted tabular-nums">
            Sent{" "}
            <span className="font-bold text-ink">
              {formatQty(line.sentQty)}
            </span>
            {"  ·  "}Received{" "}
            <span className="font-bold text-ink">
              {formatQty(line.receivedQty)}
            </span>{" "}
            {line.unit}
          </span>
        </div>
      ))}
    </div>
  );
}

export default function CheckDetail({
  entryId,
  entryNumber,
  summary,
  latest,
  history,
  entryChangedSinceCheck,
  canCheck,
  loading = false,
  loadFailed = false,
}: {
  entryId: string;
  entryNumber: string;
  /** Latest summary from the store (instant paint, may be stale). */
  summary: EntryCheckSummary | null | undefined;
  /** Full latest check from the API, when loaded. */
  latest: EntryCheckDetail | null;
  /** Earlier checks, newest first, latest included when loaded. */
  history: EntryCheckDetail[];
  entryChangedSinceCheck: boolean;
  canCheck: boolean;
  /** Fresh check detail still loading: show a skeleton, never a
   *  half-painted mismatch (badge without its lines). */
  loading?: boolean;
  /** Fresh detail could not be loaded (offline): say so plainly. */
  loadFailed?: boolean;
}) {
  const shown = latest ?? summary ?? null;
  const earlier = latest ? history.slice(1) : [];

  return (
    <Card className="p-4 mt-4" >
      <div id="goods-check" className="scroll-mt-4" />
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-[length:calc(17px_*_var(--st-font-scale,1))] font-bold text-ink">
          Goods received check
        </h2>
        {!shown && !loading && <CheckBadge check={shown} />}
      </div>

      {shown ? (
        <p className="mt-2 text-[length:calc(13px_*_var(--st-font-scale,1))] text-muted">
          Last checked by{" "}
          <span className="font-semibold text-ink">{shown.checkedBy}</span> ·{" "}
          {formatDateTime(shown.checkedAt)}
        </p>
      ) : loading ? null : loadFailed ? null : (
        <p className="mt-2 text-[length:calc(14px_*_var(--st-font-scale,1))] text-muted">
          Nobody has checked the goods received for this entry yet.
        </p>
      )}

      {entryChangedSinceCheck && (
        <p className="mt-3 rounded-xl bg-amber-soft border border-amber/25 px-3.5 py-2.5 text-[length:calc(13px_*_var(--st-font-scale,1))] font-medium text-amber">
          This entry was changed after the last check. Please check again.
        </p>
      )}

      {loading && !latest && (
        <div aria-busy="true" className="mt-3">
          <p className="text-[length:calc(13px_*_var(--st-font-scale,1))] font-medium text-muted">
            Loading check details…
          </p>
          <div aria-hidden="true" className="mt-2 divide-y divide-line border-y border-line">
            {[0, 1].map((i) => (
              <div key={i} className="flex items-center justify-between gap-3 py-3">
                <span className="h-4 w-32 animate-pulse rounded bg-line" />
                <span className="h-4 w-24 animate-pulse rounded bg-line" />
              </div>
            ))}
          </div>
        </div>
      )}
      {loadFailed && !latest && (
        <p className="mt-3 text-[length:calc(13px_*_var(--st-font-scale,1))] font-medium text-muted">
          {shown
            ? "Showing the last known check status. Connect to internet to see the full check details."
            : "Could not load the check status. Connect to internet and reopen this entry."}
        </p>
      )}

      {latest && <CheckLines check={latest} />}
      {latest && <NotMatching lines={latest.lines} />}

      {earlier.length > 0 && (
        <details className="mt-3">
          <summary className="flex min-h-[44px] cursor-pointer items-center text-[length:calc(14px_*_var(--st-font-scale,1))] font-semibold text-accent">
            Earlier checks ({earlier.length})
          </summary>
          <div className="space-y-4 pb-1">
            {earlier.map((check) => (
              <div key={check.id}>
                <div className="flex flex-wrap items-center gap-2">
                  <CheckBadge check={check} />
                  <span className="text-[length:calc(13px_*_var(--st-font-scale,1))] text-muted">
                    {check.checkedBy} · {formatDateTime(check.checkedAt)}
                  </span>
                </div>
                <CheckLines check={check} />
                <NotMatching lines={check.lines} />
              </div>
            ))}
          </div>
        </details>
      )}

      {canCheck && (
        <div className="mt-4 flex flex-col items-stretch gap-2">
          {/* Unchecked: Check button. Checked: replaced by tappable
              "Checked by <name>", which opens the checker to
              re-check (latest check shown there). */}
          <CheckAction
            entryId={entryId}
            entryNumber={entryNumber}
            check={shown}
            href={`/entry/${entryId}/check`}
          />
          {shown && (
            <p className="text-center text-[length:calc(13px_*_var(--st-font-scale,1))] text-muted">
              Tap above to check again
            </p>
          )}
        </div>
      )}
    </Card>
  );
}
