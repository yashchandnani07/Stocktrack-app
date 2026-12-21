"use client";

import Link from "next/link";
import { Card } from "@/components/ui";
import { formatDateTime, formatINR, formatQty } from "@/lib/format";
import { entryTotal } from "@/lib/store";
import { ENTRY_TYPE_LABEL, type Entry } from "@/lib/types";
import { TYPE_BADGE_CLASS, type ResolvedLine } from "./shared";

export default function EntryCard({
  entry,
  businessName,
  partyName,
  lines,
  showMoney,
}: {
  entry: Entry;
  businessName: string;
  partyName: string | null;
  lines: ResolvedLine[];
  /** Owner only. Staff never see rates or totals. */
  showMoney: boolean;
}) {
  return (
    <Card className="overflow-hidden">
      <Link href={`/entry/${entry.id}`} className="block p-4 active:bg-paper">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="text-[15px] font-bold text-ink">
              {ENTRY_TYPE_LABEL[entry.type]} · {entry.number}
            </p>
            <p className="text-[13px] text-muted mt-0.5">
              {businessName} · {formatDateTime(entry.date)}
            </p>
            <p className="text-[13px] text-muted">
              Added by {entry.addedBy}
              {partyName ? ` · ${partyName}` : ""}
            </p>
          </div>
          <span
            className={`shrink-0 px-2.5 py-1 rounded-full text-[11px] font-bold ${TYPE_BADGE_CLASS[entry.type]}`}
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
                {showMoney && (
                  <>
                    {" × "}
                    {formatINR(line.rate)}
                    <span className="text-ink font-semibold">
                      {"  "}
                      {formatINR(line.qty * line.rate)}
                    </span>
                  </>
                )}
              </span>
            </div>
          ))}
        </div>

        {showMoney && (
          <div className="mt-3 pt-2.5 border-t border-line flex items-baseline justify-between">
            <span className="text-[13px] font-semibold text-muted">Total</span>
            <span className="text-[15px] font-bold text-ink tabular-nums">
              {formatINR(entryTotal(entry))}
            </span>
          </div>
        )}
      </Link>

      {entry.type === "store_out" && (
        <Link
          href={`/entry/${entry.id}?voucher=1`}
          className="flex items-center justify-between min-h-[44px] px-4 border-t border-line text-sm font-semibold text-accent active:bg-accent-soft"
        >
          View Stock Issue Voucher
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
