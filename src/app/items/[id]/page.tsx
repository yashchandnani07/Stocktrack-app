"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, use, useEffect, useMemo, useRef, useState } from "react";
import { Card, Chip, EmptyState } from "@/components/ui";
import ItemFormSheet from "@/components/items/ItemFormSheet";
import { formatDateTime, formatQty } from "@/lib/format";
import {
  DETAIL_PERIODS,
  computeItemDetail,
  detailPeriodRange,
  sameNameItems,
  type DetailPeriod,
  type ItemDetailData,
} from "@/lib/itemDetail";
import { downloadItemPdf } from "@/lib/itemPdf";
import { useStore } from "@/lib/store";

/**
 * Item detail screen (OWNER ONLY): "<Item> stock" with period +
 * warehouse filters, stock summary, entry history with the running
 * available-after-entry balance, a PDF report, and Stock In / Stock Out
 * actions prefilled with this item.
 *
 * Staff never reach this data: the page renders a blocked state without
 * computing anything, and GET /api/items/[id]/detail returns 403.
 *
 * Data paints instantly from the store snapshot (owner bootstrap holds
 * all items + entries, so it also works offline) and reconciles with
 * the owner-only API when online. The server copy is keyed by the
 * selection AND a mutation signature covering every same-name twin,
 * so any entry/item mutation (including editing the other warehouse's
 * twin, or a unit rename) immediately falls back to the fresh
 * store-computed view until the refetch lands — and stays there if
 * the refetch fails, never showing stale totals after a mutation.
 */

function SummaryStat({
  label,
  value,
  unit,
  tone,
}: {
  label: string;
  value: number;
  unit: string;
  tone?: string;
}) {
  return (
    <div className="min-w-0">
      <p className="text-[length:calc(11px_*_var(--st-font-scale,1))] font-semibold uppercase tracking-wide text-faint">
        {label}
      </p>
      <p className={`font-serif text-[length:calc(26px_*_var(--st-font-scale,1))] leading-8 font-normal mt-0.5 ${tone ?? "text-ink"}`}>
        {formatQty(value)}
        <span className="text-[length:calc(13px_*_var(--st-font-scale,1))] font-sans font-semibold text-muted ml-1.5">
          {unit}
        </span>
      </p>
    </div>
  );
}

