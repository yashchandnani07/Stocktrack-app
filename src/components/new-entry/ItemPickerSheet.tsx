"use client";

import { useEffect, useMemo, useState } from "react";
import {
  availableStock,
  categoryItemCount,
  useStore,
} from "@/lib/store";
import { formatINR, formatQty } from "@/lib/format";
import type { EntryType } from "@/lib/types";
import {
  Button,
  Chip,
  EmptyState,
  ErrorBanner,
  Field,
  SearchInput,
  Sheet,
  inputClass,
} from "@/components/ui";
import {
  defaultRate,
  linesTotal,
  makeLine,
  parseNum,
  type DraftLine,
} from "./shared";

export default function ItemPickerSheet({
  open,
  onClose,
  businessId,
  entryType,
  lines,
  onDone,
}: {
  open: boolean;
  onClose: () => void;
  businessId: string;
  entryType: EntryType;
  lines: DraftLine[];
  onDone: (lines: DraftLine[]) => void;
}) {
  const { state, actions, permissions, online } = useStore();
  const isOwner = permissions.isOwner;

  // Draft edits live in the sheet until Done is tapped.
  const [draft, setDraft] = useState<DraftLine[]>(lines);
  const [search, setSearch] = useState("");
  const [categoryId, setCategoryId] = useState<string | null>(null); // null = All Items
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const [showAddCategory, setShowAddCategory] = useState(false);
  const [newCategoryName, setNewCategoryName] = useState("");

  const [showAddItem, setShowAddItem] = useState(false);
  const [itemName, setItemName] = useState("");
  const [itemCategoryId, setItemCategoryId] = useState<string>("");
  const [purchasePrice, setPurchasePrice] = useState("");
  const [salePrice, setSalePrice] = useState("");
  const [openingStock, setOpeningStock] = useState("");

  useEffect(() => {
    if (open) {
      setDraft(lines);
      setSearch("");
      setCategoryId(null);
      setError("");
      setShowAddCategory(false);
      setShowAddItem(false);
    }
    // Only re-seed when the sheet opens, not on every parent line change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const categories = useMemo(
    () =>
      state.categories
        .filter((c) => c.businessId === businessId)
        .sort((a, b) => a.name.localeCompare(b.name)),
    [state.categories, businessId]
  );
  const categoryName = useMemo(() => {
    const map = new Map(categories.map((c) => [c.id, c.name]));
    return (id: string | null) => (id ? map.get(id) ?? "" : "");
  }, [categories]);

  const businessItems = useMemo(
    () => state.items.filter((i) => i.businessId === businessId),
    [state.items, businessId]
  );

  const visibleItems = useMemo(() => {
    const q = search.trim().toLowerCase();
    return businessItems
      .filter((i) => !categoryId || i.categoryId === categoryId)
      .filter(
        (i) =>
          !q ||
          i.name.toLowerCase().includes(q) ||
          i.barcode.toLowerCase().includes(q)
      )
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [businessItems, categoryId, search]);

  const draftByItem = useMemo(
    () => new Map(draft.map((l) => [l.itemId, l])),
    [draft]
  );
  const selected = draft.filter((l) => parseNum(l.qty) > 0);
  const total = linesTotal(selected);

  function setLine(itemId: string, patch: Partial<DraftLine>) {
    setDraft((prev) => {
      const item = state.items.find((i) => i.id === itemId);
      const existing = prev.find((l) => l.itemId === itemId);
      if (!existing) {
        if (!item) return prev;
        return [...prev, { ...makeLine(item, entryType), ...patch }];
      }
      return prev.map((l) => (l.itemId === itemId ? { ...l, ...patch } : l));
    });
  }

  async function addCategory() {
    if (busy) return;
    setBusy(true);
    const res = await actions.addCategory(newCategoryName);
    setBusy(false);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    setError("");
    setNewCategoryName("");
    setShowAddCategory(false);
    setCategoryId(res.value.id);
  }

  async function addItem() {
    if (busy) return;
    setBusy(true);
    const res = await actions.addItem({
      categoryId: itemCategoryId || null,
      name: itemName,
      barcode: "",
      unit: "Piece",
      openingStock: parseNum(openingStock),
      purchasePrice: parseNum(purchasePrice),
      salePrice: parseNum(salePrice),
    });
    setBusy(false);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    setError("");
    setItemName("");
    setPurchasePrice("");
    setSalePrice("");
    setOpeningStock("");
    setShowAddItem(false);
    // Make the new item visible and selected with qty 1 (editable right away).
    setSearch("");
    setCategoryId(null);
    setDraft((prev) => [...prev, makeLine(res.value, entryType, "1")]);
  }

  function done() {
    onDone(selected);
    onClose();
  }

  return (
    <Sheet open={open} onClose={onClose} title="Add items">
      <div className="space-y-3">
        <SearchInput
          value={search}
          onChange={setSearch}
          placeholder="Search items or barcode"
        />
        <ErrorBanner message={error} />

        {/* Category filter */}
        <div className="flex gap-2 overflow-x-auto -mx-5 px-5 pb-1">
          <Chip
            label={
              isOwner ? `All Items (${businessItems.length})` : "All Items"
            }
            active={categoryId === null}
            onClick={() => setCategoryId(null)}
          />
          {categories.map((c) => (
            <Chip
              key={c.id}
              label={
                isOwner
                  ? `${c.name} (${categoryItemCount(state, c.id)})`
                  : c.name
              }
              active={categoryId === c.id}
              onClick={() => setCategoryId(c.id)}
            />
          ))}
          {isOwner && online && (
            <Chip
              label="+ Add category"
              active={false}
              onClick={() => setShowAddCategory((v) => !v)}
            />
          )}
        </div>

        {isOwner && online && showAddCategory && (
          <div className="flex gap-2">
            <input
              value={newCategoryName}
              onChange={(e) => setNewCategoryName(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && addCategory()}
              placeholder="Category name"
              autoFocus
              className={inputClass}
            />
            <Button onClick={addCategory} className="shrink-0" disabled={busy}>
              Add
            </Button>
          </div>
        )}

        {/* Items */}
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
          <div className="space-y-2">
            {visibleItems.map((item) => {
              const line = draftByItem.get(item.id);
              const qty = line?.qty ?? "";
              const rate = line?.rate ?? String(defaultRate(item, entryType));
              const isSelected = parseNum(qty) > 0;
              return (
                <div
                  key={item.id}
                  className={`bg-card border rounded-card p-3.5 ${
                    isSelected ? "border-accent" : "border-line"
                  }`}
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="text-[15px] font-semibold text-ink leading-snug">
                        {item.name}
                      </p>
                      {categoryName(item.categoryId) && (
                        <p className="text-[13px] text-muted mt-0.5">
                          {categoryName(item.categoryId)}
                        </p>
                      )}
                    </div>
                    {isOwner && (
                      <p className="shrink-0 text-right">
                        <span className="block text-[11px] font-semibold uppercase tracking-wide text-faint">
                          Available stock
                        </span>
                        <span className="block text-[15px] font-bold text-ink">
                          {formatQty(availableStock(state, item.id))}{" "}
                          <span className="text-[13px] font-medium text-muted">
                            {item.unit}
                          </span>
                        </span>
                      </p>
                    )}
                  </div>
                  <div
                    className={`grid gap-2 mt-3 ${isOwner ? "grid-cols-2" : "grid-cols-1"}`}
                  >
                    <label className="block">
                      <span className="block text-xs font-semibold text-muted mb-1">
                        Enter quantity
                      </span>
                      <input
                        value={qty}
                        onChange={(e) =>
                          setLine(item.id, { qty: e.target.value, rate })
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
                          value={rate}
                          onChange={(e) =>
                            setLine(item.id, { rate: e.target.value })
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
                </div>
              );
            })}
          </div>
        )}

        {/* Add new item (owner) */}
        {isOwner && online &&
          (showAddItem ? (
            <div className="bg-card border border-line rounded-card p-4 space-y-3">
              <p className="text-[15px] font-bold text-ink">Add new item</p>
              <Field label="Item name">
                <input
                  value={itemName}
                  onChange={(e) => setItemName(e.target.value)}
                  placeholder="Item name"
                  autoFocus
                  className={inputClass}
                />
              </Field>
              <Field label="Category">
                <select
                  value={itemCategoryId}
                  onChange={(e) => setItemCategoryId(e.target.value)}
                  className={inputClass}
                >
                  <option value="">No category</option>
                  {categories.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </Field>
              <div className="grid grid-cols-2 gap-2">
                <Field label="Purchase price (₹)">
                  <input
                    value={purchasePrice}
                    onChange={(e) => setPurchasePrice(e.target.value)}
                    placeholder="0"
                    type="number"
                    inputMode="decimal"
                    min="0"
                    step="any"
                    className={inputClass}
                  />
                </Field>
                <Field label="Sale price (₹)">
                  <input
                    value={salePrice}
                    onChange={(e) => setSalePrice(e.target.value)}
                    placeholder="0"
                    type="number"
                    inputMode="decimal"
                    min="0"
                    step="any"
                    className={inputClass}
                  />
                </Field>
              </div>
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
              onClick={() => {
                setItemCategoryId(categoryId ?? "");
                setShowAddItem(true);
              }}
              className="w-full"
            >
              <PlusIcon /> Add new item
            </Button>
          ))}

        {/* Footer */}
        <div className="sticky bottom-0 -mx-5 px-5 pt-3 pb-1 -mb-2 bg-paper border-t border-line">
          {isOwner && (
            <div className="flex items-center justify-between mb-2.5">
              <span className="text-sm font-medium text-muted">
                Total stock value
                {selected.length > 0 &&
                  ` · ${selected.length} item${selected.length === 1 ? "" : "s"}`}
              </span>
              <span className="text-[17px] font-bold text-ink">
                {formatINR(total)}
              </span>
            </div>
          )}
          <Button onClick={done} className="w-full min-h-[52px]">
            Done
            {!isOwner && selected.length > 0
              ? ` · ${selected.length} item${selected.length === 1 ? "" : "s"}`
              : ""}
          </Button>
        </div>
      </div>
    </Sheet>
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
