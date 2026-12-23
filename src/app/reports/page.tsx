"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import BusinessSwitcher from "@/components/BusinessSwitcher";
import { Card, EmptyState } from "@/components/ui";
import { presetRange, type ReportPreset } from "@/components/stock/dateRange";
import { formatQty } from "@/lib/format";
import { isLowStock, itemStockSummary, summaryForRange, useStore } from "@/lib/store";
import { ENTRY_TYPE_LABEL, type EntryType } from "@/lib/types";

const PRESETS: { id: ReportPreset; label: string }[] = [
  { id: "today", label: "Today" },
  { id: "thisWeek", label: "This week" },
  { id: "thisMonth", label: "This month" },
  { id: "lastMonth", label: "Last month" },
];

const ENTRY_TYPES: EntryType[] = ["store_in", "store_out"];

function BackHeader({ subtitle }: { subtitle?: string }) {
  return (
    <header className="px-4 pt-5">
      <Link
        href="/"
        className="inline-flex items-center gap-1 min-h-[44px] -ml-1 px-1 text-[length:calc(15px_*_var(--st-font-scale,1))] font-bold text-accent active:opacity-70"
      >
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
          <path d="M14.5 5.5L8 12l6.5 6.5" />
        </svg>
        Stock
      </Link>
      <h1 className="text-[length:calc(32px_*_var(--st-font-scale,1))] leading-9 font-normal text-ink mt-1">Reports</h1>
      {subtitle && <p className="text-sm text-muted mt-0.5">{subtitle}</p>}
    </header>
  );
}

const thClass =
  "px-1.5 py-2.5 text-[length:calc(11px_*_var(--st-font-scale,1))] font-semibold uppercase tracking-wide text-faint whitespace-nowrap";
const tdClass = "px-1.5 py-3 text-[length:calc(13px_*_var(--st-font-scale,1))] text-ink break-words";

