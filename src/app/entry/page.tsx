"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import BusinessSwitcher from "@/components/BusinessSwitcher";
import EntryCard from "@/components/entry/EntryCard";
import PendingEntries from "@/components/entry/PendingEntries";
import type { ResolvedLine } from "@/components/entry/shared";
import {
  Card,
  Chip,
  EmptyState,
  PageHeader,
  SearchInput,
  Sheet,
} from "@/components/ui";
import { formatDate, formatINR, monthName } from "@/lib/format";
import { summaryForRange, useStore } from "@/lib/store";
import { ENTRY_TYPE_LABEL, type EntryType } from "@/lib/types";

type RangePreset = "7d" | "30d" | "month" | "all";
type Tab = "all" | EntryType | "to_receive";

const RANGE_OPTIONS: { value: RangePreset; label: string }[] = [
  { value: "7d", label: "Last 7 Days" },
  { value: "30d", label: "Last 30 Days" },
  { value: "month", label: "This Month" },
  { value: "all", label: "All" },
];

function startOfDay(d: Date): Date {
  const copy = new Date(d);
  copy.setHours(0, 0, 0, 0);
  return copy;
}

function endOfDay(d: Date): Date {
  const copy = new Date(d);
  copy.setHours(23, 59, 59, 999);
  return copy;
}

function rangeFor(preset: RangePreset): { from: Date; to: Date } | null {
  const now = new Date();
  switch (preset) {
    case "7d": {
      const from = startOfDay(now);
      from.setDate(from.getDate() - 6);
      return { from, to: endOfDay(now) };
    }
    case "30d": {
      const from = startOfDay(now);
      from.setDate(from.getDate() - 29);
      return { from, to: endOfDay(now) };
    }
    case "month": {
      const from = new Date(now.getFullYear(), now.getMonth(), 1);
      const to = endOfDay(new Date(now.getFullYear(), now.getMonth() + 1, 0));
      return { from, to };
    }
    case "all":
      return null;
  }
}

const NEW_ENTRY_OPTIONS: { type: EntryType; hint: string }[] = [
  { type: "purchase", hint: "Bought stock from a supplier" },
  { type: "sale", hint: "Sold stock — make a bill" },
  { type: "store_in", hint: "Stock received into the store" },
  { type: "store_out", hint: "Stock issued out of the store" },
];

