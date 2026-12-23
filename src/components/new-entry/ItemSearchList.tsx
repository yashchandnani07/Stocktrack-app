"use client";

import { useMemo, useState } from "react";
import { useStore } from "@/lib/store";
import { formatQty } from "@/lib/format";
import type { Item } from "@/lib/types";
import {
  Button,
  EmptyState,
  ErrorBanner,
  Field,
  SearchInput,
  inputClass,
} from "@/components/ui";
import { makeLine, parseNum, type DraftLine } from "./shared";

/**
 * Full-page item search list for Stock In/Out (and the edit-entry
 * picker). Each row is minimal: item name + sub-line on the left, a
 * big quantity box on the right. Type the quantity directly in the
 * row — qty > 0 marks the item selected, clearing/zero unselects it.
 *
 * Sub-line: the OWNER sees the item's current available quantity in
 * this warehouse ("12 Piece", "0 Piece" when out) so they know what
 * is on hand while entering; it is the stock as-is and does not
 * project the typed quantity into it. STAFF must never see inventory
 * quantities, so their rows keep the unit only ("Piece") — and the
 * staff bootstrap payload carries no stock fields to show anyway
 * (see server/bootstrap.ts). Category is not shown. Search results
 * are only the matches, in relevance then name order — already-added
 * items appear in place with their quantity filled in, never pinned
 * above the results.
 */

function relevance(item: Item, q: string): number {
  const name = item.name.toLowerCase();
  if (name === q) return 0;
  if (name.startsWith(q)) return 1;
  if (name.split(/\s+/).some((w) => w.startsWith(q))) return 2;
  if (name.includes(q)) return 3;
  return 4; // barcode match
}