function ItemDetail({ id }: { id: string }) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { state, permissions, hydrated } = useStore();
  const backHref = searchParams.get("from") === "items" ? "/items" : "/";

  const foundItem = state.items.find((i) => i.id === id) ?? null;
  const [editOpen, setEditOpen] = useState(false);
  // While the Edit sheet is open, keep rendering the last known item:
  // an optimistic delete removes it from the store, and unmounting the
  // sheet would lose the error if the server rejects the delete (409).
  const lastBaseRef = useRef(foundItem);
  if (foundItem) lastBaseRef.current = foundItem;
  const baseItem =
    foundItem ?? (editOpen ? lastBaseRef.current : null);

  // Deleted from the Edit sheet while viewing: leave once the sheet
  // closes. Gated on !editOpen so an optimistic delete that the server
  // rejects (409, item restored) does not navigate away mid-sheet.
  const hadItemRef = useRef(false);
  useEffect(() => {
    if (foundItem) hadItemRef.current = true;
    else if (hadItemRef.current && permissions.isOwner && !editOpen)
      router.push(backHref);
  }, [foundItem, permissions.isOwner, editOpen, router, backHref]);

  const [period, setPeriod] = useState<DetailPeriod>("all");
  // null = all warehouses; default is the item's own warehouse so the
  // summary matches the card that was tapped.
  const [warehouseId, setWarehouseId] = useState<string | null | undefined>(
    undefined
  );
  const effectiveWarehouse =
    warehouseId === undefined ? baseItem?.businessId ?? null : warehouseId;
  const [serverData, setServerData] = useState<{
    key: string;
    sig: string;
    data: ItemDetailData;
  } | null>(null);

  const computedData = useMemo(
    () =>
      permissions.isOwner && foundItem
        ? computeItemDetail(state, id, effectiveWarehouse, period)
        : null,
    [permissions.isOwner, foundItem, state, id, effectiveWarehouse, period]
  );
  const lastDataRef = useRef<ItemDetailData | null>(null);
  if (computedData) lastDataRef.current = computedData;
  const localData =
    computedData ?? (editOpen ? lastDataRef.current : null);

  const selectionKey = `${id}|${effectiveWarehouse ?? "all"}|${period}`;
  // Mutation signature over EVERY same-name twin (not just the base
  // item): editing the other warehouse's twin — opening stock, rename,
  // delete — or renaming a unit must invalidate the server copy and
  // re-trigger the fetch. A twin renamed/deleted away drops out of
  // the set, which also changes the signature.
  const twins = baseItem ? sameNameItems(state, baseItem) : [];
  const mutationSignature = [
    state.entries.length,
    ...[...twins]
      .sort((a, b) => a.id.localeCompare(b.id))
      .map(
        (i) =>
          `${i.id}:${i.name}:${i.unit}:${i.openingStock}:${i.availableStock ?? ""}`
      ),
  ].join("|");

  useEffect(() => {
    if (!hydrated || !permissions.isOwner || !baseItem) return;
    let cancelled = false;
    const { from, to } = detailPeriodRange(period);
    const params = new URLSearchParams({
      warehouse: effectiveWarehouse ?? "all",
    });
    if (from) params.set("from", from.toISOString());
    if (to) params.set("to", to.toISOString());
    fetch(`/api/items/${encodeURIComponent(id)}/detail?${params}`, {
      credentials: "same-origin",
    })
      .then(async (res) => {
        if (!res.ok || cancelled) return;
        const data = (await res.json()) as ItemDetailData;
        // Keyed by the signature this fetch was issued for: if a
        // mutation landed meanwhile, this copy no longer matches the
        // current signature and is never preferred over localData.
        if (!cancelled)
          setServerData({ key: selectionKey, sig: mutationSignature, data });
      })
      .catch(() => {
        /* offline: keep the store-computed view */
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hydrated, permissions.isOwner, selectionKey, mutationSignature]);

  if (!hydrated) {
    return <div className="px-4 pt-10 text-muted">Loading…</div>;
  }

  /* Staff: blocked, no inventory data computed or shown. */
  if (!permissions.isOwner) {
    return (
      <div className="px-4 pt-6">
        <Card>
          <EmptyState
            title="This screen is for the owner."
            message="Stock details are managed by the owner."
          />
          <div className="px-6 pb-8 flex justify-center">
            <Link
              href="/"
              className="min-h-[48px] px-5 rounded-full bg-ink text-paper font-semibold text-[length:calc(15px_*_var(--st-font-scale,1))] inline-flex items-center justify-center active:opacity-90"
            >
              Back to Stock
            </Link>
          </div>
        </Card>
      </div>
    );
  }

  if (!baseItem || !localData) {
    return (
      <div className="px-4 pt-6">
        <Card>
          <EmptyState
            title="Item not found."
            message="It may have been deleted."
          />
          <div className="px-6 pb-8 flex justify-center">
            <Link
              href={backHref}
              className="min-h-[48px] px-5 rounded-full bg-ink text-paper font-semibold text-[length:calc(15px_*_var(--st-font-scale,1))] inline-flex items-center justify-center active:opacity-90"
            >
              Go back
            </Link>
          </div>
        </Card>
      </div>
    );
  }

  // Prefer the server copy only while it matches the current selection
  // AND mutation signature, and unless its entries list was capped —
  // the store-computed list is complete. After any mutation the fresh
  // localData shows until the refetch lands (forever, if it fails).
  const data =
    serverData &&
    serverData.key === selectionKey &&
    serverData.sig === mutationSignature &&
    !serverData.data.truncated
      ? serverData.data
      : localData;
  const periodLabel =
    DETAIL_PERIODS.find((p) => p.id === period)?.label ?? "All";
  const warehouseName = (bid: string) =>
    state.businesses.find((b) => b.id === bid)?.name ?? bid;
  const warehouseLabel =
    effectiveWarehouse === null
      ? "All warehouses"
      : warehouseName(effectiveWarehouse);

  // Item row for the selected warehouse (for Edit + entry prefill). In
  // "all" mode, and when the selected warehouse has no same-name item,
  // fall back as noted per use below.
  const selectedItem =
    effectiveWarehouse === null
      ? baseItem
      : twins.find((i) => i.businessId === effectiveWarehouse) ?? null;
  const entryBusinessId = effectiveWarehouse ?? baseItem.businessId;
  const entryHref = (type: "store_in" | "store_out") => {
    const params = new URLSearchParams({ type, business: entryBusinessId });
    if (selectedItem) params.set("item", selectedItem.id);
    return `/entry/new?${params}`;
  };

  return (
    <div className="pb-20">
      {/* Header */}
      <header className="px-4 pt-4">
        <div className="flex items-center gap-2">
          <Link
            href={backHref}
            aria-label="Back"
            className="w-11 h-11 -ml-2 shrink-0 rounded-full flex items-center justify-center text-ink active:bg-card"
          >
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
              <path d="M15 5l-7 7 7 7" />
            </svg>
          </Link>
          <h1 className="flex-1 min-w-0 text-[length:calc(26px_*_var(--st-font-scale,1))] leading-8 font-normal text-ink break-words">
            {baseItem.name} stock
          </h1>
          {selectedItem && (
            <button
              onClick={() => setEditOpen(true)}
              className="shrink-0 min-h-[44px] px-4 rounded-full border border-line bg-card text-sm font-semibold text-ink active:bg-paper"
            >
              Edit
            </button>
          )}
        </div>
        <p className="text-[length:calc(13px_*_var(--st-font-scale,1))] text-muted mt-1 ml-11">
          {warehouseLabel}
          {baseItem.barcode ? ` · Barcode ${baseItem.barcode}` : ""}
        </p>
      </header>

      <div className="px-4 mt-5 space-y-5">
        {/* Filters */}
        <section className="space-y-2.5" aria-label="Filters">
          <div
            className="-mx-4 px-4 flex gap-2 overflow-x-auto pb-1"
            style={{ scrollbarWidth: "none" }}
            role="group"
            aria-label="Period"
          >
            {DETAIL_PERIODS.map((p) => (
              <Chip
                key={p.id}
                label={p.label}
                active={period === p.id}
                onClick={() => setPeriod(p.id)}
              />
            ))}
          </div>
          <div
            className="-mx-4 px-4 flex gap-2 overflow-x-auto pb-1"
            style={{ scrollbarWidth: "none" }}
            role="group"
            aria-label="Warehouse"
          >
            <Chip
              label="All warehouses"
              active={effectiveWarehouse === null}
              onClick={() => setWarehouseId(null)}
            />
            {state.businesses.map((b) => (
              <Chip
                key={b.id}
                label={b.name}
                active={effectiveWarehouse === b.id}
                onClick={() => setWarehouseId(b.id)}
              />
            ))}
          </div>
        </section>

        {/* Stock summary */}
        <Card className="p-4">
          <h2 className="text-[length:calc(16px_*_var(--st-font-scale,1))] font-bold text-ink">Stock Summary</h2>
          <div className="grid grid-cols-2 gap-x-3 gap-y-4 mt-3">
            <SummaryStat label="Opening Stock" value={data.opening} unit={data.unit} />
            <SummaryStat label="Remaining Stock" value={data.remaining} unit={data.unit} />
            <SummaryStat label="Total Stock In" value={data.totalIn} unit={data.unit} tone="text-accent" />
            <SummaryStat label="Total Stock Out" value={data.totalOut} unit={data.unit} tone="text-danger" />
          </div>
          {period !== "all" && (
            <p className="text-[length:calc(12px_*_var(--st-font-scale,1))] text-faint mt-3 pt-3 border-t border-line">
              Opening is the stock before {periodLabel.toLowerCase()}; totals
              and remaining are for {periodLabel.toLowerCase()}.
            </p>
          )}
        </Card>

        {/* Entries */}
        <section className="space-y-3">
          <div className="flex items-center justify-between gap-3">
            <h2 className="text-[length:calc(18px_*_var(--st-font-scale,1))] font-bold text-ink">
              All Entries{" "}
              <span className="text-muted font-semibold">
                ({data.entries.length})
              </span>
            </h2>
            <button
              onClick={() =>
                downloadItemPdf(data, {
                  periodLabel:
                    period === "all" ? "All time" : periodLabel,
                  warehouseLabel,
                })
              }
              className="shrink-0 min-h-[44px] px-4 rounded-full bg-ink text-paper inline-flex items-center gap-1.5 text-sm font-bold uppercase tracking-wide active:opacity-90"
            >
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                <path d="M12 4v11M7 11l5 5 5-5" />
                <path d="M4 20h16" />
              </svg>
              PDF Report
            </button>
          </div>

          {data.entries.length === 0 ? (
            <Card>
              <EmptyState
                title="No entries yet"
                message={
                  selectedItem === null
                    ? `${baseItem.name} is not in ${warehouseLabel} yet. Use Stock In below to add the first entry there.`
                    : period === "all"
                      ? "Stock In and Stock Out entries for this item will show here."
                      : `No entries ${periodLabel.toLowerCase()} in ${warehouseLabel}.`
                }
              />
            </Card>
          ) : (
            <div className="space-y-3">
              {data.entries.map((e) => {
                const isIn = e.type === "store_in";
                return (
                  <Link
                    key={e.entryId}
                    href={`/entry/${e.entryId}`}
                    className="block bg-card border border-line rounded-card shadow-card p-4 active:bg-paper"
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <p className="text-[length:calc(15px_*_var(--st-font-scale,1))] font-bold text-ink">
                          {isIn ? "Store In" : "Store Out"} {e.number}
                        </p>
                        <p className="text-[length:calc(13px_*_var(--st-font-scale,1))] text-muted mt-0.5">
                          {e.businessName} · {formatDateTime(e.date)}
                        </p>
                        <p className="text-[length:calc(13px_*_var(--st-font-scale,1))] text-muted">
                          Added by {e.addedBy}
                        </p>
                      </div>
                      <div className="shrink-0 text-right">
                        <p
                          className={`font-serif text-[length:calc(24px_*_var(--st-font-scale,1))] leading-7 font-normal ${
                            isIn ? "text-accent" : "text-danger"
                          }`}
                        >
                          {isIn ? "+" : "−"}
                          {formatQty(e.qty)}
                          <span className="text-[length:calc(12px_*_var(--st-font-scale,1))] font-sans font-semibold text-muted ml-1">
                            {data.unit}
                          </span>
                        </p>
                        <p className="text-[length:calc(12px_*_var(--st-font-scale,1))] font-semibold text-muted mt-0.5">
                          Available Stock{" "}
                          <span className="text-ink">
                            {formatQty(e.availableAfter)} {data.unit}
                          </span>
                        </p>
                      </div>
                    </div>
                  </Link>
                );
              })}
            </div>
          )}
        </section>
      </div>

      {/* Bottom actions, fixed above the bottom nav */}
      <div className="fixed inset-x-0 bottom-[calc(64px+env(safe-area-inset-bottom))] z-30 bg-paper/95 backdrop-blur border-t border-line print:hidden">
        <div className="mx-auto max-w-3xl px-4 py-3 grid grid-cols-2 gap-3">
          <Link
            href={entryHref("store_in")}
            className="min-h-[56px] rounded-card bg-accent text-onaccent flex items-center justify-center gap-2 text-[length:calc(16px_*_var(--st-font-scale,1))] font-bold active:bg-accent-dark"
          >
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
              <path d="M12 4v13M6 11l6 6 6-6" />
              <path d="M4 21h16" />
            </svg>
            Stock In
          </Link>
          <Link
            href={entryHref("store_out")}
            className="min-h-[56px] rounded-card bg-out text-white flex items-center justify-center gap-2 text-[length:calc(16px_*_var(--st-font-scale,1))] font-bold active:opacity-90"
          >
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
              <path d="M12 20V7M6 13l6-6 6 6" />
              <path d="M4 3h16" />
            </svg>
            Stock Out
          </Link>
        </div>
      </div>

      {editOpen && (
        <ItemFormSheet
          key={(selectedItem ?? baseItem).id}
          item={selectedItem ?? baseItem}
          onClose={() => setEditOpen(false)}
        />
      )}
    </div>
  );
}

export default function ItemDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = use(params);
  return (
    <Suspense
      fallback={<div className="px-4 pt-10 text-muted">Loading…</div>}
    >
      <ItemDetail id={id} />
    </Suspense>
  );
}