export default function EntryPage() {
  const { state, permissions, currentStaff, hydrated, outbox } = useStore();
  const [preset, setPreset] = useState<RangePreset>("7d");
  const [tab, setTab] = useState<Tab>("all");
  const [search, setSearch] = useState("");
  const [sheetOpen, setSheetOpen] = useState(false);

  const isOwner = permissions.isOwner;
  const businessId = isOwner
    ? state.currentBusinessId
    : permissions.assignedBusinessId;

  const tabs: { value: Tab; label: string }[] = isOwner
    ? [
        { value: "all", label: "All" },
        { value: "sale", label: "Sale" },
        { value: "purchase", label: "Purchase" },
        { value: "store_in", label: "Store In" },
        { value: "store_out", label: "Store Out" },
        { value: "to_receive", label: "To Receive" },
      ]
    : [
        { value: "all", label: "All" },
        { value: "store_in", label: "Store In" },
        { value: "store_out", label: "Store Out" },
      ];

  // Keep the selected tab valid when switching between owner and staff.
  useEffect(() => {
    if (!tabs.some((t) => t.value === tab)) setTab("all");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOwner]);

  const range = useMemo(() => rangeFor(preset), [preset]);

  const monthSummary = useMemo(() => {
    const now = new Date();
    const from = new Date(now.getFullYear(), now.getMonth(), 1);
    const to = endOfDay(new Date(now.getFullYear(), now.getMonth() + 1, 0));
    return summaryForRange(state, state.currentBusinessId, from, to);
  }, [state]);

  const entries = useMemo(() => {
    if (!businessId) return [];
    const q = search.trim().toLowerCase();
    return state.entries
      .filter((e) => e.businessId === businessId)
      .filter(
        (e) => isOwner || (currentStaff && e.addedBy === currentStaff.name)
      )
      .filter((e) => {
        if (!range) return true;
        const d = new Date(e.date);
        return d >= range.from && d <= range.to;
      })
      .filter((e) => {
        if (tab === "all") return true;
        if (tab === "to_receive")
          return e.type === "sale" && e.partyId !== null;
        return e.type === tab;
      })
      .filter((e) => {
        if (!q) return true;
        const party = state.parties.find((p) => p.id === e.partyId);
        const haystack = [
          e.number,
          ENTRY_TYPE_LABEL[e.type],
          e.addedBy,
          party?.name ?? "",
          ...e.lines.map(
            (l) => state.items.find((i) => i.id === l.itemId)?.name ?? ""
          ),
        ]
          .join(" ")
          .toLowerCase();
        return haystack.includes(q);
      })
      .sort((a, b) => +new Date(b.date) - +new Date(a.date));
  }, [state, businessId, isOwner, currentStaff, range, tab, search]);

  function resolveLines(entryId: string): ResolvedLine[] {
    const entry = state.entries.find((e) => e.id === entryId);
    if (!entry) return [];
    return entry.lines.map((l) => {
      const item = state.items.find((i) => i.id === l.itemId);
      return {
        itemId: l.itemId,
        name: item?.name ?? "Deleted item",
        unit: item?.unit ?? "Piece",
        qty: l.qty,
        rate: l.rate,
      };
    });
  }

  if (!hydrated) {
    return <div className="px-4 pt-10 text-muted">Loading…</div>;
  }

  const now = new Date();
  const rangeLabel = range
    ? `${formatDate(range.from.toISOString())} – ${formatDate(
        range.to.toISOString()
      )}`
    : "All dates";

  return (
    <div className="pb-24">
      <PageHeader title="Entry & Bill" />
      <div className="px-4">
        <BusinessSwitcher />
      </div>

      {isOwner && (
        <div className="grid grid-cols-2 gap-3 px-4 mt-4">
          <Card className="p-4">
            <p className="text-[13px] font-semibold text-muted">
              {monthName(now)} Sales
            </p>
            <p className="text-xl font-bold text-ink mt-1 tabular-nums">
              {formatINR(monthSummary.totalSales)}
            </p>
          </Card>
          <Card className="p-4">
            <p className="text-[13px] font-semibold text-muted">
              {monthName(now)} Profit
            </p>
            <p
              className={`text-xl font-bold mt-1 tabular-nums ${
                monthSummary.totalProfit < 0 ? "text-danger" : "text-accent"
              }`}
            >
              {formatINR(monthSummary.totalProfit)}
            </p>
          </Card>
        </div>
      )}

      <div className="flex gap-2 px-4 mt-5 overflow-x-auto no-scrollbar">
        {RANGE_OPTIONS.map((option) => (
          <Chip
            key={option.value}
            label={option.label}
            active={preset === option.value}
            onClick={() => setPreset(option.value)}
          />
        ))}
      </div>
      <p className="px-4 mt-2 text-[13px] text-muted">
        {rangeLabel} · {entries.length}{" "}
        {entries.length === 1 ? "entry" : "entries"}
      </p>

      <div className="flex gap-2 px-4 mt-3 overflow-x-auto no-scrollbar">
        {tabs.map((t) => (
          <Chip
            key={t.value}
            label={t.label}
            active={tab === t.value}
            onClick={() => setTab(t.value)}
          />
        ))}
      </div>

      <div className="px-4 mt-3">
        <SearchInput
          value={search}
          onChange={setSearch}
          placeholder="Search number, party, item…"
        />
      </div>

      <div className="px-4 mt-4 space-y-3">
        <PendingEntries businessId={businessId} />
        {!isOwner && !businessId ? (
          <Card>
            <EmptyState
              title="No warehouse assigned"
              message="Ask the owner to assign you a warehouse in Settings."
            />
          </Card>
        ) : entries.length === 0 && outbox.length === 0 ? (
          <Card>
            <EmptyState
              title={
                search.trim() ? "No entries match your search" : "No entries here"
              }
              message={
                search.trim()
                  ? "Try a different number, party or item name."
                  : "Entries for this period will appear here."
              }
            />
          </Card>
        ) : entries.length === 0 ? null : (
          entries.map((entry) => (
            <EntryCard
              key={entry.id}
              entry={entry}
              businessName={
                state.businesses.find((b) => b.id === entry.businessId)
                  ?.name ?? ""
              }
              partyName={
                state.parties.find((p) => p.id === entry.partyId)?.name ?? null
              }
              lines={resolveLines(entry.id)}
              showMoney={isOwner}
            />
          ))
        )}
      </div>

      {/* Bottom action bar, sitting above the bottom nav */}
      {(isOwner || businessId) && (
        <div
          className="fixed inset-x-0 z-30 bg-paper border-t border-line print:hidden"
          style={{ bottom: "calc(64px + env(safe-area-inset-bottom))" }}
        >
          <div className="mx-auto max-w-3xl px-4 py-3 flex items-center gap-3">
            {isOwner ? (
              <>
                <Link
                  href="/entry/new?type=purchase"
                  className="flex-1 min-h-[52px] rounded-xl bg-[#BE3A34] text-white font-semibold text-[15px] inline-flex items-center justify-center active:opacity-90"
                >
                  Purchase
                </Link>
                <button
                  type="button"
                  aria-label="New entry"
                  onClick={() => setSheetOpen(true)}
                  className="shrink-0 w-[52px] h-[52px] rounded-full bg-white text-black flex items-center justify-center active:opacity-90"
                >
                  <svg
                    width="24"
                    height="24"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2.4"
                    strokeLinecap="round"
                    aria-hidden="true"
                  >
                    <path d="M12 5v14M5 12h14" />
                  </svg>
                </button>
                <Link
                  href="/entry/new?type=sale"
                  className="flex-1 min-h-[52px] rounded-xl bg-accent text-black font-semibold text-[15px] inline-flex items-center justify-center active:bg-accent-dark"
                >
                  Sales / Bill
                </Link>
              </>
            ) : (
              <>
                <Link
                  href="/entry/new?type=store_in"
                  className="flex-1 min-h-[52px] rounded-xl bg-accent text-black font-semibold text-[15px] inline-flex items-center justify-center active:bg-accent-dark"
                >
                  Stock In
                </Link>
                <Link
                  href="/entry/new?type=store_out"
                  className="flex-1 min-h-[52px] rounded-xl bg-[#BE3A34] text-white font-semibold text-[15px] inline-flex items-center justify-center active:opacity-90"
                >
                  Stock Out
                </Link>
              </>
            )}
          </div>
        </div>
      )}

      <Sheet open={sheetOpen} onClose={() => setSheetOpen(false)} title="New entry">
        <div className="space-y-2">
          {NEW_ENTRY_OPTIONS.map((option) => (
            <Link
              key={option.type}
              href={`/entry/new?type=${option.type}`}
              onClick={() => setSheetOpen(false)}
              className="flex items-center justify-between gap-3 min-h-[60px] px-4 rounded-xl bg-card border border-line active:bg-paper"
            >
              <span>
                <span className="block text-[15px] font-bold text-ink">
                  {ENTRY_TYPE_LABEL[option.type]}
                </span>
                <span className="block text-[13px] text-muted">{option.hint}</span>
              </span>
              <svg
                width="18"
                height="18"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.2"
                strokeLinecap="round"
                strokeLinejoin="round"
                className="shrink-0 text-faint"
                aria-hidden="true"
              >
                <path d="M9 5l7 7-7 7" />
              </svg>
            </Link>
          ))}
        </div>
      </Sheet>
    </div>
  );
}
