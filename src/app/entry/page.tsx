"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import BusinessSwitcher from "@/components/BusinessSwitcher";
import CheckBadge, { CheckAction, CheckStatusIcon } from "@/components/entry/CheckBadge";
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
import { formatDate, formatQty, monthName } from "@/lib/format";
import { summaryForRange, useStore } from "@/lib/store";
import {
  ENTRY_TYPE_LABEL,
  type EntryCheckSummary,
  type EntryType,
} from "@/lib/types";

type RangePreset = "7d" | "30d" | "month" | "all";
type Tab = "all" | EntryType;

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
  { type: "store_in", hint: "Stock received into the store" },
  { type: "store_out", hint: "Stock issued out of the store" },
];

export default function EntryPage() {
  const { state, permissions, currentStaff, hydrated, outbox } = useStore();
  const [preset, setPreset] = useState<RangePreset>("7d");
  const [tab, setTab] = useState<Tab>("all");
  const [search, setSearch] = useState("");
  const [onlyNotChecked, setOnlyNotChecked] = useState(false);
  const [sheetOpen, setSheetOpen] = useState(false);
  // Stock Out entries this login can check but which are not in its
  // bootstrap payload (another warehouse / no warehouse assigned):
  // any logged-in user may check any Stock Out entry.
  const [toCheck, setToCheck] = useState<
    {
      id: string;
      businessName: string;
      number: string;
      date: string;
      partyName: string | null;
      addedBy: string;
      lines: { itemId: string; name: string; unit: string; qty: number }[];
      check: EntryCheckSummary | null;
    }[]
  >([]);
  useEffect(() => {
    if (!hydrated) return;
    let cancelled = false;
    fetch("/api/transfer-checks", {
      credentials: "same-origin",
      cache: "no-store",
    })
      .then(async (res) => (res.ok ? res.json().catch(() => null) : null))
      .then((body) => {
        if (cancelled || !body?.entries) return;
        const known = new Set(state.entries.map((e) => e.id));
        setToCheck(
          body.entries.filter(
            (e: { id: string }) => !known.has(e.id)
          )
        );
      })
      .catch(() => {
        /* offline: main list still carries its own Check buttons */
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hydrated, state.entries.length]);

  const isOwner = permissions.isOwner;
  const businessId = isOwner
    ? state.currentBusinessId
    : permissions.assignedBusinessId;

  const tabs: { value: Tab; label: string }[] = [
    { value: "all", label: "All" },
    { value: "store_in", label: "Stock In" },
    { value: "store_out", label: "Stock Out" },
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

  // Everything this login may see in this warehouse (all dates):
  // the Not checked count comes from here, so pending checks are
  // findable even when they fall outside the selected date range.
  const visibleEntries = useMemo(() => {
    if (!businessId) return [];
    return state.entries
      .filter((e) => e.businessId === businessId)
      // Staff: their own entries plus anyone's Stock Out in their
      // warehouse, so the receiver can check a transfer someone else
      // sent. Other people's Stock In stays hidden.
      .filter(
        (e) =>
          isOwner ||
          (currentStaff &&
            (e.addedBy === currentStaff.name || e.type === "store_out"))
      );
  }, [state.entries, businessId, isOwner, currentStaff]);

  const notCheckedCount =
    visibleEntries.filter((e) => e.type === "store_out" && !e.check)
      .length + toCheck.filter((e) => !e.check).length;

  const entries = useMemo(() => {
    if (!businessId) return [];
    const q = search.trim().toLowerCase();
    return visibleEntries
      .filter((e) => {
        if (!range) return true;
        const d = new Date(e.date);
        return d >= range.from && d <= range.to;
      })
      .filter((e) => tab === "all" || e.type === tab)
      .filter(
        (e) => !onlyNotChecked || (e.type === "store_out" && !e.check)
      )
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
  }, [state, visibleEntries, businessId, range, tab, search, onlyNotChecked]);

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
      <PageHeader title="Entries" />
      <div className="px-4">
        <BusinessSwitcher />
      </div>

      {isOwner && (
        <div className="grid grid-cols-2 gap-3 px-4 mt-4">
          <Card className="p-4">
            <p className="text-[length:calc(13px_*_var(--st-font-scale,1))] font-semibold text-muted">
              {monthName(now)} Stock In qty
            </p>
            <p className="text-xl font-bold text-ink mt-1 tabular-nums">
              {formatQty(monthSummary.qtyIn)}
            </p>
          </Card>
          <Card className="p-4">
            <p className="text-[length:calc(13px_*_var(--st-font-scale,1))] font-semibold text-muted">
              {monthName(now)} Stock Out qty
            </p>
            <p className="text-xl font-bold text-ink mt-1 tabular-nums">
              {formatQty(monthSummary.qtyOut)}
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
      <p className="px-4 mt-2 text-[length:calc(13px_*_var(--st-font-scale,1))] text-muted">
        {rangeLabel} · {entries.length}{" "}
        {entries.length === 1 ? "entry" : "entries"}
      </p>

      <div className="flex flex-wrap gap-2 px-4 mt-3">
        {tabs.map((t) => (
          <Chip
            key={t.value}
            label={t.label}
            active={tab === t.value && !onlyNotChecked}
            onClick={() => {
              setTab(t.value);
              setOnlyNotChecked(false);
            }}
          />
        ))}
        <Chip
          label={`Not checked · ${notCheckedCount}`}
          active={onlyNotChecked}
          onClick={() => {
            if (onlyNotChecked) {
              setOnlyNotChecked(false);
            } else {
              // Pending checks, all dates: no scrolling through
              // checked entries or widening the date range by hand.
              setOnlyNotChecked(true);
              setTab("store_out");
              setPreset("all");
            }
          }}
        />
      </div>

      <div className="px-4 mt-3">
        <SearchInput
          value={search}
          onChange={setSearch}
          placeholder="Search number, party, item…"
        />
      </div>

      {(onlyNotChecked
        ? toCheck.filter((e) => !e.check)
        : toCheck
      ).length > 0 && (
        <section className="px-4 mt-5">
          <h2 className="text-[length:calc(16px_*_var(--st-font-scale,1))] font-bold text-ink mb-2">
            Stock Out to check
          </h2>
          <div className="space-y-3">
            {(onlyNotChecked
              ? toCheck.filter((e) => !e.check)
              : toCheck
            ).map((entry) => (
              <Card key={entry.id} className="p-4">
                <p className="text-[length:calc(15px_*_var(--st-font-scale,1))] font-bold text-ink">
                  Stock Out · {entry.number}
                </p>
                <p className="text-[length:calc(13px_*_var(--st-font-scale,1))] text-muted mt-0.5">
                  {entry.businessName} · {formatDate(entry.date)}
                  {entry.partyName ? ` · ${entry.partyName}` : ""}
                </p>
                <p className="text-[length:calc(13px_*_var(--st-font-scale,1))] text-muted">
                  Stock out by {entry.addedBy}
                  {entry.check ? (
                    <>
                      {" · "}
                      <span
                        className={`inline-flex items-center gap-1 font-semibold ${
                          entry.check.status === "matched"
                            ? "text-accent"
                            : "text-danger"
                        }`}
                      >
                        Checked by {entry.check.checkedBy}
                        <CheckStatusIcon
                          matched={entry.check.status === "matched"}
                        />
                      </span>
                    </>
                  ) : null}
                </p>
                <div className="mt-2 space-y-1">
                  {entry.lines.map((line) => (
                    <div
                      key={line.itemId}
                      className="flex items-baseline justify-between gap-3 text-sm"
                    >
                      <span className="min-w-0 truncate text-ink">
                        {line.name}
                      </span>
                      <span className="shrink-0 text-muted tabular-nums">
                        {formatQty(line.qty)} {line.unit}
                      </span>
                    </div>
                  ))}
                </div>
                <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-line pt-3">
                  {entry.check ? (
                    <span className="text-[length:calc(12px_*_var(--st-font-scale,1))] font-medium text-danger">
                      {entry.check.status === "mismatch"
                        ? entry.check.differences
                            .map(
                              (d) =>
                                `${d.name} ${
                                  d.sentQty > 0 && d.receivedQty === 0
                                    ? "not received"
                                    : d.diff < 0
                                      ? `short by ${-d.diff}`
                                      : `extra ${d.diff}`
                                }`
                            )
                            .join(" · ")
                        : ""}
                    </span>
                  ) : (
                    <CheckBadge check={entry.check} />
                  )}
                  <CheckAction
                    entryId={entry.id}
                    entryNumber={entry.number}
                    check={entry.check}
                    href={
                      entry.check
                        ? `/entry/${entry.id}/check`
                        : undefined
                    }
                  />
                </div>
              </Card>
            ))}
          </div>
        </section>
      )}

      <div className="px-4 mt-4 space-y-3">
        <PendingEntries businessId={businessId} />
        {!isOwner && !businessId ? (
          <Card>
            <EmptyState
              title="No warehouse assigned"
              message="Ask the owner to assign you a warehouse in Settings."
            />
          </Card>
        ) : entries.length === 0 &&
          outbox.length === 0 &&
          (!onlyNotChecked || toCheck.every((e) => e.check)) ? (
          <Card>
            <EmptyState
              title={
                onlyNotChecked
                  ? "All Stock Out entries are checked"
                  : search.trim()
                    ? "No entries match your search"
                    : "No entries here"
              }
              message={
                onlyNotChecked
                  ? "Nothing is waiting to be checked."
                  : search.trim()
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
                  href="/entry/new?type=store_in"
                  className="flex-1 min-h-[52px] rounded-xl bg-accent text-onaccent font-semibold text-[length:calc(15px_*_var(--st-font-scale,1))] inline-flex items-center justify-center active:bg-accent-dark"
                >
                  Stock In
                </Link>
                <button
                  type="button"
                  aria-label="New entry"
                  onClick={() => setSheetOpen(true)}
                  className="shrink-0 w-[52px] h-[52px] rounded-full bg-ink text-paper flex items-center justify-center active:opacity-90"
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
                  href="/entry/new?type=store_out"
                  className="flex-1 min-h-[52px] rounded-xl bg-out text-white font-semibold text-[length:calc(15px_*_var(--st-font-scale,1))] inline-flex items-center justify-center active:opacity-90"
                >
                  Stock Out
                </Link>
              </>
            ) : (
              <>
                <Link
                  href="/entry/new?type=store_in"
                  className="flex-1 min-h-[52px] rounded-xl bg-accent text-onaccent font-semibold text-[length:calc(15px_*_var(--st-font-scale,1))] inline-flex items-center justify-center active:bg-accent-dark"
                >
                  Stock In
                </Link>
                <Link
                  href="/entry/new?type=store_out"
                  className="flex-1 min-h-[52px] rounded-xl bg-out text-white font-semibold text-[length:calc(15px_*_var(--st-font-scale,1))] inline-flex items-center justify-center active:opacity-90"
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
                <span className="block text-[length:calc(15px_*_var(--st-font-scale,1))] font-bold text-ink">
                  {ENTRY_TYPE_LABEL[option.type]}
                </span>
                <span className="block text-[length:calc(13px_*_var(--st-font-scale,1))] text-muted">{option.hint}</span>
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
