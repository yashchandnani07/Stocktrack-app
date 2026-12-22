"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import BusinessSwitcher from "@/components/BusinessSwitcher";
import { Card, EmptyState } from "@/components/ui";
import { presetRange, type ReportPreset } from "@/components/stock/dateRange";
import { formatINR, formatQty } from "@/lib/format";
import { isLowStock, itemStockSummary, summaryForRange, useStore } from "@/lib/store";
import { ENTRY_TYPE_LABEL, type EntryType } from "@/lib/types";

const PRESETS: { id: ReportPreset; label: string }[] = [
  { id: "today", label: "Today" },
  { id: "last7", label: "Last 7 days" },
  { id: "thisMonth", label: "This month" },
  { id: "lastMonth", label: "Last month" },
];

const ENTRY_TYPES: EntryType[] = ["purchase", "store_in", "sale", "store_out"];

function BackHeader({ subtitle }: { subtitle?: string }) {
  return (
    <header className="px-4 pt-5">
      <Link
        href="/"
        className="inline-flex items-center gap-1 min-h-[44px] -ml-1 px-1 text-[15px] font-bold text-accent active:opacity-70"
      >
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
          <path d="M14.5 5.5L8 12l6.5 6.5" />
        </svg>
        Stock
      </Link>
      <h1 className="text-[32px] leading-9 font-normal text-ink mt-1">Reports</h1>
      {subtitle && <p className="text-sm text-muted mt-0.5">{subtitle}</p>}
    </header>
  );
}

const thClass =
  "px-1.5 py-2.5 text-[11px] font-semibold uppercase tracking-wide text-faint whitespace-nowrap";
