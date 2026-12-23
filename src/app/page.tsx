"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import BusinessSwitcher from "@/components/BusinessSwitcher";
import CheckBadge, { CheckAction } from "@/components/entry/CheckBadge";
import { Card, Chip, EmptyState, SearchInput } from "@/components/ui";
import { BigStockActions, ItemCard } from "@/components/stock/StockBits";
import {
  periodFor,
  shiftAnchor,
  startOfDay,
  type RangeMode,
} from "@/components/stock/dateRange";
import { formatDateTime, formatQty, toDateInputValue } from "@/lib/format";
import {
  availableStock,
  isLowStock,
  itemStockSummary,
  summaryForRange,
  useStore,
} from "@/lib/store";
import { ENTRY_TYPE_LABEL } from "@/lib/types";
import FilterSortSheet, {
  FilterSortButton,
} from "@/components/items/FilterSortSheet";
import {
  DEFAULT_FILTER_SORT,
  applyFilterSort,
  loadFilterSort,
  saveFilterSort,
  type ItemFilterSort,
} from "@/lib/itemFilter";

const RANGE_MODES: { id: RangeMode; label: string }[] = [
  { id: "daily", label: "Daily" },
  { id: "weekly", label: "Weekly" },
  { id: "monthly", label: "Monthly" },
];

function Chevron({ dir }: { dir: "left" | "right" }) {
  return (
    <svg
      width="20"
      height="20"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.4"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <path d={dir === "left" ? "M14.5 5.5L8 12l6.5 6.5" : "M9.5 5.5L16 12l-6.5 6.5"} />
    </svg>
  );
}

function BrandHeader() {
  return (
    <header className="px-4 pt-5">
      <div className="flex items-center gap-2">
        <span className="w-8 h-8 rounded-lg bg-accent text-onaccent flex items-center justify-center">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
            <path d="M4 8l8-4 8 4v8l-8 4-8-4Z" />
            <path d="M4 8l8 4 8-4M12 12v8" />
          </svg>
        </span>
        <span className="font-serif text-[length:calc(24px_*_var(--st-font-scale,1))] font-medium text-ink">StockTrack</span>
      </div>
      <p className="text-sm font-semibold text-muted mt-5 mb-2">Your Business</p>
      <BusinessSwitcher />
    </header>
  );
}

