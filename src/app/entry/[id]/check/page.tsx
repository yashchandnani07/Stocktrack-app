"use client";

import Link from "next/link";
import { use, useEffect, useMemo, useRef, useState } from "react";
import CheckBadge, { CheckStatusIcon } from "@/components/entry/CheckBadge";
import NotMatching from "@/components/entry/NotMatching";
import {
  Button,
  Card,
  EmptyState,
  ErrorBanner,
  SearchInput,
} from "@/components/ui";
import {
  checkDraftHasContent,
  clearCheckDraft,
  loadCheckDraft,
  saveCheckDraft,
} from "@/lib/checkDraft";
import { formatDateTime, formatQty } from "@/lib/format";
import { useStore } from "@/lib/store";
import {
  checkLine,
  checkSummaryText,
  differenceLabel,
  roundQty,
  summarizeCheck,
} from "@/lib/transferCheck";
import type { EntryCheckDetail } from "@/lib/types";

/**
 * Transfer checker screen: the receiver counts what actually arrived
 * for a Stock Out entry and records it.
 *
 * - One row per sent item: name + Sent qty on the left, a big
 *   Received qty box on the right (numeric keyboard).
 * - Fast paths: "All received as sent" fills everything; tapping a
 *   Sent chip fills that row; "Not received" sets 0.
 * - Extra items that arrived but were not on the entry can be added
 *   by search. Only item name/unit are shown — never stock totals,
 *   for staff or owner, on this screen.
 * - Counted quantities autosave as a per-user draft (Back / reload
 *   restores them; submit and logout clear them).
 * - Offline: counting still works and the draft saves, but Submit is
 *   blocked with a plain message. A check must be recorded against
 *   the entry as it stands on the server, in order with other
 *   checks, so it is not queued like an offline entry.
 * - Submitting never creates a Stock In entry and never changes
 *   stock. Re-checking is allowed; the latest check wins.
 */

interface SentLine {
  itemId: string;
  name: string;
  unit: string;
  sentQty: number;
}

interface ApiEntry {
  id: string;
  businessId: string;
  businessName: string;
  number: string;
  date: string;
  partyName: string | null;
  addedBy: string;
  lines: SentLine[];
}

function parseQty(value: string): number | null {
  if (value.trim() === "") return null;
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? roundQty(n) : null;
}