const tdClass = "px-1.5 py-3 text-[13px] text-ink break-words";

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
      purchase: 0,
      store_in: 0,
      sale: 0,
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

  /** Current (all-time) stock per item, valued at purchase price. */
  const itemRows = useMemo(() => {
    return state.items
      .filter((i) => i.businessId === businessId)
      .map((item) => {
        const s = itemStockSummary(state, item.id);
        return {
          item,
          ...s,
          value: s.available * item.purchasePrice,
        };
      })
      .sort(
        (a, b) =>
          b.available - a.available || a.item.name.localeCompare(b.item.name)
      );
  }, [state, businessId]);

  const lowCount = itemRows.filter((r) => isLowStock(r.item, r.available)).length;
  const outCount = itemRows.filter((r) => r.available <= 0).length;

  const totalStockValue = itemRows.reduce((sum, r) => sum + r.value, 0);
  const totalAvailable = itemRows.reduce((sum, r) => sum + r.available, 0);

  const categoryRows = useMemo(() => {
    const map = new Map<
      string,
      { key: string; name: string; itemCount: number; available: number; value: number }
    >();
    for (const row of itemRows) {
      const key = row.item.categoryId ?? "__none__";
      const name = categoryName(row.item.categoryId);
      const agg = map.get(key) ?? {
        key,
        name,
        itemCount: 0,
        available: 0,
        value: 0,
      };
      agg.itemCount += 1;
      agg.available += row.available;
      agg.value += row.value;
      map.set(key, agg);
    }
    return [...map.values()].sort((a, b) => b.value - a.value);
  }, [itemRows, categoryName]);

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
                className={`min-h-[44px] px-1 rounded-full text-[13px] font-semibold whitespace-nowrap border transition-colors ${
                  preset === p.id
                    ? "bg-white text-black border-white"
                    : "bg-card text-muted border-line active:bg-paper"
                }`}
              >
                {p.label}
              </button>
            ))}
          </div>
          <p className="text-[13px] font-semibold text-muted">{range.label}</p>
        </section>

        {/* Totals for the selected range */}
        <section>
          <h2 className="text-[16px] font-bold text-ink mb-2">
            Summary for this period
          </h2>
          <Card className="p-4">
            <div className="grid grid-cols-3 gap-3">
              <div className="min-w-0">
                <p className="text-[11px] font-semibold uppercase tracking-wide text-faint whitespace-nowrap">
                  Sales
                </p>
                <p className="font-serif text-[24px] leading-7 font-normal text-ink mt-1 break-words">
                  {formatINR(summary.totalSales)}
                </p>
              </div>
              <div className="min-w-0">
                <p className="text-[11px] font-semibold uppercase tracking-wide text-faint whitespace-nowrap">
                  Purchase
                </p>
                <p className="font-serif text-[24px] leading-7 font-normal text-ink mt-1 break-words">
                  {formatINR(summary.totalPurchase)}
                </p>
              </div>
              <div className="min-w-0">
                <p className="text-[11px] font-semibold uppercase tracking-wide text-faint whitespace-nowrap">
                  Profit
                </p>
                <p
                  className={`font-serif text-[24px] leading-7 font-normal mt-1 break-words ${
                    summary.totalProfit < 0 ? "text-danger" : "text-accent"
                  }`}
                >
                  {formatINR(summary.totalProfit)}
                </p>
              </div>
            </div>

            <div className="grid grid-cols-4 gap-3 mt-4 pt-4 border-t border-line">
              {ENTRY_TYPES.map((t) => (
                <div key={t} className="min-w-0">
                  <p className="text-[11px] font-semibold uppercase tracking-wide text-faint whitespace-nowrap">
                    {ENTRY_TYPE_LABEL[t]}
                  </p>
                  <p className="font-serif text-[22px] font-normal text-ink mt-0.5">
                    {formatQty(entryCounts[t])}
                    <span className="text-[12px] font-semibold text-muted">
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
          <h2 className="text-[16px] font-bold text-ink">Stock by item</h2>
          <p className="text-[13px] text-muted mt-0.5 mb-2">
            Current stock, valued at purchase price.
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
                    <col style={{ width: "36%" }} />
                    <col style={{ width: "13%" }} />
                    <col style={{ width: "13%" }} />
                    <col style={{ width: "15%" }} />
                    <col style={{ width: "23%" }} />
                  </colgroup>
                  <thead>
                    <tr className="border-b border-line text-left">
                      <th className={`${thClass} pl-3`}>Item</th>
                      <th className={`${thClass} text-right`}>In</th>
                      <th className={`${thClass} text-right`}>Out</th>
                      <th className={`${thClass} text-right`}>Avail.</th>
                      <th className={`${thClass} text-right pr-3`}>Value</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line">
                    {itemRows.map((row) => (
                      <tr key={row.item.id}>
                        <td className={`${tdClass} whitespace-normal break-words pl-3`}>
                          <span className="font-semibold">{row.item.name}</span>
                          <span className="block text-[12px] text-muted">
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
                          className={`${tdClass} text-right font-bold ${
                            row.available <= 0 ? "text-danger" : ""
                          }`}
                        >
                          {formatQty(row.available)}
                        </td>
                        <td className={`${tdClass} text-right font-semibold whitespace-normal break-words pr-3`}>
                          {formatINR(row.value)}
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
                      <td className={`${tdClass} text-right font-bold`}>
                        {formatQty(totalAvailable)}
                      </td>
                      <td className={`${tdClass} text-right font-bold text-accent whitespace-normal break-words pr-3`}>
                        {formatINR(totalStockValue)}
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
          <h2 className="text-[16px] font-bold text-ink">Stock by category</h2>
          <p className="text-[13px] text-muted mt-0.5 mb-2">
            Current stock, valued at purchase price.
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
                    <col style={{ width: "38%" }} />
                    <col style={{ width: "16%" }} />
                    <col style={{ width: "18%" }} />
                    <col style={{ width: "28%" }} />
                  </colgroup>
                  <thead>
                    <tr className="border-b border-line text-left">
                      <th className={`${thClass} pl-3`}>Category</th>
                      <th className={`${thClass} text-right`}>Items</th>
                      <th className={`${thClass} text-right`}>Avail.</th>
                      <th className={`${thClass} text-right pr-3`}>Value</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line">
                    {categoryRows.map((row) => (
                      <tr key={row.key}>
                        <td className={`${tdClass} font-semibold whitespace-normal break-words pl-3`}>{row.name}</td>
                        <td className={`${tdClass} text-right`}>
                          {formatQty(row.itemCount)}
                        </td>
                        <td className={`${tdClass} text-right font-bold`}>
                          {formatQty(row.available)}
                        </td>
                        <td className={`${tdClass} text-right font-semibold whitespace-normal break-words pr-3`}>
                          {formatINR(row.value)}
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
                      <td className={`${tdClass} text-right font-bold`}>
                        {formatQty(totalAvailable)}
                      </td>
                      <td className={`${tdClass} text-right font-bold text-accent whitespace-normal break-words pr-3`}>
                        {formatINR(totalStockValue)}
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
