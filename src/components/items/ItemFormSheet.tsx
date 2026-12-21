"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { isLowStock, useStore, itemStockSummary } from "@/lib/store";
import { ENTRY_TYPE_LABEL, entryDirection, type Item } from "@/lib/types";
import { formatDate, formatQty } from "@/lib/format";
import {
  Button,
  ErrorBanner,
  Field,
  Sheet,
  inputClass,
} from "@/components/ui";
import { ChevronDownIcon, ChevronRightIcon, PlusIcon } from "./icons";

/** Parse a numeric field; empty counts as 0. Returns null when invalid. */
function parseNumber(value: string): number | null {
  const trimmed = value.trim();
  if (trimmed === "") return 0;
  const n = Number(trimmed);
  if (!Number.isFinite(n) || n < 0) return null;
  return n;
}

function stockColorClass(item: Item | null, available: number): string {
  if (available <= 0) return "text-danger";
  if (item && isLowStock(item, available)) return "text-amber";
  return "text-accent";
}

/**
 * Add / edit an item. Pass `item` for edit mode (stock summary, recent
 * entries, delete), or null to add. Rendered fresh each time it opens.
 */
export default function ItemFormSheet({
  item,
  onClose,
}: {
  item: Item | null;
  onClose: () => void;
}) {
  const { state, actions } = useStore();
  const isEdit = item !== null;

  const [name, setName] = useState(item?.name ?? "");
  const [categoryId, setCategoryId] = useState<string>(item?.categoryId ?? "");
  const [barcode, setBarcode] = useState(item?.barcode ?? "");
  const [unit, setUnit] = useState(item?.unit ?? "Piece");
  const [openingStock, setOpeningStock] = useState(
    item ? String(item.openingStock) : ""
  );
  const [purchasePrice, setPurchasePrice] = useState(
    item && item.purchasePrice ? String(item.purchasePrice) : ""
  );
  const [salePrice, setSalePrice] = useState(
    item && item.salePrice ? String(item.salePrice) : ""
  );
  const [lowStockThreshold, setLowStockThreshold] = useState(
    item && item.lowStockThreshold !== null && item.lowStockThreshold !== undefined
      ? String(item.lowStockThreshold)
      : ""
  );
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirmingDelete, setConfirmingDelete] = useState(false);

  // Quick-add category
  const [showQuickAdd, setShowQuickAdd] = useState(false);
  const [quickCategoryName, setQuickCategoryName] = useState("");

  const categories = useMemo(
    () =>
      state.categories
        .filter((c) => c.businessId === state.currentBusinessId)
        .sort((a, b) => a.name.localeCompare(b.name)),
    [state.categories, state.currentBusinessId]
  );

  const summary = useMemo(
    () => (item ? itemStockSummary(state, item.id) : null),
    [state, item]
  );

  const recentEntries = useMemo(() => {
    if (!item) return [];
    return state.entries
      .filter((e) => e.lines.some((l) => l.itemId === item.id))
      .sort((a, b) => b.date.localeCompare(a.date))
      .slice(0, 5)
      .map((entry) => ({
        entry,
        qty: entry.lines
          .filter((l) => l.itemId === item.id)
          .reduce((sum, l) => sum + l.qty, 0),
      }));
  }, [state.entries, item]);

  async function handleQuickAddCategory() {
    if (busy) return;
    setBusy(true);
    const result = await actions.addCategory(quickCategoryName);
    setBusy(false);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    setCategoryId(result.value.id);
    setQuickCategoryName("");
    setShowQuickAdd(false);
    setError("");
  }

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    const opening = parseNumber(openingStock);
    const purchase = parseNumber(purchasePrice);
    const sale = parseNumber(salePrice);
    if (opening === null) {
      setError("Opening stock must be 0 or more.");
      return;
    }
    if (purchase === null) {
      setError("Purchase price must be 0 or more.");
      return;
    }
    if (sale === null) {
      setError("Sale price must be 0 or more.");
      return;
    }
    const threshold =
      lowStockThreshold.trim() === "" ? null : parseNumber(lowStockThreshold);
    if (threshold === null && lowStockThreshold.trim() !== "") {
      setError("Low stock alert must be 0 or more.");
      return;
    }

    const input = {
      categoryId: categoryId === "" ? null : categoryId,
      name: name.trim(),
      barcode: barcode.trim(),
      unit: unit.trim() || "Piece",
      openingStock: opening,
      purchasePrice: purchase,
      salePrice: sale,
      lowStockThreshold: threshold,
    };

    if (busy) return;
    setBusy(true);
    const result = item
      ? await actions.updateItem(item.id, input)
      : await actions.addItem(input);
    setBusy(false);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    onClose();
  }

  async function handleDelete() {
    if (!item || busy) return;
    setBusy(true);
    const result = await actions.deleteItem(item.id);
    setBusy(false);
    if (!result.ok) {
      setError(result.error);
      setConfirmingDelete(false);
      return;
    }
    onClose();
  }

  return (
    <Sheet open onClose={onClose} title={isEdit ? "Edit Item" : "Add Item"}>
      <form onSubmit={handleSave} className="space-y-4">
        <ErrorBanner message={error} />

        <Field label="Item name">
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="e.g. Metal Figure Small"
            autoComplete="off"
            className={inputClass}
          />
        </Field>

        <Field label="Category">
          <div className="relative">
            <select
              value={categoryId}
              onChange={(e) => setCategoryId(e.target.value)}
              className={`${inputClass} appearance-none pr-11`}
            >
              <option value="">No category</option>
              {categories.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
            <ChevronDownIcon
              size={18}
              className="absolute right-4 top-1/2 -translate-y-1/2 text-faint pointer-events-none"
            />
          </div>
        </Field>

        {showQuickAdd ? (
          <div className="flex gap-2">
            <input
              value={quickCategoryName}
              onChange={(e) => setQuickCategoryName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  handleQuickAddCategory();
                }
              }}
              placeholder="New category name"
              autoFocus
              autoComplete="off"
              aria-label="New category name"
              className={inputClass}
            />
            <Button
              onClick={handleQuickAddCategory}
              className="shrink-0 px-4"
              disabled={busy}
            >
              Add
            </Button>
            <Button
              variant="outline"
              onClick={() => {
                setShowQuickAdd(false);
                setQuickCategoryName("");
              }}
              className="shrink-0 px-4"
            >
              Cancel
            </Button>
          </div>
        ) : (
          <button
            type="button"
            onClick={() => setShowQuickAdd(true)}
            className="inline-flex items-center gap-1.5 min-h-[44px] text-sm font-semibold text-accent active:opacity-70"
          >
            <PlusIcon size={16} />
            Add new category
          </button>
        )}

        <Field label="Barcode" hint="Optional. You can search items by barcode.">
          <input
            value={barcode}
            onChange={(e) => setBarcode(e.target.value)}
            placeholder="Barcode number"
            autoComplete="off"
            inputMode="numeric"
            className={inputClass}
          />
        </Field>

        <div className="grid grid-cols-2 gap-3">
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
          <Field label="Unit">
            <input
              value={unit}
              onChange={(e) => setUnit(e.target.value)}
              placeholder="Piece"
              autoComplete="off"
              className={inputClass}
            />
          </Field>
        </div>

        <Field
          label="Low stock alert at"
          hint="Leave blank for no alert. The item shows as low when stock is at or below this number."
        >
          <input
            value={lowStockThreshold}
            onChange={(e) => setLowStockThreshold(e.target.value)}
            placeholder="e.g. 5"
            type="number"
            inputMode="decimal"
            min="0"
            step="any"
            className={inputClass}
          />
        </Field>

        <div className="grid grid-cols-2 gap-3">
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

        <div className="flex gap-2 pt-1">
          <Button variant="outline" onClick={onClose} className="flex-1">
            Cancel
          </Button>
          <Button type="submit" className="flex-[2]" disabled={busy}>
            {isEdit ? "Save Changes" : "Add Item"}
          </Button>
        </div>
      </form>

      {isEdit && summary && (
        <div className="mt-6 space-y-5">
          <div>
            <h3 className="text-sm font-bold text-ink mb-2">Stock summary</h3>
            <div className="bg-card border border-line rounded-card shadow-card grid grid-cols-4 divide-x divide-line overflow-hidden">
              {(
                [
                  { label: "Opening", value: summary.opening },
                  { label: "Total In", value: summary.totalIn },
                  { label: "Total Out", value: summary.totalOut },
                  { label: "Available", value: summary.available },
                ] as const
              ).map((cell) => (
                <div key={cell.label} className="px-2 py-3 text-center">
                  <p
                    className={`text-[17px] font-bold ${
                      cell.label === "Available"
                        ? stockColorClass(item, cell.value)
                        : "text-ink"
                    }`}
                  >
                    {formatQty(cell.value)}
                  </p>
                  <p className="text-[11px] font-semibold text-muted mt-0.5">
                    {cell.label}
                  </p>
                </div>
              ))}
            </div>
          </div>

          <div>
            <h3 className="text-sm font-bold text-ink mb-2">Recent entries</h3>
            {recentEntries.length === 0 ? (
              <p className="text-sm text-muted">
                No entries for this item yet.
              </p>
            ) : (
              <div className="bg-card border border-line rounded-card shadow-card divide-y divide-line overflow-hidden">
                {recentEntries.map(({ entry, qty }) => {
                  const direction = entryDirection(entry.type);
                  return (
                    <Link
                      key={entry.id}
                      href={`/entry/${entry.id}`}
                      className="flex items-center gap-3 px-4 py-3 min-h-[56px] active:bg-paper"
                    >
                      <div className="flex-1 min-w-0">
                        <p className="text-[15px] font-semibold text-ink">
                          {ENTRY_TYPE_LABEL[entry.type]}{" "}
                          <span className="text-muted font-medium">
                            {entry.number}
                          </span>
                        </p>
                        <p className="text-[13px] text-muted">
                          {formatDate(entry.date)}
                        </p>
                      </div>
                      <span
                        className={`text-[15px] font-bold ${
                          direction === 1 ? "text-accent" : "text-danger"
                        }`}
                      >
                        {direction === 1 ? "+" : "−"}
                        {formatQty(qty)}
                      </span>
                      <ChevronRightIcon size={16} className="text-faint" />
                    </Link>
                  );
                })}
              </div>
            )}
          </div>

          {confirmingDelete ? (
            <div className="rounded-xl bg-danger-soft border border-danger/25 px-4 py-3">
              <p className="text-sm font-medium text-ink">
                Delete &ldquo;{item.name}&rdquo;? This cannot be undone.
              </p>
              <div className="mt-3 flex gap-2">
                <Button
                  variant="outline"
                  onClick={() => setConfirmingDelete(false)}
                  className="flex-1"
                >
                  Cancel
                </Button>
                <Button variant="danger" onClick={handleDelete} className="flex-1" disabled={busy}>
                  Delete Item
                </Button>
              </div>
            </div>
          ) : (
            <Button
              variant="outline"
              onClick={() => {
                setConfirmingDelete(true);
                setError("");
              }}
              className="w-full text-danger border-danger/30"
            >
              Delete Item
            </Button>
          )}
        </div>
      )}
    </Sheet>
  );
}
