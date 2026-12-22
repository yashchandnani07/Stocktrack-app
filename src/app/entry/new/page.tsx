"use client";

import { Suspense, useEffect, useMemo, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import {
  availableStock,
  nextEntryNumber,
  useStore,
} from "@/lib/store";
import { formatINR, formatQty, toDateInputValue } from "@/lib/format";
import type { EntryType } from "@/lib/types";
import {
  Button,
  Card,
  ErrorBanner,
  Field,
  inputClass,
} from "@/components/ui";
import PartySheet from "@/components/new-entry/PartySheet";
import ItemPickerSheet from "@/components/new-entry/ItemPickerSheet";
import {
  defaultRate,
  lineTotal,
  linesTotal,
  makeLine,
  parseNum,
  type DraftLine,
} from "@/components/new-entry/shared";

const TITLES: Record<EntryType, string> = {
  purchase: "New Purchase Entry",
  store_in: "Stock In",
  sale: "New Sale / Bill",
  store_out: "Stock Out",
};

const HELPERS: Record<EntryType, string> = {
  purchase: "Stock bought from a supplier. This adds to your stock.",
  store_in: "Stock coming into the store without a purchase bill.",
  sale: "Stock sold to a customer. This reduces your stock.",
  store_out: "Stock going out of the store without a sale bill.",
};

const NUMBER_LABEL: Record<EntryType, string> = {
  purchase: "Purchase number",
  store_in: "Stock in number",
  sale: "Bill number",
  store_out: "Stock out number",
};

function isEntryType(v: string | null): v is EntryType {
  return v === "purchase" || v === "store_in" || v === "sale" || v === "store_out";
}

function timeInputValue(d: Date): string {
  const pad = (v: number) => String(v).padStart(2, "0");
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export default function NewEntryPage() {
  return (
    <Suspense
      fallback={<div className="px-4 pt-10 text-muted">Loading…</div>}
    >
      <NewEntryForm />
    </Suspense>
  );
}

function NewEntryForm() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { state, actions, permissions, hydrated, online } = useStore();
  const isOwner = permissions.isOwner;

  const businessId = isOwner
    ? state.currentBusinessId
    : permissions.assignedBusinessId ?? state.currentBusinessId;
  const business =
    state.businesses.find((b) => b.id === businessId) ?? state.businesses[0];
  const noWarehouse = !isOwner && !permissions.assignedBusinessId;

  const [entryType, setEntryType] = useState<EntryType>("purchase");
  const [lines, setLines] = useState<DraftLine[]>([]);
  const [partyId, setPartyId] = useState<string | null>(null);
  const [date, setDate] = useState(() => toDateInputValue(new Date()));
  const [time, setTime] = useState(() => timeInputValue(new Date()));
  const [numberOverride, setNumberOverride] = useState<string | null>(null);
  const [editingNumber, setEditingNumber] = useState(false);
  const [partySheetOpen, setPartySheetOpen] = useState(false);
  const [itemSheetOpen, setItemSheetOpen] = useState(false);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [ready, setReady] = useState(false);
  const focusItemId = useRef<string | null>(null);

  // Initialise once from the URL after hydration (session/business known then).
  useEffect(() => {
    if (!hydrated || ready) return;
    const requested = searchParams.get("type");
    let type: EntryType = isEntryType(requested) ? requested : "purchase";
    if (!permissions.allowedEntryTypes.includes(type)) type = "store_in";
    setEntryType(type);

    const partyParam = searchParams.get("party");
    if (
      partyParam &&
      state.parties.some(
        (p) => p.id === partyParam && p.businessId === businessId
      )
    ) {
      setPartyId(partyParam);
    }

    const itemParam = searchParams.get("item");
    if (itemParam) {
      const item = state.items.find(
        (i) => i.id === itemParam && i.businessId === businessId
      );
      if (item) {
        setLines([makeLine(item, type)]);
        focusItemId.current = item.id;
      }
    }
    setReady(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hydrated]);

  // Focus the preselected item's quantity field.
  useEffect(() => {
    if (!ready || !focusItemId.current) return;
    const el = document.getElementById(`qty-${focusItemId.current}`);
    el?.focus();
    if (el instanceof HTMLInputElement) el.select();
    focusItemId.current = null;
  }, [ready, lines]);

  const toggleTypes: EntryType[] = !isOwner
    ? ["store_in", "store_out"]
    : entryType === "purchase" || entryType === "store_in"
      ? ["purchase", "store_in"]
      : ["sale", "store_out"];

  const toggleLabel = (t: EntryType): string => {
    if (!isOwner) return t === "store_in" ? "Stock In" : "Stock Out";
    return { purchase: "Purchase", store_in: "Store In", sale: "Sale", store_out: "Store Out" }[t];
  };

  const autoNumber = nextEntryNumber(state, businessId, entryType);
  // Offline entries get their number from the server at sync — never guess.
  const entryNumber = !online
    ? "Pending"
    : numberOverride?.trim()
      ? numberOverride.trim()
      : autoNumber;

  const party = partyId
    ? state.parties.find((p) => p.id === partyId) ?? null
    : null;
  const partyOptional = entryType === "store_in" || entryType === "store_out";
  const grandTotal = linesTotal(lines);
  const isOut = entryType === "sale" || entryType === "store_out";

  const itemById = useMemo(
    () => new Map(state.items.map((i) => [i.id, i])),
    [state.items]
  );

  function switchType(type: EntryType) {
    if (type === entryType) return;
    setEntryType(type);
    setNumberOverride(null);
    setEditingNumber(false);
    setError("");
    if (!isOwner) {
      // Staff rates are silent: re-derive from the new direction's price.
      setLines((prev) =>
        prev.map((l) => {
          const item = itemById.get(l.itemId);
          return item ? { ...l, rate: String(defaultRate(item, type)) } : l;
        })
      );
    }
  }

  function updateLine(itemId: string, patch: Partial<DraftLine>) {
    setLines((prev) =>
      prev.map((l) => (l.itemId === itemId ? { ...l, ...patch } : l))
    );
  }

  async function save() {
    if (saving) return;
    setError("");

    if (noWarehouse) {
      setError("No warehouse assigned. Ask the owner to assign one.");
      return;
    }
    if (lines.length === 0) {
      setError("Add at least one item.");
      return;
    }
    for (const line of lines) {
      const item = itemById.get(line.itemId);
      if (!(parseNum(line.qty) > 0)) {
        setError(`Enter quantity for ${item?.name ?? "the item"}.`);
        document.getElementById(`qty-${line.itemId}`)?.focus();
        return;
      }
      if (isOwner && parseNum(line.rate) < 0) {
        setError(`Rate cannot be negative for ${item?.name ?? "the item"}.`);
        return;
      }
    }
    const when = new Date(`${date}T${time || "00:00"}`);
    if (!date || Number.isNaN(when.getTime())) {
      setError("Select a valid date and time.");
      return;
    }

    setSaving(true);
    const res = await actions.addEntry({
      type: entryType,
      partyId,
      lines: lines.map((l) => {
        const item = itemById.get(l.itemId);
        return {
          itemId: l.itemId,
          qty: parseNum(l.qty),
          rate: isOwner
            ? parseNum(l.rate)
            : item
              ? defaultRate(item, entryType)
              : 0,
        };
      }),
      date: when.toISOString(),
      number: isOwner && numberOverride?.trim() ? numberOverride.trim() : undefined,
    });
    if (!res.ok) {
      setSaving(false);
      setError(res.error);
      window.scrollTo({ top: 0, behavior: "smooth" });
      return;
    }
    router.push(isOwner ? "/entry" : "/");
  }

  if (!hydrated || !ready) {
    return <div className="px-4 pt-10 text-muted">Loading…</div>;
  }

  return (
    <div className="px-4 pt-4">
      {/* Header */}
      <div className="flex items-center gap-2">
        <button
          onClick={() => router.back()}
          aria-label="Back"
          className="w-11 h-11 -ml-2 rounded-full flex items-center justify-center text-ink active:bg-line/60"
        >
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M15 5l-7 7 7 7" />
          </svg>
        </button>
        <div className="min-w-0">
          <h1 className="text-[30px] leading-9 font-normal text-ink">
            {TITLES[entryType]}
          </h1>
          <p className="text-sm text-muted truncate">
            {isOwner ? business?.name : `Warehouse: ${business?.name ?? ""}`}
          </p>
        </div>
      </div>

      <div className="mt-4 space-y-4">
        <ErrorBanner message={error} />
        {noWarehouse && (
          <ErrorBanner message="No warehouse assigned. Ask the owner to assign one before making entries." />
        )}

        {/* Entry type toggle */}
        <div>
          <div className="grid grid-cols-2 gap-1 p-1 bg-card border border-line rounded-2xl">
            {toggleTypes.map((t) => (
              <button
                key={t}
                onClick={() => switchType(t)}
                className={`min-h-[48px] rounded-xl text-[15px] font-semibold ${
                  entryType === t
                    ? t === "store_out"
                      ? "bg-[#BE3A34] text-white"
                      : "bg-accent text-black"
                    : "text-muted active:bg-paper"
                }`}
              >
                {toggleLabel(t)}
              </button>
            ))}
          </div>
          <p className="text-[13px] text-muted mt-2 px-1">{HELPERS[entryType]}</p>
          {!online && (
            <p className="text-[13px] text-muted mt-1 px-1">
              You are offline. This entry will be saved on this phone and
              synced when you are online.
            </p>
          )}
        </div>

        {/* Date, time, number */}
        <Card className="p-4 space-y-4">
          <div className="grid grid-cols-2 gap-3">
            <Field label="Date">
              <input
                type="date"
                value={date}
                onChange={(e) => setDate(e.target.value)}
                className={inputClass}
              />
            </Field>
            <Field label="Time">
              <input
                type="time"
                value={time}
                onChange={(e) => setTime(e.target.value)}
                className={inputClass}
              />
            </Field>
          </div>
          <div className="flex items-center justify-between gap-3">
            <span className="text-sm font-semibold text-ink">
              {NUMBER_LABEL[entryType]}
            </span>
            {editingNumber && isOwner && online ? (
              <span className="flex items-center gap-2">
                <input
                  value={numberOverride ?? autoNumber}
                  onChange={(e) => setNumberOverride(e.target.value)}
                  onKeyDown={(e) => e.key === "Enter" && setEditingNumber(false)}
                  autoFocus
                  onFocus={(e) => e.target.select()}
                  aria-label={NUMBER_LABEL[entryType]}
                  className="w-28 min-h-[44px] px-3 rounded-xl bg-card border border-accent text-[15px] font-semibold text-ink text-right outline-none"
                />
                <button
                  onClick={() => setEditingNumber(false)}
                  className="min-h-[44px] px-2 text-sm font-semibold text-accent"
                >
                  Done
                </button>
              </span>
            ) : (
              <span className="flex items-center gap-1">
                <span className="text-[15px] font-bold text-ink">{entryNumber}</span>
                {isOwner && online && (
                  <button
                    onClick={() => {
                      setNumberOverride((prev) => prev ?? autoNumber);
                      setEditingNumber(true);
                    }}
                    className="min-h-[44px] px-2 text-sm font-semibold text-accent"
                  >
                    Edit
                  </button>
                )}
              </span>
            )}
          </div>
        </Card>

        {/* Party */}
        <Card className="p-4">
          <Field label={partyOptional ? "Party (optional)" : "Party"}>
            <button
              onClick={() => setPartySheetOpen(true)}
              className="w-full min-h-[52px] px-4 rounded-xl bg-card border border-line flex items-center justify-between gap-3 text-left active:bg-paper"
            >
              <span
                className={`text-[15px] truncate ${
                  party ? "font-semibold text-ink" : "text-faint"
                }`}
              >
                {party ? party.name : "Select party"}
              </span>
              <ChevronIcon />
            </button>
          </Field>
          {party && (
            <button
              onClick={() => setPartyId(null)}
              className="mt-1 min-h-[40px] text-sm font-semibold text-muted"
            >
              Clear party
            </button>
          )}
        </Card>

        {/* Items */}
        <Card className="p-4">
          <div className="flex items-center justify-between">
            <h2 className="text-[15px] font-bold text-ink">Items</h2>
            {lines.length > 0 && (
              <span className="text-[13px] text-muted">
                {lines.length} item{lines.length === 1 ? "" : "s"}
              </span>
            )}
          </div>

          {lines.length === 0 ? (
            <p className="text-sm text-muted mt-2">
              No items added yet. Tap Add Items to pick from your stock list.
            </p>
          ) : (
            <div className="mt-3 space-y-3">
              {lines.map((line) => {
                const item = itemById.get(line.itemId);
                if (!item) return null;
                const avail = availableStock(state, item.id);
                const overStock =
                  isOwner && isOut && parseNum(line.qty) > avail;
                return (
                  <div
                    key={line.itemId}
                    className="border border-line rounded-card p-3.5"
                  >
                    <div className="flex items-start justify-between gap-3">
                      <p className="text-[15px] font-semibold text-ink leading-snug min-w-0">
                        {item.name}
                      </p>
                      <button
                        onClick={() =>
                          setLines((prev) =>
                            prev.filter((l) => l.itemId !== line.itemId)
                          )
                        }
                        aria-label={`Remove ${item.name}`}
                        className="shrink-0 w-10 h-10 -mr-1.5 -mt-1.5 rounded-full flex items-center justify-center text-muted active:bg-danger-soft active:text-danger"
                      >
                        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round">
                          <path d="M5 5l14 14M19 5L5 19" />
                        </svg>
                      </button>
                    </div>
                    <div
                      className={`grid gap-2 mt-2 ${isOwner ? "grid-cols-2" : "grid-cols-1"}`}
                    >
                      <label className="block">
                        <span className="block text-xs font-semibold text-muted mb-1">
                          Quantity ({item.unit})
                        </span>
                        <input
                          id={`qty-${item.id}`}
                          value={line.qty}
                          onChange={(e) =>
                            updateLine(item.id, { qty: e.target.value })
                          }
                          onFocus={(e) => e.target.select()}
                          placeholder="0"
                          type="number"
                          inputMode="decimal"
                          min="0"
                          step="any"
                          className={inputClass}
                        />
                      </label>
                      {isOwner && (
                        <label className="block">
                          <span className="block text-xs font-semibold text-muted mb-1">
                            Rate (₹)
                          </span>
                          <input
                            value={line.rate}
                            onChange={(e) =>
                              updateLine(item.id, { rate: e.target.value })
                            }
                            onFocus={(e) => e.target.select()}
                            placeholder="0"
                            type="number"
                            inputMode="decimal"
                            min="0"
                            step="any"
                            className={inputClass}
                          />
                        </label>
                      )}
                    </div>
                    {overStock && (
                      <p className="text-[13px] font-medium text-danger mt-2">
                        Only {formatQty(avail)} {item.unit} in stock.
                      </p>
                    )}
                    {isOwner && (
                      <div className="flex items-center justify-between mt-2.5">
                        <span className="text-[13px] text-muted">Line total</span>
                        <span className="text-[15px] font-bold text-ink">
                          {formatINR(lineTotal(line))}
                        </span>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          <Button
            variant="outline"
            onClick={() => setItemSheetOpen(true)}
            className="w-full mt-3"
          >
            <PlusIcon /> Add Items
          </Button>
        </Card>

        {/* Save bar (sticky above the bottom nav) */}
        <div className="sticky bottom-[76px] z-30 -mx-4 px-4 py-3 bg-paper/95 border-t border-line">
          {isOwner && (
            <div className="flex items-center justify-between mb-2.5 px-1">
              <span className="text-sm font-medium text-muted">Grand total</span>
              <span className="text-lg font-bold text-ink">
                {formatINR(grandTotal)}
              </span>
            </div>
          )}
          <Button
            onClick={save}
            disabled={saving || noWarehouse}
            variant={entryType === "store_out" ? "danger" : "primary"}
            className="w-full min-h-[54px] text-base"
          >
            {saving ? "Saving…" : `Save ${toggleLabel(entryType)} Entry`}
          </Button>
        </div>
      </div>

      <PartySheet
        open={partySheetOpen}
        onClose={() => setPartySheetOpen(false)}
        businessId={businessId}
        entryType={entryType}
        selectedId={partyId}
        onSelect={setPartyId}
      />
      <ItemPickerSheet
        open={itemSheetOpen}
        onClose={() => setItemSheetOpen(false)}
        businessId={businessId}
        entryType={entryType}
        lines={lines}
        onDone={setLines}
      />
    </div>
  );
}

function ChevronIcon() {
  return (
    <svg
      className="shrink-0 text-faint"
      width="18"
      height="18"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M9 6l6 6-6 6" />
    </svg>
  );
}

function PlusIcon() {
  return (
    <svg
      width="18"
      height="18"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.2"
      strokeLinecap="round"
    >
      <path d="M12 5v14M5 12h14" />
    </svg>
  );
}