export default function ReportsPage() {
  const { state, permissions, currentBusiness, hydrated } = useStore();
  const [preset, setPreset] = useState<ReportPreset>("today");

  const businessId = state.currentBusinessId;
  const range = useMemo(() => presetRange(preset), [preset]);
  const summary = useMemo(
    () => summaryForRange(state, businessId, range.from, range.to),
    [state, businessId, range]
  );

  const entryCounts = useMemo(() => {
    const counts: Record<EntryType, number> = {
      store_in: 0,
      store_out: 0,
    };
    for (const e of state.entries) {
      if (e.businessId !== businessId) continue;
      const d = new Date(e.date);
      if (d >= range.from && d <= range.to) counts[e.type] += 1;
    }
    return counts;
  }, [state.entries, businessId, range]);

  const categoryName = useMemo(() => {
    const map = new Map(
      state.categories
        .filter((c) => c.businessId === businessId)
        .map((c) => [c.id, c.name])
    );
    return (id: string | null) => (id ? map.get(id) ?? "No category" : "No category");
  }, [state.categories, businessId]);

  /** Current (all-time) stock quantity per item. */
  const itemRows = useMemo(() => {
    return state.items
      .filter((i) => i.businessId === businessId)
      .map((item) => {
        const s = itemStockSummary(state, item.id);
        return {
          item,
          ...s,
        };
      })
      .sort(
        (a, b) =>
          b.available - a.available || a.item.name.localeCompare(b.item.name)
      );
  }, [state, businessId]);

  const totalAvailable = itemRows.reduce((sum, r) => sum + r.available, 0);
  const lowCount = itemRows.filter((r) => isLowStock(r.item, r.available)).length;
  const outCount = itemRows.filter((r) => r.available <= 0).length;

  /** Current stock quantity by category. */
  const categoryRows = useMemo(() => {
    const map = new Map<
      string,
      { key: string; name: string; itemCount: number; available: number }
    >();
    for (const row of itemRows) {
      const key = row.item.categoryId ?? "__none__";
      const name = categoryName(row.item.categoryId);
      const agg = map.get(key) ?? {
        key,
        name,
        itemCount: 0,
        available: 0,
      };
      agg.itemCount += 1;
      agg.available += row.available;
      map.set(key, agg);
    }
    return [...map.values()].sort((a, b) => b.available - a.available);
  }, [itemRows, categoryName]);

  /** Quantity movement by category for the selected period. */
  const categoryMovement = useMemo(() => {
    const itemCategory = new Map(
      state.items
        .filter((i) => i.businessId === businessId)
        .map((i) => [i.id, i.categoryId])
    );
    const map = new Map<
      string,
      { key: string; name: string; qtyIn: number; qtyOut: number }
    >();
    for (const e of state.entries) {
      if (e.businessId !== businessId) continue;
      const d = new Date(e.date);
      if (d < range.from || d > range.to) continue;
      for (const line of e.lines) {
        const categoryId = itemCategory.get(line.itemId) ?? null;
        const key = categoryId ?? "__none__";
        const agg = map.get(key) ?? {
          key,
          name: categoryName(categoryId),
          qtyIn: 0,
          qtyOut: 0,
        };
        if (e.type === "store_in") agg.qtyIn += line.qty;
        else agg.qtyOut += line.qty;
        map.set(key, agg);
      }
    }
    return [...map.values()].sort(
      (a, b) => b.qtyIn + b.qtyOut - (a.qtyIn + a.qtyOut)
    );
  }, [state.entries, state.items, businessId, range, categoryName]);

  if (!hydrated) {
    return <div className="px-4 pt-10 text-muted">Loading…</div>;
  }

  if (!permissions.canViewInventory) {
    return (
      <div>
        <BackHeader />
        <div className="px-4 mt-6">
          <Card>
            <EmptyState
              title="Reports are available to the owner only."
              message="You can add Stock In and Stock Out entries from the Stock tab."
            />
          </Card>
        </div>
      </div>
    );
  }

  return (
    <div>
      <BackHeader subtitle={`Detailed summary · ${currentBusiness.name}`} />

      <div className="px-4 mt-4 space-y-6">
        <BusinessSwitcher />

        {(lowCount > 0 || outCount > 0) && (
          <Link
            href={lowCount > 0 ? "/?filter=low" : "/?filter=out"}
            className="flex items-center justify-between min-h-[44px] text-sm font-semibold text-muted active:opacity-70"
          >
            <span>
              {[
                lowCount > 0
                  ? `${lowCount} ${lowCount === 1 ? "item" : "items"} low on stock`
                  : null,
                outCount > 0 ? `${outCount} out of stock` : null,
              ]
                .filter(Boolean)
                .join(" · ")}
            </span>
            <span className="text-faint" aria-hidden>
              ›
            </span>
          </Link>
        )}

        {/* Range presets */}
        <section className="space-y-2">
          <div className="grid grid-cols-4 gap-1.5">
            {PRESETS.map((p) => (
              <button
                key={p.id}
                onClick={() => setPreset(p.id)}
                className={`min-h-[44px] px-1 rounded-full text-[length:calc(13px_*_var(--st-font-scale,1))] font-semibold whitespace-nowrap border transition-colors ${
                  preset === p.id
                    ? "bg-ink text-paper border-ink"
                    : "bg-card text-muted border-line active:bg-paper"
                }`}
              >
                {p.label}
              </button>
            ))}
          </div>
          <p className="text-[length:calc(13px_*_var(--st-font-scale,1))] font-semibold text-muted">{range.label}</p>
        </section>

        {/* Totals for the selected range */}
        <section>
          <h2 className="text-[length:calc(16px_*_var(--st-font-scale,1))] font-bold text-ink mb-2">
            Summary for this period
          </h2>
          <Card className="p-4">
            <div className="grid grid-cols-3 gap-3">
              <div className="min-w-0">
                <p className="text-[length:calc(11px_*_var(--st-font-scale,1))] font-semibold uppercase tracking-wide text-faint whitespace-nowrap">
                  Stock In qty
                </p>
                <p className="font-serif text-[length:calc(24px_*_var(--st-font-scale,1))] leading-7 font-normal text-ink mt-1 break-words">
                  {formatQty(summary.qtyIn)}
                </p>
              </div>
              <div className="min-w-0">
                <p className="text-[length:calc(11px_*_var(--st-font-scale,1))] font-semibold uppercase tracking-wide text-faint whitespace-nowrap">
                  Stock Out qty
                </p>
                <p className="font-serif text-[length:calc(24px_*_var(--st-font-scale,1))] leading-7 font-normal text-ink mt-1 break-words">
                  {formatQty(summary.qtyOut)}
                </p>
              </div>
              <div className="min-w-0">
                <p className="text-[length:calc(11px_*_var(--st-font-scale,1))] font-semibold uppercase tracking-wide text-faint whitespace-nowrap">
                  Net qty
                </p>
                <p
                  className={`font-serif text-[length:calc(24px_*_var(--st-font-scale,1))] leading-7 font-normal mt-1 break-words ${
                    summary.netQty < 0 ? "text-danger" : "text-accent"
                  }`}
                >
                  {summary.netQty > 0 ? "+" : ""}
                  {formatQty(summary.netQty)}
                </p>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3 mt-4 pt-4 border-t border-line">
              {ENTRY_TYPES.map((t) => (
                <div key={t} className="min-w-0">
                  <p className="text-[length:calc(11px_*_var(--st-font-scale,1))] font-semibold uppercase tracking-wide text-faint whitespace-nowrap">
                    {ENTRY_TYPE_LABEL[t]}
                  </p>
                  <p className="font-serif text-[length:calc(22px_*_var(--st-font-scale,1))] font-normal text-ink mt-0.5">
                    {formatQty(entryCounts[t])}
                    <span className="text-[length:calc(12px_*_var(--st-font-scale,1))] font-semibold text-muted">
                      {" "}
                      {entryCounts[t] === 1 ? "entry" : "entries"}
                    </span>
                  </p>
                </div>
              ))}
            </div>
          </Card>
        </section>

        {/* Item-wise current stock */}
        <section>
          <h2 className="text-[length:calc(16px_*_var(--st-font-scale,1))] font-bold text-ink">Stock by item</h2>
          <p className="text-[length:calc(13px_*_var(--st-font-scale,1))] text-muted mt-0.5 mb-2">
            Current stock quantity, all time.
          </p>
          {itemRows.length === 0 ? (
            <Card>
              <EmptyState
                title="No items yet"
                message={`Add items in ${currentBusiness.name} to see stock here.`}
              />
            </Card>
          ) : (
            <Card className="overflow-hidden">
              <div>
                <table className="w-full table-fixed border-collapse">
                  <colgroup>
                    <col style={{ width: "52%" }} />
                    <col style={{ width: "16%" }} />
                    <col style={{ width: "16%" }} />
                    <col style={{ width: "16%" }} />
                  </colgroup>
                  <thead>
                    <tr className="border-b border-line text-left">
                      <th className={`${thClass} pl-3`}>Item</th>
                      <th className={`${thClass} text-right`}>In</th>
                      <th className={`${thClass} text-right`}>Out</th>
                      <th className={`${thClass} text-right pr-3`}>Avail.</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line">
                    {itemRows.map((row) => (
                      <tr key={row.item.id}>
                        <td className={`${tdClass} whitespace-normal break-words pl-3`}>
                          <span className="font-semibold">{row.item.name}</span>
                          <span className="block text-[length:calc(12px_*_var(--st-font-scale,1))] text-muted">
                            {categoryName(row.item.categoryId)} · {row.item.unit}
                          </span>
                        </td>
                        <td className={`${tdClass} text-right`}>
                          {formatQty(row.totalIn)}
                        </td>
                        <td className={`${tdClass} text-right`}>
                          {formatQty(row.totalOut)}
                        </td>
                        <td
                          className={`${tdClass} text-right font-bold pr-3 ${
                            row.available <= 0 ? "text-danger" : ""
                          }`}
                        >
                          {formatQty(row.available)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr className="border-t-2 border-line bg-paper">
                      <td className={`${tdClass} font-bold whitespace-normal break-words pl-3`}>
                        Total ({itemRows.length}{" "}
                        {itemRows.length === 1 ? "item" : "items"})
                      </td>
                      <td className={tdClass} />
                      <td className={tdClass} />
                      <td className={`${tdClass} text-right font-bold pr-3`}>
                        {formatQty(totalAvailable)}
                      </td>
                    </tr>
                  </tfoot>
                </table>
              </div>
            </Card>
          )}
        </section>

        {/* Category-wise current stock */}
        <section>
          <h2 className="text-[length:calc(16px_*_var(--st-font-scale,1))] font-bold text-ink">Stock by category</h2>
          <p className="text-[length:calc(13px_*_var(--st-font-scale,1))] text-muted mt-0.5 mb-2">
            Current stock quantity, all time.
          </p>
          {categoryRows.length === 0 ? (
            <Card>
              <EmptyState title="No categories yet" />
            </Card>
          ) : (
            <Card className="overflow-hidden">
              <div>
                <table className="w-full table-fixed border-collapse">
                  <colgroup>
                    <col style={{ width: "56%" }} />
                    <col style={{ width: "22%" }} />
                    <col style={{ width: "22%" }} />
                  </colgroup>
                  <thead>
                    <tr className="border-b border-line text-left">
                      <th className={`${thClass} pl-3`}>Category</th>
                      <th className={`${thClass} text-right`}>Items</th>
                      <th className={`${thClass} text-right pr-3`}>Avail.</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line">
                    {categoryRows.map((row) => (
                      <tr key={row.key}>
                        <td className={`${tdClass} font-semibold whitespace-normal break-words pl-3`}>{row.name}</td>
                        <td className={`${tdClass} text-right`}>
                          {formatQty(row.itemCount)}
                        </td>
                        <td className={`${tdClass} text-right font-bold pr-3`}>
                          {formatQty(row.available)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr className="border-t-2 border-line bg-paper">
                      <td className={`${tdClass} font-bold pl-3`}>Total</td>
                      <td className={`${tdClass} text-right font-bold`}>
                        {formatQty(itemRows.length)}
                      </td>
                      <td className={`${tdClass} text-right font-bold pr-3`}>
                        {formatQty(totalAvailable)}
                      </td>
                    </tr>
                  </tfoot>
                </table>
              </div>
            </Card>
          )}
        </section>

        {/* Quantity movement by category for the selected period */}
        <section>
          <h2 className="text-[length:calc(16px_*_var(--st-font-scale,1))] font-bold text-ink">
            Movement by category
          </h2>
          <p className="text-[length:calc(13px_*_var(--st-font-scale,1))] text-muted mt-0.5 mb-2">
            Quantity in and out for this period.
          </p>
          {categoryMovement.length === 0 ? (
            <Card>
              <EmptyState
                title="No movement in this period"
                message="Stock In and Stock Out quantities will show here."
              />
            </Card>
          ) : (
            <Card className="overflow-hidden">
              <div>
                <table className="w-full table-fixed border-collapse">
                  <colgroup>
                    <col style={{ width: "40%" }} />
                    <col style={{ width: "20%" }} />
                    <col style={{ width: "20%" }} />
                    <col style={{ width: "20%" }} />
                  </colgroup>
                  <thead>
                    <tr className="border-b border-line text-left">
                      <th className={`${thClass} pl-3`}>Category</th>
                      <th className={`${thClass} text-right`}>In qty</th>
                      <th className={`${thClass} text-right`}>Out qty</th>
                      <th className={`${thClass} text-right pr-3`}>Net</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line">
                    {categoryMovement.map((row) => {
                      const net = row.qtyIn - row.qtyOut;
                      return (
                        <tr key={row.key}>
                          <td className={`${tdClass} font-semibold whitespace-normal break-words pl-3`}>{row.name}</td>
                          <td className={`${tdClass} text-right`}>
                            {formatQty(row.qtyIn)}
                          </td>
                          <td className={`${tdClass} text-right`}>
                            {formatQty(row.qtyOut)}
                          </td>
                          <td
                            className={`${tdClass} text-right font-bold pr-3 ${
                              net < 0 ? "text-danger" : "text-accent"
                            }`}
                          >
                            {net > 0 ? "+" : ""}
                            {formatQty(net)}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                  <tfoot>
                    <tr className="border-t-2 border-line bg-paper">
                      <td className={`${tdClass} font-bold pl-3`}>Total</td>
                      <td className={`${tdClass} text-right font-bold`}>
                        {formatQty(summary.qtyIn)}
                      </td>
                      <td className={`${tdClass} text-right font-bold`}>
                        {formatQty(summary.qtyOut)}
                      </td>
                      <td
                        className={`${tdClass} text-right font-bold pr-3 ${
                          summary.netQty < 0 ? "text-danger" : "text-accent"
                        }`}
                      >
                        {summary.netQty > 0 ? "+" : ""}
                        {formatQty(summary.netQty)}
                      </td>
                    </tr>
                  </tfoot>
                </table>
              </div>
            </Card>
          )}
        </section>
      </div>
    </div>
  );
}
