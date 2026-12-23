"use client";

import { Suspense, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import {
  useStore,
  availableStock,
  categoryItemCount,
  isLowStock,
} from "@/lib/store";
import type { Item } from "@/lib/types";
import { formatQty } from "@/lib/format";
import BusinessSwitcher from "@/components/BusinessSwitcher";
import {
  Button,
  Card,
  Chip,
  EmptyState,
  PageHeader,
  SearchInput,
} from "@/components/ui";
import CategoriesSheet from "@/components/items/CategoriesSheet";
import ItemFormSheet from "@/components/items/ItemFormSheet";
import ImportCsvSheet from "@/components/items/ImportCsvSheet";
import { ChevronRightIcon, PlusIcon, TagIcon } from "@/components/items/icons";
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

/** Selected filter: "all", "none" (uncategorized), or a category id. */
type CategoryFilter = string;

function stockColorClass(item: Item, available: number): string {
  if (available <= 0) return "text-danger";
  if (isLowStock(item, available)) return "text-amber";
  return "text-accent";
}

function ItemsPageInner() {
  const { state, permissions, hydrated, online } = useStore();
  const searchParams = useSearchParams();

  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<CategoryFilter>("all");
  const [categoriesOpen, setCategoriesOpen] = useState(false);
  const [itemSheetOpen, setItemSheetOpen] = useState(false);
  const [editingItemId, setEditingItemId] = useState<string | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  // Filter & Sort: shared with Stock home via sessionStorage; combines
  // (AND) with category chips + search + business switcher.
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

  // Open the Add Item sheet when arriving with ?add=1 (Stock home link).
  const addParamHandled = useRef(false);
  useEffect(() => {
    if (!hydrated || addParamHandled.current) return;
    if (searchParams.get("add") === "1" && permissions.isOwner) {
      addParamHandled.current = true;
      setEditingItemId(null);
      setItemSheetOpen(true);
    }
  }, [hydrated, searchParams, permissions.isOwner]);

  // Reset the filter when switching business (category ids are per-business).
  const businessId = state.currentBusinessId;
  const prevBusinessId = useRef(businessId);
  useEffect(() => {
    if (prevBusinessId.current !== businessId) {
      prevBusinessId.current = businessId;
      setFilter("all");
      setSearch("");
    }
  }, [businessId]);

  const categories = useMemo(
    () =>
      state.categories
        .filter((c) => c.businessId === businessId)
        .sort((a, b) => a.name.localeCompare(b.name)),
    [state.categories, businessId]
  );

  const businessItems = useMemo(
    () => state.items.filter((i) => i.businessId === businessId),
    [state.items, businessId]
  );

  const uncategorizedCount = useMemo(
    () => businessItems.filter((i) => i.categoryId === null).length,
    [businessItems]
  );

  // If the selected category was deleted, fall back to All Items.
  const effectiveFilter: CategoryFilter =
    filter === "all" ||
    (filter === "none" && uncategorizedCount > 0) ||
    categories.some((c) => c.id === filter)
      ? filter
      : "all";

  const visibleItems = useMemo(() => {
    const query = search.trim().toLowerCase();
    const chipFiltered = businessItems.filter((item) => {
      if (effectiveFilter === "none" && item.categoryId !== null)
        return false;
      if (
        effectiveFilter !== "all" &&
        effectiveFilter !== "none" &&
        item.categoryId !== effectiveFilter
      )
        return false;
      if (
        query &&
        !item.name.toLowerCase().includes(query) &&
        !item.barcode.toLowerCase().includes(query)
      )
        return false;
      return true;
    });
    return applyFilterSort(chipFiltered, filterSort, (item) =>
      availableStock(state, item.id)
    );
  }, [businessItems, effectiveFilter, search, filterSort, state]);

  const categoryNameById = useMemo(
    () => new Map(categories.map((c) => [c.id, c.name])),
    [categories]
  );

  const editingItem = editingItemId
    ? state.items.find((i) => i.id === editingItemId) ?? null
    : null;

  if (!hydrated) {
    return <div className="px-4 pt-10 text-muted">Loading…</div>;
  }

  if (!permissions.isOwner) {
    return (
      <div>
        <PageHeader title="Items" />
        <div className="px-4">
          <Card>
            <EmptyState title="Items are managed by the owner." />
            <div className="px-6 pb-8 flex justify-center">
              <Link
                href="/"
                className="min-h-[48px] px-5 rounded-xl bg-accent text-onaccent font-semibold text-[length:calc(15px_*_var(--st-font-scale,1))] inline-flex items-center justify-center active:bg-accent-dark"
              >
                Back to Stock
              </Link>
            </div>
          </Card>
        </div>
      </div>
    );
  }

  const selectedCategoryName =
    effectiveFilter === "none"
      ? "No category"
      : categoryNameById.get(effectiveFilter);

  function openAddItem() {
    setEditingItemId(null);
    setItemSheetOpen(true);
  }

  return (
    <div className="pb-6">
      <PageHeader
        title="Items"
        subtitle={`${businessItems.length} ${
          businessItems.length === 1 ? "item" : "items"
        } · ${categories.length} ${
          categories.length === 1 ? "category" : "categories"
        }`}
        right={
          <div className="flex flex-wrap justify-end gap-2">
            <Button
              variant="outline"
              disabled={!online}
              onClick={() => setImportOpen(true)}
              className="px-3.5"
            >
              Import CSV
            </Button>
            <Button onClick={openAddItem} disabled={!online} className="px-3.5">
              <PlusIcon size={16} />
              Add Item
            </Button>
          </div>
        }
      />

      <div className="px-4 space-y-4">
        <BusinessSwitcher />

        {!online && (
          <p className="text-[length:calc(13px_*_var(--st-font-scale,1))] text-muted">Needs internet to make changes.</p>
        )}

        <SearchInput
          value={search}
          onChange={setSearch}
          placeholder="Search items or barcode"
        />

        <FilterSortButton
          value={filterSort}
          onOpen={() => setFilterSortOpen(true)}
          onReset={() => applyFilterSortValue(DEFAULT_FILTER_SORT)}
        />

        <div className="flex gap-2 overflow-x-auto -mx-4 px-4 pb-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
          <Chip
            label={`All Items (${businessItems.length})`}
            active={effectiveFilter === "all"}
            onClick={() => setFilter("all")}
          />
          {categories.map((category) => (
            <Chip
              key={category.id}
              label={`${category.name} (${categoryItemCount(state, category.id)})`}
              active={effectiveFilter === category.id}
              onClick={() => setFilter(category.id)}
            />
          ))}
          {uncategorizedCount > 0 && (
            <Chip
              label={`No category (${uncategorizedCount})`}
              active={effectiveFilter === "none"}
              onClick={() => setFilter("none")}
            />
          )}
        </div>

        <div className="flex items-center justify-between gap-3">
          <p className="text-sm font-semibold text-muted">
            {visibleItems.length}{" "}
            {visibleItems.length === 1 ? "item" : "items"}
            {selectedCategoryName ? ` in ${selectedCategoryName}` : ""}
          </p>
          <button
            onClick={() => setCategoriesOpen(true)}
            className="inline-flex items-center gap-1.5 min-h-[44px] px-4 rounded-full border border-line bg-card text-sm font-semibold text-ink active:bg-paper"
          >
            <TagIcon size={16} className="text-accent" />
            Categories
          </button>
        </div>

        {visibleItems.length === 0 ? (
          <Card>
            {businessItems.length === 0 ? (
              <>
                <EmptyState
                  title="No items yet"
                  message="Add your first item to start tracking stock."
                />
                <div className="px-6 pb-8 flex justify-center">
                  <Button onClick={openAddItem} disabled={!online}>
                    <PlusIcon size={16} />
                    Add Item
                  </Button>
                </div>
              </>
            ) : search.trim() ? (
              <>
                <EmptyState
                  title={`No items found for "${search.trim()}"`}
                  message="Try a different name or barcode."
                />
                <div className="px-6 pb-8 flex justify-center">
                  <Button variant="outline" onClick={() => setSearch("")}>
                    Clear Search
                  </Button>
                </div>
              </>
            ) : filterSort.filter !== "all" ? (
              <>
                <EmptyState
                  title="No items match this filter"
                  message="Try a different filter, or reset it."
                />
                <div className="px-6 pb-8 flex justify-center">
                  <Button
                    variant="outline"
                    onClick={() => applyFilterSortValue(DEFAULT_FILTER_SORT)}
                  >
                    Reset Filter
                  </Button>
                </div>
              </>
            ) : (
              <>
                <EmptyState
                  title={
                    selectedCategoryName
                      ? `No items in ${selectedCategoryName}`
                      : "No items here"
                  }
                  message="Items you add to this category will show here."
                />
                <div className="px-6 pb-8 flex justify-center">
                  <Button onClick={openAddItem} disabled={!online}>
                    <PlusIcon size={16} />
                    Add Item
                  </Button>
                </div>
              </>
            )}
          </Card>
        ) : (
          <Card className="divide-y divide-line overflow-hidden">
            {visibleItems.map((item) => {
              const available = availableStock(state, item.id);
              const categoryName = item.categoryId
                ? categoryNameById.get(item.categoryId)
                : undefined;
              const metaParts = [
                categoryName ?? "No category",
                item.barcode ? `Barcode ${item.barcode}` : null,
              ].filter(Boolean);
              return (
                <Link
                  key={item.id}
                  href={`/items/${item.id}?from=items`}
                  aria-label={`${item.name} stock details`}
                  className="w-full text-left px-4 py-3.5 min-h-[64px] flex items-center gap-3 active:bg-paper"
                >
                  <div className="flex-1 min-w-0">
                    <p className="text-[length:calc(15px_*_var(--st-font-scale,1))] font-semibold text-ink truncate">
                      {item.name}
                    </p>
                    <p className="text-[length:calc(13px_*_var(--st-font-scale,1))] text-muted truncate mt-0.5">
                      {metaParts.join(" · ")}
                    </p>
                  </div>
                  <div className="text-right shrink-0">
                    <p
                      className={`text-[length:calc(17px_*_var(--st-font-scale,1))] leading-6 font-bold ${stockColorClass(item, available)}`}
                    >
                      {formatQty(available)}
                      <span className="text-[length:calc(12px_*_var(--st-font-scale,1))] font-semibold text-muted ml-1">
                        {item.unit}
                      </span>
                    </p>
                    <p className="text-[length:calc(11px_*_var(--st-font-scale,1))] font-semibold text-muted">
                      Available stock
                      {available <= 0
                        ? " · out of stock"
                        : isLowStock(item, available)
                          ? " · low"
                          : ""}
                    </p>
                  </div>
                  <ChevronRightIcon size={16} className="text-faint shrink-0" />
                </Link>
              );
            })}
          </Card>
        )}
      </div>

      {filterSortOpen && (
        <FilterSortSheet
          value={filterSort}
          onApply={applyFilterSortValue}
          onClose={() => setFilterSortOpen(false)}
        />
      )}
      {categoriesOpen && (
        <CategoriesSheet onClose={() => setCategoriesOpen(false)} />
      )}
      {importOpen && <ImportCsvSheet onClose={() => setImportOpen(false)} />}
      {itemSheetOpen && (
        <ItemFormSheet
          key={editingItemId ?? "new"}
          item={editingItem}
          onClose={() => setItemSheetOpen(false)}
        />
      )}
    </div>
  );
}

export default function ItemsPage() {
  return (
    <Suspense
      fallback={<div className="px-4 pt-10 text-muted">Loading…</div>}
    >
      <ItemsPageInner />
    </Suspense>
  );
}
