"use client";

import { Suspense, useEffect, useMemo, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { nextEntryNumber, useStore } from "@/lib/store";
import { formatQty, toDateInputValue } from "@/lib/format";
import type { EntryType } from "@/lib/types";
import {
  clearEntryDraft,
  draftHasContent,
  loadEntryDraft,
  saveEntryDraft,
} from "@/lib/entryDraft";
import { Button, ErrorBanner, Field, inputClass } from "@/components/ui";
import PartySheet from "@/components/new-entry/PartySheet";
import ItemSearchList from "@/components/new-entry/ItemSearchList";
import {
  linesQtyTotal,
  makeLine,
  parseNum,
  type DraftLine,
} from "@/components/new-entry/shared";

/**
 * Stock In / Stock Out: the item search IS the page. Rows show name +
 * available qty/unit (owner; unit only for staff) with a quantity box
 * on the right; party/date/number live in a
 * collapsed details row so as many items as possible stay visible.
 * The in-progress entry autosaves as a draft (per user + type +
 * warehouse) on every change and is restored exactly on return —
 * Back never loses typed quantities. Draft clears only on successful
 * save, explicit discard, or logout.
 */

const TITLES: Record<EntryType, string> = {
  store_in: "Stock In",
  store_out: "Stock Out",
};

const HELPERS: Record<EntryType, string> = {
  store_in: "Stock coming into the store. This adds to your stock.",
  store_out: "Stock going out of the store. This reduces your stock.",
};

const NUMBER_LABEL: Record<EntryType, string> = {
  store_in: "Stock in number",
  store_out: "Stock out number",
};

function isEntryType(v: string | null): v is EntryType {
  return v === "store_in" || v === "store_out";
}

function timeInputValue(d: Date): string {
  const pad = (v: number) => String(v).padStart(2, "0");
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export default function NewEntryPage() {
  return (
    <Suspense fallback={<div className="px-4 pt-10 text-muted">Loading…</div>}>
      <NewEntryForm />
    </Suspense>
  );
}

function NewEntryForm() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { state, actions, permissions, hydrated, online } = useStore();
  const isOwner = permissions.isOwner;
  const userId = state.session.authId;

  const businessId = isOwner
    ? state.currentBusinessId
    : permissions.assignedBusinessId ?? state.currentBusinessId;
  const business =
    state.businesses.find((b) => b.id === businessId) ?? state.businesses[0];
  const noWarehouse = !isOwner && !permissions.assignedBusinessId;

  const [entryType, setEntryType] = useState<EntryType>("store_in");
  const [lines, setLines] = useState<DraftLine[]>([]);
  const [partyId, setPartyId] = useState<string | null>(null);
  const [date, setDate] = useState(() => toDateInputValue(new Date()));
  const [time, setTime] = useState(() => timeInputValue(new Date()));
  const [numberOverride, setNumberOverride] = useState<string | null>(null);
  const [editingNumber, setEditingNumber] = useState(false);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [partySheetOpen, setPartySheetOpen] = useState(false);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [ready, setReady] = useState(false);
  const [restored, setRestored] = useState(false);
  const [confirmDiscard, setConfirmDiscard] = useState(false);

  const focusItemId = useRef<string | null>(null);
  /** Draft key currently loaded into the form (user:type:warehouse). */
  const loadedKeyRef = useRef<string | null>(null);
  /** True once the user changes anything; gates autosave so loading a
   *  draft (or discarding/saving) never re-writes storage. */
  const dirtyRef = useRef(false);
  const paramsRef = useRef<{ party: string | null; item: string | null }>({
    party: null,
    item: null,
  });

  const draftKey =
    userId && businessId ? `${userId}:${entryType}:${businessId}` : null;

  /**
   * Load the draft for (type, warehouse) into the form, or fresh
   * defaults when there is none. URL party/item params (first load
   * only) merge on top of the draft.
   */
  function loadDraftFor(
    type: EntryType,
    bizId: string,
    applyParams: boolean
  ) {
    if (!userId || !bizId) return;
    const draft = loadEntryDraft(userId, type, bizId);
    let nextLines: DraftLine[] = (draft?.lines ?? []).filter((l) =>
      state.items.some((i) => i.id === l.itemId && i.businessId === bizId)
    );
    let nextPartyId: string | null =
      draft?.partyId &&
      state.parties.some(
        (p) => p.id === draft.partyId && p.businessId === bizId
      )
        ? draft.partyId
        : null;
    let paramsApplied = false;

    if (applyParams) {
      const { party: partyParam, item: itemParam } = paramsRef.current;
      if (
        partyParam &&
        state.parties.some(
          (p) => p.id === partyParam && p.businessId === bizId
        )
      ) {
        nextPartyId = partyParam;
        paramsApplied = true;
      }
      if (itemParam) {
        const item = state.items.find(
          (i) => i.id === itemParam && i.businessId === bizId
        );
        if (item) {
          if (!nextLines.some((l) => l.itemId === item.id)) {
            nextLines = [...nextLines, makeLine(item)];
            paramsApplied = true;
          }
          focusItemId.current = item.id;
        }
      }
    }

    setLines(nextLines);
    setPartyId(nextPartyId);
    setDate(draft?.date || toDateInputValue(new Date()));
    setTime(draft?.time || timeInputValue(new Date()));
    setNumberOverride(draft?.numberOverride ?? null);
    setEditingNumber(false);
    setRestored(draftHasContent(draft));
    setConfirmDiscard(false);
    loadedKeyRef.current = `${userId}:${type}:${bizId}`;
    dirtyRef.current = paramsApplied;
  }

  // Initialise once from the URL after hydration (session/business
  // known then), then load that type+warehouse draft.
  useEffect(() => {
    if (!hydrated || ready || !userId) return;
    const requested = searchParams.get("type");
    let type: EntryType = isEntryType(requested) ? requested : "store_in";
    if (!permissions.allowedEntryTypes.includes(type)) type = "store_in";

    // ?business=<id> (owner only, e.g. from the item detail screen's
    // warehouse filter): switch the working warehouse first so the
    // draft/prefill resolve in that warehouse. Staff stay locked to
    // their assigned warehouse; the param is ignored for them.
    let targetBusinessId = businessId;
    const businessParam = searchParams.get("business");
    if (
      isOwner &&
      businessParam &&
      businessParam !== businessId &&
      state.businesses.some((b) => b.id === businessParam)
    ) {
      actions.setBusiness(businessParam);
      targetBusinessId = businessParam;
    }

    paramsRef.current = {
      party: searchParams.get("party"),
      item: searchParams.get("item"),
    };
    setEntryType(type);
    loadDraftFor(type, targetBusinessId, true);
    setReady(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hydrated, userId]);

  // Warehouse or login changed under us (e.g. business switcher in
  // another tab, refetch): load that warehouse's draft instead of
  // carrying lines across.
  useEffect(() => {
    if (!ready || !draftKey) return;
    if (loadedKeyRef.current !== draftKey) {
      loadDraftFor(entryType, businessId, false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, draftKey]);

  // Autosave on EVERY change once the user has touched the form.
  useEffect(() => {
    if (!ready || !userId || !businessId) return;
    if (loadedKeyRef.current !== draftKey || !dirtyRef.current) return;
    saveEntryDraft(userId, entryType, businessId, {
      lines,
      partyId,
      date,
      time,
      numberOverride,
    });
  }, [
    ready,
    userId,
    businessId,
    draftKey,
    entryType,
    lines,
    partyId,
    date,
    time,
    numberOverride,
  ]);

  // Focus the preselected item's quantity box.
  useEffect(() => {
    if (!ready || !focusItemId.current) return;
    const el = document.getElementById(`qty-${focusItemId.current}`);
    if (el) {
      el.scrollIntoView({ block: "center" });
      el.focus();
      if (el instanceof HTMLInputElement) el.select();
    }
    focusItemId.current = null;
  }, [ready, lines]);

  const toggleTypes: EntryType[] = ["store_in", "store_out"];
  const toggleLabel = (t: EntryType): string =>
    t === "store_in" ? "Stock In" : "Stock Out";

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
  const selectedLines = useMemo(
    () => lines.filter((l) => parseNum(l.qty) > 0),
    [lines]
  );
  const totalQty = linesQtyTotal(selectedLines);
  const hasContent =
    lines.some((l) => l.qty.trim() !== "") ||
    partyId !== null ||
    (numberOverride !== null && numberOverride.trim() !== "");

  function markDirty() {
    dirtyRef.current = true;
    setRestored(false);
  }

  function switchType(type: EntryType) {
    if (type === entryType) return;
    setEntryType(type);
    setError("");
    // Each type keeps its own draft; the current one is already
    // autosaved, so just load the other type's.
    loadDraftFor(type, businessId, false);
  }

  function discardDraft() {
    if (userId && businessId)
      clearEntryDraft(userId, entryType, businessId);
    dirtyRef.current = false;
    setLines([]);
    setPartyId(null);
    setDate(toDateInputValue(new Date()));
    setTime(timeInputValue(new Date()));
    setNumberOverride(null);
    setEditingNumber(false);
    setRestored(false);
    setConfirmDiscard(false);
    setError("");
  }

  async function save() {
    if (saving) return;
    setError("");

    if (noWarehouse) {
      setError("No warehouse assigned. Ask the owner to assign one.");
      return;
    }
    if (selectedLines.length === 0) {
      setError("Add at least one item.");
      return;
    }
    const when = new Date(`${date}T${time || "00:00"}`);
    if (!date || Number.isNaN(when.getTime())) {
      setError("Select a valid date and time.");
      setDetailsOpen(true);
      return;
    }

    setSaving(true);
    const res = await actions.addEntry({
      type: entryType,
      partyId,
      lines: selectedLines.map((l) => ({
        itemId: l.itemId,
        qty: parseNum(l.qty),
      })),
      date: when.toISOString(),
      number:
        isOwner && numberOverride?.trim() ? numberOverride.trim() : undefined,
    });
    if (!res.ok) {
      setSaving(false);
      setError(res.error);
      window.scrollTo({ top: 0, behavior: "smooth" });
      return;
    }
    // Saved: the draft has done its job.
    if (userId && businessId)
      clearEntryDraft(userId, entryType, businessId);
    dirtyRef.current = false;
    router.push(isOwner ? "/entry" : "/");
  }

  if (!hydrated || !ready) {
    return <div className="px-4 pt-10 text-muted">Loading…</div>;
  }

  const detailsSummary = [
    // Stock Out shows the party selector up front (below), so the
    // collapsed row only carries date + number there.
    ...(entryType === "store_out"
      ? []
      : [party ? party.name : "Select party"]),
    date === toDateInputValue(new Date()) ? "Today" : date,
    entryNumber,
  ].join(" · ");

  const partySelector = (label: string) => (
    <div>
      <span className="mb-1.5 block text-sm font-semibold text-ink">
        {label}
      </span>
      <button
        onClick={() => setPartySheetOpen(true)}
        aria-label={party ? `Party: ${party.name}` : "Select party"}
        className="flex min-h-[52px] w-full items-center justify-between gap-3 rounded-xl border border-line bg-card px-4 text-left active:bg-paper"
      >
        <span
          className={`truncate text-[length:calc(15px_*_var(--st-font-scale,1))] ${
            party ? "font-semibold text-ink" : "text-faint"
          }`}
        >
          {party ? party.name : "Select party"}
        </span>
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
      </button>
      {party && (
        <button
          onClick={() => {
            markDirty();
            setPartyId(null);
          }}
          className="min-h-[40px] text-sm font-semibold text-muted"
        >
          Clear party
        </button>
      )}
    </div>
  );

  return (
    <div className="px-4 pt-4">
      {/* Header with visible back button. Going back keeps the draft. */}
      <div className="flex items-center gap-2.5">
        <button
          onClick={() => router.back()}
          aria-label="Back"
          className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full border border-line bg-card text-ink active:bg-accent-soft"
        >
          <svg
            width="22"
            height="22"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.2"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path d="M15 5l-7 7 7 7" />
          </svg>
        </button>
        <div className="min-w-0">
          <h1 className="text-[length:calc(30px_*_var(--st-font-scale,1))] leading-9 font-normal text-ink">
            {TITLES[entryType]}
          </h1>
          <p className="truncate text-sm text-muted">
            {isOwner ? business?.name : `Warehouse: ${business?.name ?? ""}`}
          </p>
        </div>
      </div>

      <div className="mt-3 space-y-3">
        <ErrorBanner message={error} />
        {noWarehouse && (
          <ErrorBanner message="No warehouse assigned. Ask the owner to assign one before making entries." />
        )}

        {(restored || hasContent) && !confirmDiscard && (
          <div className="flex items-center justify-between gap-3 px-1">
            <span className="text-[length:calc(13px_*_var(--st-font-scale,1))] font-medium text-muted">
              {restored ? "Draft restored" : "Draft saved on this phone"}
            </span>
            <button
              onClick={() => setConfirmDiscard(true)}
              className="min-h-[40px] shrink-0 text-[length:calc(13px_*_var(--st-font-scale,1))] font-semibold text-danger"
            >
              Discard draft
            </button>
          </div>
        )}
        {confirmDiscard && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-danger/25 bg-danger-soft px-4 py-2">
            <span className="text-sm font-medium text-ink">
              Discard this draft?
            </span>
            <span className="flex gap-2">
              <button
                onClick={discardDraft}
                className="min-h-[44px] px-3 text-sm font-bold text-danger"
              >
                Yes, discard
              </button>
              <button
                onClick={() => setConfirmDiscard(false)}
                className="min-h-[44px] px-3 text-sm font-semibold text-ink"
              >
                Keep
              </button>
            </span>
          </div>
        )}

        {/* Entry type toggle */}
        <div>
          <div className="grid grid-cols-2 gap-1 rounded-2xl border border-line bg-card p-1">
            {toggleTypes.map((t) => (
              <button
                key={t}
                onClick={() => switchType(t)}
                className={`min-h-[48px] rounded-xl text-[length:calc(15px_*_var(--st-font-scale,1))] font-semibold ${
                  entryType === t
                    ? t === "store_out"
                      ? "bg-out text-white"
                      : "bg-accent text-onaccent"
                    : "text-muted active:bg-paper"
                }`}
              >
                {toggleLabel(t)}
              </button>
            ))}
          </div>
          <p className="mt-1.5 px-1 text-[length:calc(13px_*_var(--st-font-scale,1))] text-muted">
            {HELPERS[entryType]}
          </p>
          {!online && (
            <p className="mt-1 px-1 text-[length:calc(13px_*_var(--st-font-scale,1))] text-muted">
              You are offline. This entry will be saved on this phone and
              synced when you are online.
            </p>
          )}
        </div>

        {/* Stock Out: party / destination up front — who the goods
            are going to matters for the receiver check, so it is not
            buried in the collapsed details. Still optional. */}
        {entryType === "store_out" && (
          <div className="rounded-card border border-line bg-card px-4 py-3.5">
            {partySelector("Party / destination (optional)")}
          </div>
        )}

        {/* Date / number (and party for Stock In), collapsed so
            items get the page. */}
        <div className="rounded-card border border-line bg-card">
          <button
            onClick={() => setDetailsOpen((v) => !v)}
            aria-expanded={detailsOpen}
            className="flex min-h-[52px] w-full items-center justify-between gap-3 px-4 text-left active:bg-paper"
          >
            <span className="min-w-0">
              <span className="block text-[length:calc(12px_*_var(--st-font-scale,1))] font-semibold uppercase tracking-wide text-faint">
                Entry details
              </span>
              <span className="block truncate text-[length:calc(15px_*_var(--st-font-scale,1))] font-semibold text-ink">
                {detailsSummary}
              </span>
            </span>
            <svg
              className={`shrink-0 text-faint transition-transform ${detailsOpen ? "rotate-90" : ""}`}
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
          </button>

          {detailsOpen && (
            <div className="space-y-4 border-t border-line px-4 py-4">
              <div className="grid grid-cols-2 gap-3">
                <Field label="Date">
                  <input
                    type="date"
                    value={date}
                    onChange={(e) => {
                      markDirty();
                      setDate(e.target.value);
                    }}
                    className={inputClass}
                  />
                </Field>
                <Field label="Time">
                  <input
                    type="time"
                    value={time}
                    onChange={(e) => {
                      markDirty();
                      setTime(e.target.value);
                    }}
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
                      onChange={(e) => {
                        markDirty();
                        setNumberOverride(e.target.value);
                      }}
                      onKeyDown={(e) =>
                        e.key === "Enter" && setEditingNumber(false)
                      }
                      autoFocus
                      onFocus={(e) => e.target.select()}
                      aria-label={NUMBER_LABEL[entryType]}
                      className="min-h-[44px] w-28 rounded-xl border border-accent bg-card px-3 text-right text-[length:calc(15px_*_var(--st-font-scale,1))] font-semibold text-ink outline-none"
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
                    <span className="text-[length:calc(15px_*_var(--st-font-scale,1))] font-bold text-ink">
                      {entryNumber}
                    </span>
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
              {entryType === "store_in" && partySelector("Party (optional)")}
            </div>
          )}
        </div>

        {/* Item search: the whole page. Qty typed in each row. */}
        <ItemSearchList
          businessId={businessId}
          lines={lines}
          onLinesChange={(next) => {
            markDirty();
            setLines(next);
          }}
        />

        {/* Sticky summary + Save, above the bottom nav. */}
        <div className="sticky bottom-[calc(64px+env(safe-area-inset-bottom))] z-30 -mx-4 border-t border-line bg-paper/95 px-4 py-3">
          <div className="mb-2.5 flex items-center justify-between px-1">
            <span className="text-sm font-medium text-muted">
              {selectedLines.length} item
              {selectedLines.length === 1 ? "" : "s"} · Total qty
            </span>
            <span className="text-lg font-bold text-ink">
              {formatQty(totalQty)}
            </span>
          </div>
          <Button
            onClick={save}
            disabled={saving || noWarehouse}
            variant={entryType === "store_out" ? "danger" : "primary"}
            className="min-h-[54px] w-full text-base"
          >
            {saving ? "Saving…" : `Save ${toggleLabel(entryType)} Entry`}
          </Button>
        </div>
      </div>

      <PartySheet
        open={partySheetOpen}
        onClose={() => setPartySheetOpen(false)}
        businessId={businessId}
        selectedId={partyId}
        onSelect={(id) => {
          markDirty();
          setPartyId(id);
        }}
      />
    </div>
  );
}
