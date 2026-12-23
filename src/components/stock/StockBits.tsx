"use client";

import Link from "next/link";
import { formatDate, formatQty } from "@/lib/format";
import type { Item } from "@/lib/types";
import { isLowStock, type ItemStockSummary } from "@/lib/store";

/** Big Stock In (green) / Stock Out (red) pair, used by owner and staff. */
export function BigStockActions({ tall = false }: { tall?: boolean }) {
  const h = tall ? "min-h-[76px]" : "min-h-[60px]";
  return (
    <div className="grid grid-cols-2 gap-3">
      <Link
        href="/entry/new?type=store_in"
        className={`${h} rounded-card bg-accent text-onaccent flex items-center justify-center gap-2 text-[length:calc(17px_*_var(--st-font-scale,1))] font-bold active:bg-accent-dark`}
      >
        <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
          <path d="M12 4v13M6 11l6 6 6-6" />
          <path d="M4 21h16" />
        </svg>
        Stock In
      </Link>
      <Link
        href="/entry/new?type=store_out"
        className={`${h} rounded-card bg-out text-white flex items-center justify-center gap-2 text-[length:calc(17px_*_var(--st-font-scale,1))] font-bold active:opacity-90`}
      >
        <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
          <path d="M12 20V7M6 13l6-6 6 6" />
          <path d="M4 3h16" />
        </svg>
        Stock Out
      </Link>
    </div>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0">
      <p className="text-[length:calc(11px_*_var(--st-font-scale,1))] font-semibold uppercase tracking-wide text-faint whitespace-nowrap">
        {label}
      </p>
      <p className="font-serif text-[length:calc(19px_*_var(--st-font-scale,1))] font-normal text-ink mt-0.5 truncate">{value}</p>
    </div>
  );
}

export function ItemCard({
  item,
  categoryName,
  summary,
  lastUpdated,
}: {
  item: Item;
  categoryName: string | null;
  summary: ItemStockSummary;
  lastUpdated: string | null;
}) {
  const out = summary.available <= 0;
  const low = isLowStock(item, summary.available);
  const meta = [categoryName, item.barcode ? `Barcode ${item.barcode}` : null]
    .filter(Boolean)
    .join(" · ");

  return (
    <Link
      href={`/items/${item.id}?from=stock`}
      aria-label={`${item.name} stock details`}
      className="block bg-card border border-line rounded-card shadow-card p-4 active:bg-paper"
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-[length:calc(17px_*_var(--st-font-scale,1))] font-semibold text-ink leading-snug break-words">
            {item.name}
          </p>
          {meta && <p className="text-[length:calc(13px_*_var(--st-font-scale,1))] text-muted mt-0.5">{meta}</p>}
          {(out || low) && (
            <span
              className={`mt-1.5 inline-flex items-center min-h-[24px] px-2.5 rounded-full text-xs font-bold ${
                out ? "bg-danger-soft text-danger" : "bg-amber-soft text-amber"
              }`}
            >
              {out ? "Out" : "Low"}
            </span>
          )}
          {lastUpdated && (
            <p className="text-[length:calc(12px_*_var(--st-font-scale,1))] text-faint mt-0.5">
              Updated {formatDate(lastUpdated)}
            </p>
          )}
        </div>
        <div className="shrink-0 text-right">
          <p
            className={`font-serif text-[length:calc(32px_*_var(--st-font-scale,1))] leading-9 font-normal ${
              out ? "text-danger" : low ? "text-amber" : "text-ink"
            }`}
          >
            {formatQty(summary.available)}
          </p>
          <p className="text-[length:calc(12px_*_var(--st-font-scale,1))] font-semibold text-muted">
            {out
              ? "Out of stock"
              : low
                ? `Available · ${item.unit} · low`
                : `Available · ${item.unit}`}
          </p>
        </div>
      </div>

      <div className="grid grid-cols-3 gap-3 mt-4 pt-3 border-t border-line">
        <Stat label="Stock In" value={formatQty(summary.totalIn)} />
        <Stat label="Stock Out" value={formatQty(summary.totalOut)} />
        <Stat label="Opening" value={formatQty(summary.opening)} />
      </div>
    </Link>
  );
}