export default function ItemSearchList({
  businessId,
  lines,
  onLinesChange,
  autoFocusSearch = false,
}: {
  businessId: string;
  lines: DraftLine[];
  onLinesChange: (lines: DraftLine[]) => void;
  autoFocusSearch?: boolean;
}) {
  const { state, actions, permissions, online } = useStore();
  const isOwner = permissions.isOwner;
  const [search, setSearch] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [showAddItem, setShowAddItem] = useState(false);
  const [itemName, setItemName] = useState("");
  const [openingStock, setOpeningStock] = useState("");

  const businessItems = useMemo(
    () => state.items.filter((i) => i.businessId === businessId),
    [state.items, businessId]
  );

  const visibleItems = useMemo(() => {
    const q = search.trim().toLowerCase();
    const matches = q
      ? businessItems.filter(
          (i) =>
            i.name.toLowerCase().includes(q) ||
            i.barcode.toLowerCase().includes(q)
        )
      : businessItems;
    return [...matches].sort((a, b) => {
      if (q) {
        const byRelevance = relevance(a, q) - relevance(b, q);
        if (byRelevance !== 0) return byRelevance;
      }
      return a.name.localeCompare(b.name);
    });
  }, [businessItems, search]);

  const lineByItem = useMemo(
    () => new Map(lines.map((l) => [l.itemId, l])),
    [lines]
  );

  function setQty(item: Item, qty: string) {
    const existing = lineByItem.get(item.id);
    if (!existing) {
      if (qty.trim() === "") return;
      onLinesChange([...lines, { ...makeLine(item), qty }]);
      return;
    }
    if (qty.trim() === "") {
      // Clearing the box unselects the item.
      onLinesChange(lines.filter((l) => l.itemId !== item.id));
      return;
    }
    onLinesChange(
      lines.map((l) => (l.itemId === item.id ? { ...l, qty } : l))
    );
  }

  async function addItem() {
    if (busy) return;
    setBusy(true);
    const res = await actions.addItem({
      categoryId: null,
      name: itemName,
      barcode: "",
      unit: "Piece",
      openingStock: parseNum(openingStock),
    });
    setBusy(false);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    setError("");
    setItemName("");
    setOpeningStock("");
    setShowAddItem(false);
    // Show the new item as the top search result, selected with qty 1.
    setSearch(res.value.name);
    onLinesChange([...lines, makeLine(res.value, "1")]);
  }

  return (
    <div>
      <SearchInput
        value={search}
        onChange={setSearch}
        placeholder="Search items or barcode"
        autoFocus={autoFocusSearch}
      />
      <div className="mt-2">
        <ErrorBanner message={error} />
      </div>

      {visibleItems.length === 0 ? (
        <EmptyState
          title="No items found"
          message={
            search
              ? "Try a different search."
              : isOwner
                ? "Add a new item below."
                : "No items in this warehouse yet."
          }
        />
      ) : (
        <div className="mt-2 divide-y divide-line rounded-card border border-line bg-card overflow-hidden">
          {visibleItems.map((item) => {
            const qty = lineByItem.get(item.id)?.qty ?? "";
            const selected = parseNum(qty) > 0;
            return (
              <div
                key={item.id}
                className={`flex items-center gap-3 px-3.5 py-2 min-h-[64px] ${
                  selected ? "bg-accent-soft" : ""
                }`}
              >
                <button
                  type="button"
                  onClick={() =>
                    document.getElementById(`qty-${item.id}`)?.focus()
                  }
                  className="flex min-w-0 flex-1 items-center gap-2.5 text-left min-h-[48px]"
                  aria-label={`Enter quantity for ${item.name}`}
                >
                  <span
                    aria-hidden="true"
                    className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full border ${
                      selected
                        ? "border-accent bg-accent text-onaccent"
                        : "border-line text-transparent"
                    }`}
                  >
                    <svg
                      width="14"
                      height="14"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="3"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    >
                      <path d="M4 12.5l5 5L20 6.5" />
                    </svg>
                  </span>
                  <span className="min-w-0">
                    <span className="block truncate text-[length:calc(15px_*_var(--st-font-scale,1))] font-semibold leading-snug text-ink">
                      {item.name}
                    </span>
                    <span className="block truncate text-[length:calc(12px_*_var(--st-font-scale,1))] text-muted">
                      {permissions.canViewInventory &&
                      typeof item.availableStock === "number"
                        ? `${formatQty(item.availableStock)} ${item.unit}`
                        : item.unit}
                    </span>
                  </span>
                </button>
                <input
                  id={`qty-${item.id}`}
                  aria-label={`Quantity for ${item.name}`}
                  value={qty}
                  onChange={(e) => setQty(item, e.target.value)}
                  onFocus={(e) => e.target.select()}
                  placeholder="0"
                  type="number"
                  inputMode="decimal"
                  min="0"
                  step="any"
                  className={`min-h-[48px] w-[92px] shrink-0 rounded-xl border bg-paper px-2 text-center text-[length:calc(17px_*_var(--st-font-scale,1))] font-bold text-ink placeholder:text-faint outline-none ${
                    selected
                      ? "border-accent"
                      : "border-line focus:border-ink/40"
                  }`}
                />
              </div>
            );
          })}
        </div>
      )}

      {/* Add new item (owner, online) — name + opening stock only. */}
      {isOwner && online &&
        (showAddItem ? (
          <div className="mt-3 space-y-3 rounded-card border border-line bg-card p-4">
            <p className="text-[length:calc(15px_*_var(--st-font-scale,1))] font-bold text-ink">
              Add new item
            </p>
            <Field label="Item name">
              <input
                value={itemName}
                onChange={(e) => setItemName(e.target.value)}
                placeholder="Item name"
                autoFocus
                className={inputClass}
              />
            </Field>
            <Field label="Opening stock">
              <input
                value={openingStock}
                onChange={(e) => setOpeningStock(e.target.value)}
                placeholder="0"
                type="number"
                inputMode="decimal"
                min="0"
                step="any"
                className={inputClass}
              />
            </Field>
            <div className="flex gap-2">
              <Button onClick={addItem} className="flex-1" disabled={busy}>
                Add item
              </Button>
              <Button variant="outline" onClick={() => setShowAddItem(false)}>
                Cancel
              </Button>
            </div>
          </div>
        ) : (
          <Button
            variant="outline"
            onClick={() => setShowAddItem(true)}
            className="mt-3 w-full"
          >
            <PlusIcon /> Add new item
          </Button>
        ))}
    </div>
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