export default function CheckEntryPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = use(params);
  const { state, actions, permissions, currentStaff, hydrated, online } =
    useStore();
  const userId = state.session.authId;
  const isOwner = permissions.isOwner;

  const storeEntry = state.entries.find((e) => e.id === id) ?? null;
  // Any logged-in user may check any Stock Out entry. The entry may
  // not be in this login's bootstrap payload (another warehouse, no
  // warehouse assigned) — then the API copy below carries it.
  const storeAccessible = !!storeEntry && storeEntry.type === "store_out";
  // Entry detail screen visibility is narrower than checking: only
  // link back there when this login can actually open it.
  const detailAccessible =
    !!storeEntry &&
    (isOwner
      ? storeEntry.businessId === state.currentBusinessId
      : currentStaff !== null &&
        storeEntry.businessId === permissions.assignedBusinessId &&
        (storeEntry.addedBy === currentStaff.name ||
          storeEntry.type === "store_out"));

  const [apiEntry, setApiEntry] = useState<ApiEntry | null>(null);
  const [catalog, setCatalog] = useState<
    { id: string; name: string; unit: string; barcode: string }[] | null
  >(null);
  const [latest, setLatest] = useState<EntryCheckDetail | null>(null);
  const [entryChangedSinceCheck, setEntryChangedSinceCheck] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const [received, setReceived] = useState<Record<string, string>>({});
  const [extras, setExtras] = useState<{ itemId: string; qty: string }[]>([]);
  const [draftRestored, setDraftRestored] = useState(false);
  const [filledFromLastCheck, setFilledFromLastCheck] = useState(false);
  const [showAddExtra, setShowAddExtra] = useState(false);
  const [extraSearch, setExtraSearch] = useState("");
  const [error, setError] = useState("");
  const [confirmFillAll, setConfirmFillAll] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [result, setResult] = useState<EntryCheckDetail | null>(null);

  const initializedRef = useRef<string | null>(null);
  const touchedRef = useRef(false);
  const clientIdRef = useRef<string | null>(null);

  // Sent lines: store entry aggregated per item (instant, works
  // offline); the API copy replaces it when it loads.
  const sentLines: SentLine[] = useMemo(() => {
    if (apiEntry) return apiEntry.lines;
    if (!storeEntry) return [];
    const map = new Map<string, SentLine>();
    for (const line of storeEntry.lines) {
      const item = state.items.find((i) => i.id === line.itemId);
      const prev = map.get(line.itemId);
      if (prev) prev.sentQty = roundQty(prev.sentQty + line.qty);
      else
        map.set(line.itemId, {
          itemId: line.itemId,
          name: item?.name ?? "Deleted item",
          unit: item?.unit ?? "Piece",
          sentQty: line.qty,
        });
    }
    return [...map.values()];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [apiEntry, storeEntry?.id, state.items]);

  const businessId = apiEntry?.businessId ?? storeEntry?.businessId ?? null;
  const entryNumber = apiEntry?.number ?? storeEntry?.number ?? "";
  const businessName =
    apiEntry?.businessName ??
    state.businesses.find((b) => b.id === businessId)?.name ??
    "";
  const partyName =
    apiEntry?.partyName ??
    state.parties.find((p) => p.id === storeEntry?.partyId)?.name ??
    null;
  const addedBy = apiEntry?.addedBy ?? storeEntry?.addedBy ?? "";
  const entryDate = apiEntry?.date ?? storeEntry?.date ?? "";

  /* Restore the draft once the entry + login are known. */
  useEffect(() => {
    if (!hydrated || !userId || sentLines.length === 0) return;
    const key = `${userId}:${id}`;
    if (initializedRef.current === key) return;
    initializedRef.current = key;
    const draft = loadCheckDraft(userId, id);
    if (checkDraftHasContent(draft) && draft) {
      const sentIds = new Set(sentLines.map((l) => l.itemId));
      setReceived(
        Object.fromEntries(
          Object.entries(draft.received).filter(([itemId]) =>
            sentIds.has(itemId)
          )
        )
      );
      setExtras(draft.extras.filter((e) => !sentIds.has(e.itemId)));
      setDraftRestored(true);
      touchedRef.current = true;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hydrated, userId, id, sentLines.length]);

  /* Fresh latest check + sent lines from the server when reachable. */
  useEffect(() => {
    if (!hydrated || !permissions.canCheckEntries) return;
    let cancelled = false;
    fetch(`/api/entries/${id}/check`, {
      credentials: "same-origin",
      cache: "no-store",
    })
      .then(async (res) => {
        const body = await res.json().catch(() => null);
        if (cancelled) return;
        if (!res.ok || !body) {
          if (!storeAccessible) setLoadFailed(true);
          return;
        }
        setApiEntry(body.entry as ApiEntry);
        if (Array.isArray(body.catalog)) setCatalog(body.catalog);
        setLatest((body.latest as EntryCheckDetail | null) ?? null);
        setEntryChangedSinceCheck(body.entryChangedSinceCheck === true);
        if (body.latest) {
          const { lines: _l, id: _c, entryId: _e, ...summary } = body.latest;
          actions.applyEntryCheck(id, summary);
          // Re-check fast path: prefill from the last check, unless
          // the receiver already started counting (draft / typing).
          if (!touchedRef.current) {
            const check = body.latest as EntryCheckDetail;
            const sentIds = new Set(
              (body.entry as ApiEntry).lines.map((l) => l.itemId)
            );
            setReceived(
              Object.fromEntries(
                check.lines
                  .filter((l) => sentIds.has(l.itemId))
                  .map((l) => [l.itemId, String(l.receivedQty)])
              )
            );
            setExtras(
              check.lines
                .filter((l) => l.sentQty === 0 && !sentIds.has(l.itemId))
                .map((l) => ({ itemId: l.itemId, qty: String(l.receivedQty) }))
            );
            setFilledFromLastCheck(true);
          }
        }
      })
      .catch(() => {
        /* offline: store entry + draft still let the receiver count */
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, hydrated, permissions.canCheckEntries]);

  /* Autosave the draft on every change the receiver makes. */
  useEffect(() => {
    if (!userId || !touchedRef.current || result) return;
    const hasContent =
      Object.values(received).some((q) => q.trim() !== "") ||
      extras.length > 0;
    if (hasContent) saveCheckDraft(userId, id, { received, extras });
    else clearCheckDraft(userId, id);
  }, [received, extras, userId, id, result]);

  function markTouched() {
    touchedRef.current = true;
    clientIdRef.current = null; // edited: next submit is a new check
    setDraftRestored(false);
    setFilledFromLastCheck(false);
  }

  function setReceivedQty(itemId: string, qty: string) {
    markTouched();
    setReceived((prev) => ({ ...prev, [itemId]: qty }));
  }

  // Rows already counted with a quantity that differs from Sent.
  // "All received as sent" would overwrite those counts, so it asks
  // first; with nothing counted (or everything already matching) it
  // fills immediately.
  const differingCounted = sentLines.filter((l) => {
    const qty = parseQty(received[l.itemId] ?? "");
    return qty !== null && qty !== l.sentQty;
  }).length;

  function doFillAllReceived() {
    markTouched();
    setConfirmFillAll(false);
    setReceived(
      Object.fromEntries(sentLines.map((l) => [l.itemId, String(l.sentQty)]))
    );
    setError("");
  }

  function fillAllReceived() {
    if (differingCounted > 0) {
      setConfirmFillAll(true);
      return;
    }
    doFillAllReceived();
  }

  function addExtra(itemId: string) {
    markTouched();
    setExtras((prev) =>
      prev.some((e) => e.itemId === itemId)
        ? prev
        : [...prev, { itemId, qty: "" }]
    );
    setShowAddExtra(false);
    setExtraSearch("");
    setTimeout(
      () => document.getElementById(`extra-qty-${itemId}`)?.focus(),
      50
    );
  }

  // Extra-item catalog: API copy (entry warehouse, name/unit only)
  // when loaded, else this login's items for that warehouse.
  const catalogItems = useMemo(
    () =>
      catalog ??
      state.items
        .filter((i) => i.businessId === businessId)
        .map((i) => ({
          id: i.id,
          name: i.name,
          unit: i.unit,
          barcode: i.barcode,
        })),
    [catalog, state.items, businessId]
  );
  const catalogById = useMemo(
    () => new Map(catalogItems.map((i) => [i.id, i])),
    [catalogItems]
  );

  const extraCandidates = useMemo(() => {
    if (!businessId) return [];
    const taken = new Set([
      ...sentLines.map((l) => l.itemId),
      ...extras.map((e) => e.itemId),
    ]);
    const q = extraSearch.trim().toLowerCase();
    return catalogItems
      .filter((i) => !taken.has(i.id))
      .filter(
        (i) =>
          !q ||
          i.name.toLowerCase().includes(q) ||
          i.barcode.toLowerCase().includes(q)
      )
      .sort((a, b) => a.name.localeCompare(b.name))
      .slice(0, 30);
  }, [catalogItems, businessId, sentLines, extras, extraSearch]);

  const sentMatchForSearch = useMemo(() => {
    const q = extraSearch.trim().toLowerCase();
    if (!q) return null;
    return (
      sentLines.find((l) => l.name.toLowerCase().includes(q)) ?? null
    );
  }, [extraSearch, sentLines]);

  const countedCount = sentLines.filter(
    (l) => parseQty(received[l.itemId] ?? "") !== null
  ).length;
  const allCounted = sentLines.length > 0 && countedCount === sentLines.length;
  const extrasValid = extras.every((e) => {
    const qty = parseQty(e.qty);
    return qty !== null && qty > 0;
  });

  const preview = useMemo(() => {
    if (!allCounted || !extrasValid) return null;
    const lines = [
      ...sentLines.map((l) =>
        checkLine({
          itemId: l.itemId,
          name: l.name,
          unit: l.unit,
          sentQty: l.sentQty,
          receivedQty: parseQty(received[l.itemId] ?? "") ?? 0,
        })
      ),
      ...extras.map((e) => {
        const item = catalogById.get(e.itemId);
        return checkLine({
          itemId: e.itemId,
          name: item?.name ?? "Item",
          unit: item?.unit ?? "Piece",
          sentQty: 0,
          receivedQty: parseQty(e.qty) ?? 0,
        });
      }),
    ];
    return summarizeCheck(lines);
  }, [allCounted, extrasValid, sentLines, received, extras, catalogById]);

  // Live red "Not matching" list: counted rows that differ, plus
  // extra items with a quantity. Fixing a quantity removes its row.
  const liveNotMatching = useMemo(() => {
    const lines = sentLines
      .map((l) => {
        const qty = parseQty(received[l.itemId] ?? "");
        return qty === null
          ? null
          : checkLine({
              itemId: l.itemId,
              name: l.name,
              unit: l.unit,
              sentQty: l.sentQty,
              receivedQty: qty,
            });
      })
      .filter((l): l is NonNullable<typeof l> => l !== null);
    for (const e of extras) {
      const qty = parseQty(e.qty);
      if (qty === null || qty <= 0) continue;
      const item = catalogById.get(e.itemId);
      lines.push(
        checkLine({
          itemId: e.itemId,
          name: item?.name ?? "Item",
          unit: item?.unit ?? "Piece",
          sentQty: 0,
          receivedQty: qty,
        })
      );
    }
    return lines;
  }, [sentLines, received, extras, catalogById]);

  async function submit() {
    if (submitting) return;
    if (!allCounted) {
      setError(
        "Enter the received quantity for every item. Enter 0 if an item did not arrive."
      );
      return;
    }
    if (!extrasValid) {
      setError("Enter a quantity greater than zero for extra items, or remove them.");
      return;
    }
    if (!online) {
      setError(
        "No internet. Your counted quantities are saved on this phone. Connect to internet and tap Submit check again."
      );
      return;
    }
    setSubmitting(true);
    setError("");
    if (!clientIdRef.current) {
      clientIdRef.current =
        typeof crypto !== "undefined" && "randomUUID" in crypto
          ? crypto.randomUUID()
          : `c-${Date.now()}-${Math.random().toString(36).slice(2, 12)}`;
    }
    try {
      const res = await fetch(`/api/entries/${id}/check`, {
        method: "POST",
        credentials: "same-origin",
        cache: "no-store",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          lines: sentLines.map((l) => ({
            itemId: l.itemId,
            receivedQty: parseQty(received[l.itemId] ?? "") ?? 0,
          })),
          extras: extras.map((e) => ({
            itemId: e.itemId,
            receivedQty: parseQty(e.qty) ?? 0,
          })),
          clientId: clientIdRef.current,
        }),
      });
      const body = await res.json().catch(() => null);
      if (!res.ok || !body?.check) {
        setError(
          body?.error ??
            "Could not save the check. Your counted quantities are saved on this phone. Please try again."
        );
        return;
      }
      if (userId) clearCheckDraft(userId, id);
      actions.applyEntryCheck(id, body.summary);
      setLatest(body.check as EntryCheckDetail);
      setResult(body.check as EntryCheckDetail);
      window.scrollTo({ top: 0 });
    } catch {
      setError(
        "Could not reach the server. Your counted quantities are saved on this phone. Connect to internet and tap Submit check again."
      );
    } finally {
      setSubmitting(false);
    }
  }

  function checkAgain() {
    if (!result) return;
    const sentIds = new Set(sentLines.map((l) => l.itemId));
    setReceived(
      Object.fromEntries(
        result.lines
          .filter((l) => sentIds.has(l.itemId))
          .map((l) => [l.itemId, String(l.receivedQty)])
      )
    );
    setExtras(
      result.lines
        .filter((l) => l.sentQty === 0 && !sentIds.has(l.itemId))
        .map((l) => ({ itemId: l.itemId, qty: String(l.receivedQty) }))
    );
    touchedRef.current = false;
    clientIdRef.current = null;
    setResult(null);
    setError("");
    window.scrollTo({ top: 0 });
  }

  if (!hydrated) {
    return <div className="px-4 pt-10 text-muted">Loading…</div>;
  }

  const backLink = (
    <Link
      href={detailAccessible ? `/entry/${id}` : "/entry"}
      className="inline-flex items-center gap-1 min-h-[44px] -ml-1 pr-2 text-[length:calc(15px_*_var(--st-font-scale,1))] font-semibold text-accent active:opacity-70"
    >
      <svg
        width="18"
        height="18"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.4"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d="M15 5l-7 7 7 7" />
      </svg>
      {entryNumber ? `Stock Out · ${entryNumber}` : "Entry"}
    </Link>
  );

  if (!permissions.canCheckEntries) {
    return (
      <div className="px-4 pt-3">
        {backLink}
        <Card className="mt-2">
          <EmptyState
            title="Checking is not available for your login"
            message="Ask the owner to assign you a warehouse and the operator role."
          />
        </Card>
      </div>
    );
  }

  if (!storeAccessible && !apiEntry) {
    return (
      <div className="px-4 pt-3">
        {backLink}
        <Card className="mt-2">
          <EmptyState
            title={loadFailed ? "Entry not found" : "Loading…"}
            message={
              loadFailed
                ? "This Stock Out entry does not exist, or it is not in your warehouse."
                : undefined
            }
          />
        </Card>
      </div>
    );
  }

  /* ---------------- Result ---------------- */
  if (result) {
    const matched = result.status === "matched";
    return (
      <div className="px-4 pt-3 pb-24">
        {backLink}
        <h1 className="text-[length:calc(30px_*_var(--st-font-scale,1))] leading-9 font-normal text-ink mt-1">
          {matched ? "All matched" : "Mismatch found"}
        </h1>
        <p className="text-[length:calc(14px_*_var(--st-font-scale,1))] text-muted mt-1">
          Stock Out · {entryNumber}
          {businessName ? ` · ${businessName}` : ""}
          {partyName ? ` · ${partyName}` : ""}
        </p>

        <Card className="p-4 mt-4">
          <CheckBadge check={result} showDifferences />
          <p className="mt-2 text-[length:calc(13px_*_var(--st-font-scale,1))] text-muted">
            Checked by{" "}
            <span className="font-semibold text-ink">{result.checkedBy}</span>{" "}
            · {formatDateTime(result.checkedAt)}
          </p>
          <div className="mt-3 divide-y divide-line border-y border-line">
            {result.lines.map((line) => (
              <div
                key={line.itemId}
                className="flex items-center justify-between gap-3 py-2.5"
              >
                <span className="min-w-0">
                  <span className="block truncate text-[length:calc(15px_*_var(--st-font-scale,1))] font-semibold text-ink">
                    {line.name}
                  </span>
                  <span
                    className={`flex items-center gap-1 text-[length:calc(13px_*_var(--st-font-scale,1))] font-semibold ${
                      line.diff === 0 ? "text-accent" : "text-danger"
                    }`}
                  >
                    <CheckStatusIcon matched={line.diff === 0} />
                    {differenceLabel(line)}
                  </span>
                </span>
                <span className="shrink-0 text-right text-[length:calc(13px_*_var(--st-font-scale,1))] text-muted tabular-nums">
                  Sent{" "}
                  <span className="font-bold text-ink">
                    {formatQty(line.sentQty)}
                  </span>
                  {"  ·  "}Received{" "}
                  <span className="font-bold text-ink">
                    {formatQty(line.receivedQty)}
                  </span>{" "}
                  {line.unit}
                </span>
              </div>
            ))}
          </div>
          <p className="mt-3 text-[length:calc(13px_*_var(--st-font-scale,1))] text-muted">
            This check is saved on the entry. It does not add stock.
          </p>
        </Card>
        <NotMatching lines={result.lines} />

        <div className="mt-4 space-y-3">
          <Link
            href={detailAccessible ? `/entry/${id}` : "/entry"}
            className="flex min-h-[52px] w-full items-center justify-center rounded-full bg-ink px-6 text-[length:calc(15px_*_var(--st-font-scale,1))] font-semibold text-paper active:opacity-90"
          >
            Done
          </Link>
          <Button variant="outline" onClick={checkAgain} className="w-full">
            Check again
          </Button>
        </div>
      </div>
    );
  }

  /* ---------------- Checker form ---------------- */
  const summary = latest ?? storeEntry?.check ?? null;

  return (
    <div className="px-4 pt-3 pb-40">
      {backLink}
      <h1 className="text-[length:calc(30px_*_var(--st-font-scale,1))] leading-9 font-normal text-ink mt-1">
        Check received goods
      </h1>
      <p className="text-[length:calc(14px_*_var(--st-font-scale,1))] text-muted mt-1">
        Stock Out · {entryNumber}
        {businessName ? ` · ${businessName}` : ""}
        {partyName ? ` · ${partyName}` : ""}
      </p>
      <p className="text-[length:calc(13px_*_var(--st-font-scale,1))] text-muted">
        Sent by {addedBy}
        {entryDate ? ` · ${formatDateTime(entryDate)}` : ""}
      </p>

      <div className="mt-3 flex flex-wrap items-center gap-2">
        <CheckBadge check={summary} showDifferences />
        {summary && (
          <span className="text-[length:calc(13px_*_var(--st-font-scale,1))] text-muted">
            Last checked by {summary.checkedBy} ·{" "}
            {formatDateTime(summary.checkedAt)}
          </span>
        )}
      </div>

      {entryChangedSinceCheck && (
        <p className="mt-3 rounded-xl bg-amber-soft border border-amber/25 px-3.5 py-2.5 text-[length:calc(13px_*_var(--st-font-scale,1))] font-medium text-amber">
          This entry was changed after the last check. Please count again.
        </p>
      )}
      {draftRestored && (
        <p className="mt-3 rounded-xl bg-accent-soft border border-accent/25 px-3.5 py-2.5 text-[length:calc(13px_*_var(--st-font-scale,1))] font-medium text-accent">
          Your counted quantities from before are filled in.
        </p>
      )}
      {filledFromLastCheck && !draftRestored && (
        <p className="mt-3 rounded-xl bg-paper border border-line px-3.5 py-2.5 text-[length:calc(13px_*_var(--st-font-scale,1))] font-medium text-muted">
          Filled from the last check. Change anything that is different now.
        </p>
      )}
      {!online && (
        <p className="mt-3 rounded-xl bg-amber-soft border border-amber/25 px-3.5 py-2.5 text-[length:calc(13px_*_var(--st-font-scale,1))] font-medium text-amber">
          You are offline. Count now — quantities save on this phone.
          Submit needs internet.
        </p>
      )}

      <p className="mt-4 text-[length:calc(15px_*_var(--st-font-scale,1))] font-semibold text-ink">
        Count what arrived. Enter the received quantity for each item.
      </p>

      <Button onClick={fillAllReceived} className="mt-3 w-full">
        <svg
          width="18"
          height="18"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.6"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M4 12.5l5 5L20 6.5" />
        </svg>
        All received as sent
      </Button>

      {confirmFillAll && differingCounted > 0 && (
        <div className="mt-3 rounded-xl bg-amber-soft border border-amber/25 px-3.5 py-3">
          <p className="text-[length:calc(14px_*_var(--st-font-scale,1))] font-semibold text-ink">
            You already counted {differingCounted}{" "}
            {differingCounted === 1 ? "item" : "items"} differently.
            Replace your counted quantities with the sent quantities?
          </p>
          <div className="mt-2.5 flex flex-wrap gap-2">
            <button
              type="button"
              onClick={doFillAllReceived}
              className="inline-flex min-h-[48px] items-center rounded-full bg-ink px-5 text-[length:calc(14px_*_var(--st-font-scale,1))] font-bold text-paper active:opacity-90"
            >
              Replace counted quantities
            </button>
            <button
              type="button"
              onClick={() => setConfirmFillAll(false)}
              className="inline-flex min-h-[48px] items-center rounded-full border border-line bg-card px-5 text-[length:calc(14px_*_var(--st-font-scale,1))] font-bold text-ink active:bg-paper"
            >
              Keep my counts
            </button>
          </div>
        </div>
      )}

      <div className="mt-4 space-y-3">
        {sentLines.map((line) => {
          const value = received[line.itemId] ?? "";
          const qty = parseQty(value);
          const diff = qty === null ? null : roundQty(qty - line.sentQty);
          return (
            <Card key={line.itemId} className="p-3.5">
              <div className="flex items-start gap-3">
                <div className="min-w-0 flex-1">
                  <p className="text-[length:calc(16px_*_var(--st-font-scale,1))] font-bold leading-snug text-ink">
                    {line.name}
                  </p>
                  <p
                    className={`mt-0.5 text-[length:calc(13px_*_var(--st-font-scale,1))] font-semibold ${
                      diff === null
                        ? "text-muted"
                        : diff === 0
                          ? "text-accent"
                          : "text-danger"
                    }`}
                  >
                    {diff === null
                      ? "Not counted yet"
                      : differenceLabel(
                          checkLine({
                            itemId: line.itemId,
                            name: line.name,
                            unit: line.unit,
                            sentQty: line.sentQty,
                            receivedQty: qty ?? 0,
                          })
                        )}
                  </p>
                  <div className="mt-2 flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() =>
                        setReceivedQty(line.itemId, String(line.sentQty))
                      }
                      aria-label={`Fill received quantity for ${line.name} with sent quantity ${formatQty(line.sentQty)}`}
                      className="inline-flex min-h-[44px] items-center rounded-full border border-line bg-paper px-3.5 text-[length:calc(14px_*_var(--st-font-scale,1))] font-bold text-ink active:bg-accent-soft"
                    >
                      Sent {formatQty(line.sentQty)} {line.unit} · tap to fill
                    </button>
                    {value !== "0" && (
                      <button
                        type="button"
                        onClick={() => setReceivedQty(line.itemId, "0")}
                        aria-label={`Mark ${line.name} as not received`}
                        className="inline-flex min-h-[44px] items-center rounded-full border border-line bg-paper px-3.5 text-[length:calc(14px_*_var(--st-font-scale,1))] font-semibold text-muted active:bg-card"
                      >
                        Not received
                      </button>
                    )}
                  </div>
                </div>
                <div className="w-[136px] shrink-0">
                  <label
                    htmlFor={`received-qty-${line.itemId}`}
                    className="block text-center text-[length:calc(12px_*_var(--st-font-scale,1))] font-bold text-muted"
                  >
                    Received
                  </label>
                  <div className="mt-1 flex items-center gap-1.5">
                  <input
                    id={`received-qty-${line.itemId}`}
                    aria-label={`Received quantity for ${line.name}`}
                    value={value}
                    onChange={(e) =>
                      setReceivedQty(line.itemId, e.target.value)
                    }
                    onFocus={(e) => e.target.select()}
                    placeholder="—"
                    type="number"
                    inputMode="decimal"
                    min="0"
                    step="any"
                    className={`min-h-[56px] w-[88px] rounded-xl border bg-paper px-2 text-center text-[length:calc(19px_*_var(--st-font-scale,1))] font-bold text-ink placeholder:text-faint outline-none ${
                      diff === null
                        ? "border-line focus:border-ink/40"
                        : diff === 0
                          ? "border-accent"
                          : "border-danger"
                    }`}
                  />
                  <span className="text-[length:calc(14px_*_var(--st-font-scale,1))] font-semibold text-muted">
                    {line.unit}
                  </span>
                  </div>
                </div>
              </div>
            </Card>
          );
        })}

        {extras.map((extra) => {
          const item = catalogById.get(extra.itemId);
          const name = item?.name ?? "Item";
          const unit = item?.unit ?? "Piece";
          return (
            <Card key={extra.itemId} className="p-3.5 border-danger/40">
              <div className="flex items-start gap-3">
                <div className="min-w-0 flex-1">
                  <p className="text-[length:calc(16px_*_var(--st-font-scale,1))] font-bold leading-snug text-ink">
                    {name}
                  </p>
                  <p className="mt-0.5 text-[length:calc(13px_*_var(--st-font-scale,1))] font-semibold text-danger">
                    Extra item · not on this entry
                  </p>
                  <button
                    type="button"
                    onClick={() => {
                      markTouched();
                      setExtras((prev) =>
                        prev.filter((e) => e.itemId !== extra.itemId)
                      );
                    }}
                    aria-label={`Remove extra item ${name}`}
                    className="mt-1 inline-flex min-h-[44px] items-center rounded-full px-2 text-[length:calc(14px_*_var(--st-font-scale,1))] font-semibold text-danger active:opacity-70"
                  >
                    Remove
                  </button>
                </div>
                <div className="w-[136px] shrink-0">
                  <label
                    htmlFor={`extra-qty-${extra.itemId}`}
                    className="block text-center text-[length:calc(12px_*_var(--st-font-scale,1))] font-bold text-muted"
                  >
                    Received
                  </label>
                  <div className="mt-1 flex items-center gap-1.5">
                  <input
                    id={`extra-qty-${extra.itemId}`}
                    aria-label={`Received quantity for extra item ${name}`}
                    value={extra.qty}
                    onChange={(e) => {
                      markTouched();
                      setExtras((prev) =>
                        prev.map((x) =>
                          x.itemId === extra.itemId
                            ? { ...x, qty: e.target.value }
                            : x
                        )
                      );
                    }}
                    onFocus={(e) => e.target.select()}
                    placeholder="—"
                    type="number"
                    inputMode="decimal"
                    min="0"
                    step="any"
                    className="min-h-[56px] w-[88px] rounded-xl border border-danger bg-paper px-2 text-center text-[length:calc(19px_*_var(--st-font-scale,1))] font-bold text-ink placeholder:text-faint outline-none"
                  />
                  <span className="text-[length:calc(14px_*_var(--st-font-scale,1))] font-semibold text-muted">
                    {unit}
                  </span>
                  </div>
                </div>
              </div>
            </Card>
          );
        })}
      </div>

      {/* Live red section: mismatched products, as quantities are
          entered. Disappears when everything counted matches. */}
      <NotMatching lines={liveNotMatching} />

      {/* Extra item arrived that was not on the entry (secondary) */}
      {showAddExtra ? (
        <Card className="p-3.5 mt-4">
          <p className="text-[length:calc(15px_*_var(--st-font-scale,1))] font-bold text-ink">
            Add extra item
          </p>
          <p className="text-[length:calc(13px_*_var(--st-font-scale,1))] text-muted mt-0.5 mb-3">
            Something arrived that is not on this entry. Search and tap it.
          </p>
          <SearchInput
            value={extraSearch}
            onChange={setExtraSearch}
            placeholder="Search items or barcode"
            autoFocus
          />
          {sentMatchForSearch && (
            <p className="mt-2 text-[length:calc(13px_*_var(--st-font-scale,1))] font-medium text-muted">
              {sentMatchForSearch.name} is already on this entry — enter its
              received quantity above.
            </p>
          )}
          <div className="mt-2 divide-y divide-line">
            {extraCandidates.length === 0 ? (
              <p className="py-4 text-center text-[length:calc(14px_*_var(--st-font-scale,1))] text-muted">
                No items found.
              </p>
            ) : (
              extraCandidates.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => addExtra(item.id)}
                  aria-label={`Add extra item ${item.name}`}
                  className="flex min-h-[56px] w-full items-center justify-between gap-3 px-1 py-2 text-left active:bg-paper"
                >
                  <span className="min-w-0">
                    <span className="block truncate text-[length:calc(15px_*_var(--st-font-scale,1))] font-semibold text-ink">
                      {item.name}
                    </span>
                    <span className="block text-[length:calc(12px_*_var(--st-font-scale,1))] text-muted">
                      {item.unit}
                    </span>
                  </span>
                  <span className="shrink-0 rounded-full bg-ink px-4 py-2 text-[length:calc(13px_*_var(--st-font-scale,1))] font-bold text-paper">
                    Add
                  </span>
                </button>
              ))
            )}
          </div>
          <Button
            variant="outline"
            onClick={() => {
              setShowAddExtra(false);
              setExtraSearch("");
            }}
            className="mt-3 w-full"
          >
            Cancel
          </Button>
        </Card>
      ) : (
        <Button
          variant="outline"
          onClick={() => setShowAddExtra(true)}
          className="mt-4 w-full"
        >
          <svg
            width="18"
            height="18"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.4"
            strokeLinecap="round"
            aria-hidden="true"
          >
            <path d="M12 5v14M5 12h14" />
          </svg>
          Add extra item
        </Button>
      )}

      <div className="mt-4">
        <ErrorBanner message={error} />
      </div>

      {/* Sticky submit bar above the bottom nav */}
      <div
        className="fixed inset-x-0 z-30 bg-paper border-t border-line print:hidden"
        style={{ bottom: "calc(64px + env(safe-area-inset-bottom))" }}
      >
        <div className="mx-auto max-w-3xl px-4 py-3">
          <p
            aria-live="polite"
            className={`mb-2 text-center text-[length:calc(14px_*_var(--st-font-scale,1))] font-bold ${
              preview
                ? preview.status === "matched"
                  ? "text-accent"
                  : "text-danger"
                : "text-muted"
            }`}
          >
            {preview
              ? preview.status === "matched"
                ? "All matched"
                : `Mismatch · ${checkSummaryText(preview)}`
              : `${countedCount} of ${sentLines.length} items counted`}
          </p>
          <Button
            onClick={submit}
            disabled={submitting}
            className="w-full"
          >
            {submitting ? "Saving check…" : "Submit check"}
          </Button>
        </div>
      </div>
    </div>
  );
}
