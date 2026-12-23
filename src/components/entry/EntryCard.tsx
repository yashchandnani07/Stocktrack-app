"use client";

import Link from "next/link";
import { Card } from "@/components/ui";
import { formatDateTime, formatQty } from "@/lib/format";
import { entryQtyTotal } from "@/lib/store";
import { ENTRY_TYPE_LABEL, type Entry } from "@/lib/types";
import { TYPE_BADGE_CLASS, type ResolvedLine } from "./shared";

export default function EntryCard({
  entry,
  businessName,
  partyName,
  lines,
}: {
  entry: Entry;
  businessName: string;
  partyName: string | null;
  lines: ResolvedLine[];
}) {
  return (
    <Card className="overflow-hidden">
      <Link href={`/entry/${entry.id}`} className="block p-4 active:bg-paper">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="text-[length:calc(15px_*_var(--st-font-scale,1))] font-bold text-ink">
              {ENTRY_TYPE_LABEL[entry.type]} · {entry.number}
            </p>
            <p className="text-[length:calc(13px_*_var(--st-font-scale,1))] text-muted mt-0.5">
              {businessName} · {formatDateTime(entry.date)}
            </p>
            <p className="text-[length:calc(13px_*_var(--st-font-scale,1))] text-muted">
              Added by {entry.addedBy}
              {partyName ? ` · ${partyName}` : ""}
            </p>
          </div>
          <span
            className={`shrink-0 px-2.5 py-1 rounded-full text-[length:calc(11px_*_var(--st-font-scale,1))] font-bold ${TYPE_BADGE_CLASS[entry.type]}`}
          >
            {ENTRY_TYPE_LABEL[entry.type]}
          </span>
        </div>

        <div className="mt-3 pt-3 border-t border-line space-y-1.5">
          {lines.map((line, i) => (
            <div
              key={`${line.itemId}-${i}`}
              className="flex items-baseline justify-between gap-3 text-sm"
            >
              <span className="text-ink min-w-0 truncate">{line.name}</span>
              <span className="shrink-0 text-muted tabular-nums">
                {formatQty(line.qty)} {line.unit}
              </span>
            </div>
          ))}
        </div>

        <div className="mt-3 pt-2.5 border-t border-line flex items-baseline justify-between">
          <span className="text-[length:calc(13px_*_var(--st-font-scale,1))] font-semibold text-muted">Total qty</span>
          <span className="text-[length:calc(15px_*_var(--st-font-scale,1))] font-bold text-ink tabular-nums">
            {formatQty(entryQtyTotal(entry))}
          </span>
        </div>
      </Link>

      {entry.type === "store_out" && (
        <Link
          href={`/entry/${entry.id}?slip=1`}
          className="flex items-center justify-between min-h-[44px] px-4 border-t border-line text-sm font-semibold text-accent active:bg-accent-soft"
        >
          View entry slip
          <svg
            width="16"
            height="16"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.2"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d="M9 5l7 7-7 7" />
          </svg>
        </Link>
      )}
    </Card>
  );
}
