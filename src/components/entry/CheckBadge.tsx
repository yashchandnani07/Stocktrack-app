"use client";

import Link from "next/link";
import { checkSummaryText, differencesText } from "@/lib/transferCheck";
import type { EntryCheckSummary } from "@/lib/types";

/**
 * Transfer-check status for a Stock Out entry:
 * "Not checked" / "Checked by <name> ✓" (matched) /
 * "Checked by <name> ⚠ · Short by 2" (mismatch, red).
 * Theme tokens only, so it works in all 5 themes; text scales with
 * the font-size setting like the rest of the app.
 */
export function CheckStatusIcon({ matched }: { matched: boolean }) {
  return matched ? (
    <svg
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="3.2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className="shrink-0"
    >
      <path d="M4 12.5l5 5L20 6.5" />
    </svg>
  ) : (
    <svg
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className="shrink-0"
    >
      <path d="M12 4L2.5 20h19L12 4z" />
      <path d="M12 10v4.5" />
      <circle cx="12" cy="17.2" r="0.4" fill="currentColor" />
    </svg>
  );
}

export default function CheckBadge({
  check,
  showDifferences = false,
}: {
  check: EntryCheckSummary | null | undefined;
  /** Also list which items are short/extra (entry cards, detail). */
  showDifferences?: boolean;
}) {
  if (!check) {
    return (
      <span className="inline-flex max-w-full flex-wrap items-center gap-1.5 rounded-full bg-paper border border-line px-2.5 py-1 text-[length:calc(12px_*_var(--st-font-scale,1))] font-bold text-muted">
        <span aria-hidden="true" className="h-2 w-2 rounded-full bg-faint" />
        Not checked
      </span>
    );
  }

  const matched = check.status === "matched";
  return (
    <span className="inline-flex flex-col items-start gap-0.5">
      <span
        className={`inline-flex max-w-full flex-wrap items-center gap-1.5 rounded-full px-2.5 py-1 text-[length:calc(12px_*_var(--st-font-scale,1))] font-bold [overflow-wrap:anywhere] ${
          matched ? "bg-accent-soft text-accent" : "bg-danger-soft text-danger"
        }`}
      >
        <CheckStatusIcon matched={matched} />
        Checked by {check.checkedBy}
        {!matched && checkSummaryText(check)
          ? ` · ${checkSummaryText(check)}`
          : ""}
      </span>
      {showDifferences && !matched && check.differences.length > 0 && (
        <span className="text-[length:calc(12px_*_var(--st-font-scale,1))] font-medium text-danger">
          {differencesText(check.differences)}
        </span>
      )}
    </span>
  );
}

/**
 * The check action where a Check button appears (entries list, entry
 * view): unchecked entries keep the big Check button; once checked
 * it is REPLACED by a tappable "Checked by <name> ✓/⚠" that opens
 * the check detail (with the re-check option). `href` lets the
 * entry detail point it at the checker (re-check) instead.
 */
export function CheckAction({
  entryId,
  entryNumber,
  check,
  href,
}: {
  entryId: string;
  entryNumber: string;
  check: EntryCheckSummary | null | undefined;
  href?: string;
}) {
  if (!check) {
    return (
      <Link
        href={href ?? `/entry/${entryId}/check`}
        aria-label={`Check received goods for ${entryNumber}`}
        className="inline-flex min-h-[48px] shrink-0 items-center gap-1.5 rounded-full bg-ink px-5 text-[length:calc(14px_*_var(--st-font-scale,1))] font-bold text-paper active:opacity-90"
      >
        <svg
          width="16"
          height="16"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.6"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M4 12.5l5 5L20 6.5" />
        </svg>
        Check
      </Link>
    );
  }
  const matched = check.status === "matched";
  return (
    <Link
      href={href ?? `/entry/${entryId}?check=1`}
      aria-label={`Checked by ${check.checkedBy}, ${matched ? "matched" : "mismatch"}. View check detail for ${entryNumber}`}
      className={`inline-flex min-h-[48px] max-w-full flex-wrap items-center justify-center gap-1.5 rounded-full border px-4 py-1.5 text-center text-[length:calc(14px_*_var(--st-font-scale,1))] font-bold [overflow-wrap:anywhere] active:opacity-80 ${
        matched
          ? "border-accent/40 bg-accent-soft text-accent"
          : "border-danger/50 bg-danger-soft text-danger"
      }`}
    >
      <CheckStatusIcon matched={matched} />
      Checked by {check.checkedBy}
      {!matched && checkSummaryText(check)
        ? ` · ${checkSummaryText(check)}`
        : ""}
    </Link>
  );
}