export default function StockHomePage() {
  const { state, permissions, currentBusiness, currentStaff, hydrated } =
    useStore();
  const [mode, setMode] = useState<RangeMode>("daily");
  const [anchor, setAnchor] = useState<Date>(() => new Date());
  // Single-select filter: "all", a category id, "low" or "out".
  const [categoryId, setCategoryId] = useState<string>("all");
  const [search, setSearch] = useState("");
  // Filter & Sort sheet state: separate dimension from the category /
  // Low / Out chips above; everything combines with AND. Persisted in
  // sessionStorage, shared with the Items page.
  const [filterSort, setFilterSort] =
    useState<ItemFilterSort>(DEFAULT_FILTER_SORT);
  const [filterSortOpen, setFilterSortOpen] = useState(false);
  useEffect(() => {
    setFilterSort(loadFilterSort());
  }, []);
  const applyFilterSortValue = (v: ItemFilterSort) => {
    setFilterSort(v);
    saveFilterSort(v);
  };

  // Arriving from Reports' low/out summary line: /?filter=low|out
  useEffect(() => {
    const f = new URLSearchParams(window.location.search).get("filter");
    if (f === "low" || f === "out") setCategoryId(f);
  }, []);

  const businessId = state.currentBusinessId;
  const period = useMemo(() => periodFor(mode, anchor), [mode, anchor]);
  const summary = useMemo(
    () => summaryForRange(state, businessId, period.from, period.to),
    [state, businessId, period]
  );

  const categories = useMemo(
    () => state.categories.filter((c) => c.businessId === businessId),
    [state.categories, businessId]
  );
  const categoryName = useMemo(() => {
    const map = new Map(categories.map((c) => [c.id, c.name]));
    return (id: string | null) => (id ? map.get(id) ?? null : null);
  }, [categories]);

  // A category picked in one business must not filter the other business.
  // "low"/"out" are business-independent and stay selected across switch.
  const effectiveCategoryId =
    categoryId === "all" ||
    categoryId === "low" ||
    categoryId === "out" ||
    categories.some((c) => c.id === categoryId)
      ? categoryId
      : "all";

  const { lowCount, outCount } = useMemo(() => {
    let low = 0;
    let out = 0;
    for (const i of state.items) {
      if (i.businessId !== businessId) continue;
      const available = availableStock(state, i.id);
      if (available <= 0) out += 1;
      else if (isLowStock(i, available)) low += 1;
    }
    return { lowCount: low, outCount: out };
  }, [state, businessId]);

  const items = useMemo(() => {
    const q = search.trim().toLowerCase();
    const chipFiltered = state.items
      .filter((i) => i.businessId === businessId)
      .filter((i) => {
        if (effectiveCategoryId === "all") return true;
        if (effectiveCategoryId === "low")
          return isLowStock(i, availableStock(state, i.id));
        if (effectiveCategoryId === "out")
          return availableStock(state, i.id) <= 0;
        return i.categoryId === effectiveCategoryId;
      })
      .filter(
        (i) =>
          !q ||
          i.name.toLowerCase().includes(q) ||
          i.barcode.toLowerCase().includes(q)
      );
    return applyFilterSort(chipFiltered, filterSort, (i) =>
      availableStock(state, i.id)
    );
  }, [state, businessId, effectiveCategoryId, search, filterSort]);

  const lastUpdatedByItem = useMemo(() => {
    const map = new Map<string, string>();
    for (const e of state.entries) {
      if (e.businessId !== businessId) continue;
      for (const line of e.lines) {
        const prev = map.get(line.itemId);
        if (!prev || e.date > prev) map.set(line.itemId, e.date);
      }
    }
    return map;
  }, [state.entries, businessId]);

  if (!hydrated) {
    return <div className="px-4 pt-10 text-muted">Loading…</div>;
  }

  /* ---------------- Staff view: no inventory ---------------- */
  if (!permissions.canViewInventory) {
    const myEntries = currentStaff
      ? state.entries
          .filter(
            (e) =>
              e.businessId === businessId && e.addedBy === currentStaff.name
          )
          .sort((a, b) => b.date.localeCompare(a.date))
          .slice(0, 8)
      : [];
    const itemName = (id: string) =>
      state.items.find((i) => i.id === id)?.name ?? "Item";

    return (
      <div>
        <BrandHeader />
        <div className="px-4 mt-6 space-y-5">
          <div>
            <h1 className="text-[length:calc(30px_*_var(--st-font-scale,1))] leading-9 font-normal text-ink">
              Hello{currentStaff ? `, ${currentStaff.name}` : ""}
            </h1>
            <p className="text-sm text-muted mt-1">
              {permissions.assignedBusinessId
                ? `You are working in the ${currentBusiness.name} warehouse. Add Stock In and Stock Out entries below.`
                : "No warehouse is assigned to you yet. Ask the owner to assign one."}
            </p>
          </div>

          <BigStockActions tall />

          <section>
            <h2 className="text-[length:calc(16px_*_var(--st-font-scale,1))] font-bold text-ink mb-2">
              Your recent entries
            </h2>
            {myEntries.length === 0 ? (
              <Card>
                <EmptyState
                  title="No entries yet"
                  message="Entries you add will show here."
                />
              </Card>
            ) : (
              <Card className="divide-y divide-line">
                {myEntries.map((e) => {
                  const totalQty = e.lines.reduce((s, l) => s + l.qty, 0);
                  const first = e.lines[0] ? itemName(e.lines[0].itemId) : "";
                  const more =
                    e.lines.length > 1 ? ` +${e.lines.length - 1} more` : "";
                  return (
                    <div
                      key={e.id}
                      className="flex items-center justify-between gap-3 px-4 py-3.5 min-h-[60px]"
                    >
                      <Link
                        href={`/entry/${e.id}`}
                        aria-label={`Open ${ENTRY_TYPE_LABEL[e.type]} ${e.number}`}
                        className="min-w-0 flex-1 active:opacity-70"
                      >
                        <p className="text-[length:calc(15px_*_var(--st-font-scale,1))] font-bold text-ink truncate">
                          {ENTRY_TYPE_LABEL[e.type]} · {e.number}
                        </p>
                        <p className="text-[length:calc(13px_*_var(--st-font-scale,1))] text-muted truncate">
                          {first}
                          {more} · {formatQty(totalQty)} qty
                        </p>
                        <p className="text-[length:calc(12px_*_var(--st-font-scale,1))] text-faint">
                          {formatDateTime(e.date)}
                        </p>
                        {e.type === "store_out" && e.check && (
                          <span className="mt-1.5 block">
                            <CheckBadge check={e.check} />
                          </span>
                        )}
                      </Link>
                      {e.type === "store_out" &&
                      !e.check &&
                      permissions.canCheckEntries ? (
                        <CheckAction
                          entryId={e.id}
                          entryNumber={e.number}
                          check={e.check}
                        />
                      ) : (
                        <span className="text-faint shrink-0">
                          <Chevron dir="right" />
                        </span>
                      )}
                    </div>
                  );
                })}
              </Card>
            )}
          </section>
        </div>
      </div>
    );
  }

  /* ---------------- Owner view ---------------- */
  const isCurrentPeriod =
    startOfDay(new Date()) >= period.from && startOfDay(new Date()) <= period.to;

  return (
    <div>
      <BrandHeader />

      <div className="px-4 mt-6 space-y-5">
        {/* Date + range */}
        <section className="space-y-3">
          <div className="flex items-center gap-2">
            <button
              aria-label="Previous period"
              onClick={() => setAnchor((a) => shiftAnchor(mode, a, -1))}
              className="w-11 h-11 shrink-0 rounded-xl bg-card border border-line text-ink flex items-center justify-center active:bg-paper"
            >
              <Chevron dir="left" />
            </button>
            <input
              type="date"
              aria-label="Select date"
              value={toDateInputValue(anchor)}
              max={toDateInputValue(new Date())}
              onChange={(e) => {
                if (!e.target.value) return;
                const [y, m, d] = e.target.value.split("-").map(Number);
                setAnchor(new Date(y, m - 1, d));
              }}
              className="flex-1 min-w-0 min-h-[44px] px-3 rounded-xl bg-card border border-line text-[length:calc(15px_*_var(--st-font-scale,1))] font-semibold text-ink outline-none focus:border-accent"
            />
            <button
              aria-label="Next period"
              disabled={isCurrentPeriod}
              onClick={() => setAnchor((a) => shiftAnchor(mode, a, 1))}
              className="w-11 h-11 shrink-0 rounded-xl bg-card border border-line text-ink flex items-center justify-center active:bg-paper disabled:opacity-35"
            >
              <Chevron dir="right" />
            </button>
          </div>

          <div className="flex rounded-xl border border-line bg-card p-1">
            {RANGE_MODES.map((r) => (
              <button
                key={r.id}
                onClick={() => setMode(r.id)}
                className={`flex-1 min-h-[40px] rounded-lg text-sm font-bold transition-colors ${
                  mode === r.id
                    ? "bg-ink text-paper"
                    : "text-muted active:bg-paper"
                }`}
              >
                {r.label}
              </button>
            ))}
          </div>
          <p className="text-[length:calc(13px_*_var(--st-font-scale,1))] font-semibold text-muted">{period.label}</p>
        </section>

        {/* Summary */}
        <Card className="p-4">
          <div className="flex items-start justify-between gap-3">
            <div>
              <p className="text-[length:calc(12px_*_var(--st-font-scale,1))] font-semibold uppercase tracking-wide text-faint">
                Net qty movement
              </p>
              <p
                className={`font-serif text-[length:calc(42px_*_var(--st-font-scale,1))] leading-[calc(46px_*_var(--st-font-scale,1))] font-normal ${
                  summary.netQty < 0 ? "text-danger" : "text-accent"
                }`}
              >
                {summary.netQty > 0 ? "+" : ""}
                {formatQty(summary.netQty)}
              </p>
            </div>
            <Link
              href="/reports"
              className="shrink-0 min-h-[44px] px-2 inline-flex items-center gap-0.5 text-[length:calc(15px_*_var(--st-font-scale,1))] font-bold text-accent active:opacity-70"
            >
              Reports
              <Chevron dir="right" />
            </Link>
          </div>

          <div className="grid grid-cols-2 gap-3 mt-3 pt-3 border-t border-line">
            <div>
              <p className="text-[length:calc(12px_*_var(--st-font-scale,1))] font-semibold uppercase tracking-wide text-faint">
                Stock In qty
              </p>
              <p className="font-serif text-[length:calc(26px_*_var(--st-font-scale,1))] leading-8 font-normal text-ink mt-0.5">
                {formatQty(summary.qtyIn)}
              </p>
            </div>
            <div>
              <p className="text-[length:calc(12px_*_var(--st-font-scale,1))] font-semibold uppercase tracking-wide text-faint">
                Stock Out qty
              </p>
              <p className="font-serif text-[length:calc(26px_*_var(--st-font-scale,1))] leading-8 font-normal text-ink mt-0.5">
                {formatQty(summary.qtyOut)}
              </p>
            </div>
          </div>

          <Link
            href="/reports"
            className="mt-4 pt-3 border-t border-line flex items-center justify-between min-h-[44px] text-[length:calc(15px_*_var(--st-font-scale,1))] font-bold text-ink active:opacity-70"
          >
            Detailed Summary
            <span className="text-faint">
              <Chevron dir="right" />
            </span>
          </Link>
        </Card>

        <BigStockActions />

        {/* Items */}
        <section className="space-y-3">
          <div className="flex items-center justify-between gap-3">
            <h2 className="text-[length:calc(18px_*_var(--st-font-scale,1))] font-bold text-ink">
              Items{" "}
              <span className="text-muted font-semibold">({items.length})</span>
            </h2>
            <Link
              href="/items?add=1"
              className="min-h-[44px] px-4 rounded-xl bg-ink text-paper inline-flex items-center gap-1.5 text-sm font-bold active:opacity-90"
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" aria-hidden>
                <path d="M12 5v14M5 12h14" />
              </svg>
              Add Item
            </Link>
          </div>

          <SearchInput
            value={search}
            onChange={setSearch}
            placeholder="Search item name or barcode"
          />

          <FilterSortButton
            value={filterSort}
            onOpen={() => setFilterSortOpen(true)}
            onReset={() => applyFilterSortValue(DEFAULT_FILTER_SORT)}
          />

          <div
            className="-mx-4 px-4 flex gap-2 overflow-x-auto pb-1"
            style={{ scrollbarWidth: "none" }}
          >
            <Chip
              label="All Items"
              active={effectiveCategoryId === "all"}
              onClick={() => setCategoryId("all")}
            />
            <Chip
              label={lowCount > 0 ? `Low stock · ${lowCount}` : "Low stock"}
              active={effectiveCategoryId === "low"}
              onClick={() =>
                setCategoryId(effectiveCategoryId === "low" ? "all" : "low")
              }
            />
            <Chip
              label={outCount > 0 ? `Out of stock · ${outCount}` : "Out of stock"}
              active={effectiveCategoryId === "out"}
              onClick={() =>
                setCategoryId(effectiveCategoryId === "out" ? "all" : "out")
              }
            />
            {categories.map((c) => (
              <Chip
                key={c.id}
                label={c.name}
                active={effectiveCategoryId === c.id}
                onClick={() => setCategoryId(c.id)}
              />
            ))}
          </div>

          {items.length === 0 ? (
            <Card>
              <EmptyState
                title="No items found"
                message={
                  search.trim()
                    ? "Try a different search."
                    : effectiveCategoryId === "low"
                      ? "No items are low on stock."
                      : effectiveCategoryId === "out"
                        ? "No items are out of stock."
                        : effectiveCategoryId !== "all"
                          ? "Try a different category."
                          : filterSort.filter !== "all"
                            ? "No items match this filter. Tap Reset to clear it."
                            : `No items in ${currentBusiness.name} yet. Tap Add Item to create one.`
                }
              />
            </Card>
          ) : (
            <div className="space-y-3">
              {items.map((item) => (
                <ItemCard
                  key={item.id}
                  item={item}
                  categoryName={categoryName(item.categoryId)}
                  summary={itemStockSummary(state, item.id)}
                  lastUpdated={lastUpdatedByItem.get(item.id) ?? null}
                />
              ))}
            </div>
          )}
        </section>
      </div>

      {filterSortOpen && (
        <FilterSortSheet
          value={filterSort}
          onApply={applyFilterSortValue}
          onClose={() => setFilterSortOpen(false)}
        />
      )}
    </div>
  );
}
