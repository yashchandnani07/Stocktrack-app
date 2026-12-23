"use client";

import { formatQty } from "@/lib/format";
import { differenceLabel } from "@/lib/transferCheck";
import type { EntryCheckLine } from "@/lib/types";

/**
 * Red "Not matching" section: every product whose received quantity
 * does not match what was sent, with sent vs received in plain
 * words — "Product A — Sent 12 Piece, Received 10 Piece, Short
 * by 2". Shown live on the checker as quantities are entered, on
 * the submitted result, and in the entry check detail. Renders
 * nothing when everything matches. Danger tokens only, so it is
 * unmissable in all 5 themes; text scales with the font setting.
 */
export default function NotMatching({
  lines,
}: {
  lines: EntryCheckLine[];
}) {
  const bad = lines.filter((l) => l.diff !== 0);
  if (bad.length === 0) return null;
  return (
    <section
      aria-label="Not matching"
      className="mt-4 rounded-card border border-danger/50 bg-danger-soft p-4"
    >
      <h2 className="flex items-center gap-2 text-[length:calc(16px_*_var(--st-font-scale,1))] font-bold text-danger">
        <svg
          width="18"
          height="18"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.6"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M12 4L2.5 20h19L12 4z" />
          <path d="M12 10v4.5" />
          <circle cx="12" cy="17.2" r="0.4" fill="currentColor" />
        </svg>
        Not matching ({bad.length})
      </h2>
      <ul className="mt-2 space-y-2">
        {bad.map((line) => (
          <li
            key={line.itemId}
            className="text-[length:calc(14px_*_var(--st-font-scale,1))] leading-snug"
          >
            <span className="font-bold text-ink">{line.name}</span>
            <span className="font-semibold text-danger">
              {" — "}Sent {formatQty(line.sentQty)} {line.unit}, Received{" "}
              {formatQty(line.receivedQty)} {line.unit},{" "}
              {differenceLabel(line)}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}
