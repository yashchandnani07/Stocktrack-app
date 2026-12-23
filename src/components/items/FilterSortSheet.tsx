"use client";

import { useState } from "react";
import { Button, Sheet } from "@/components/ui";
import {
  FILTER_OPTIONS,
  SORT_OPTIONS,
  filterSortLabel,
  isDefaultFilterSort,
  type ItemFilterSort,
  type ItemQuantityFilter,
  type ItemSort,
} from "@/lib/itemFilter";

/**
 * Filter & Sort bottom sheet (owner only). Edits a local draft:
 * SHOW RESULTS applies, the X / backdrop cancels without applying.
 */

function OptionRow({
  label,
  selected,
  onSelect,
}: {
  label: string;
  selected: boolean;
  onSelect: () => void;
}) {
  return (
    <button
      role="radio"
      aria-checked={selected}
      onClick={onSelect}
      className={`w-full min-h-[52px] px-4 rounded-xl border flex items-center justify-between gap-3 text-left text-[length:calc(15px_*_var(--st-font-scale,1))] font-semibold transition-colors ${
        selected
          ? "bg-ink text-paper border-ink"
          : "bg-card text-ink border-line active:bg-paper"
      }`}
    >
      {label}
      <span
        aria-hidden
        className={`w-5 h-5 shrink-0 rounded-full border-2 flex items-center justify-center ${
          selected ? "border-black" : "border-faint"
        }`}
      >
        {selected && <span className="w-2.5 h-2.5 rounded-full bg-paper" />}
      </span>
    </button>
  );
}

export default function FilterSortSheet({
  value,
  onApply,
  onClose,
}: {
  value: ItemFilterSort;
  onApply: (value: ItemFilterSort) => void;
  onClose: () => void;
}) {
  const [draft, setDraft] = useState<ItemFilterSort>(value);

  return (
    <Sheet open onClose={onClose} title="Filter & Sort">
      <div className="space-y-6">
        <section>
          <h3 className="text-[length:calc(13px_*_var(--st-font-scale,1))] font-bold uppercase tracking-wide text-faint mb-2.5">
            Filter By
          </h3>
          <div role="radiogroup" aria-label="Filter By" className="space-y-2">
            {FILTER_OPTIONS.map((o) => (
              <OptionRow
                key={o.id}
                label={o.label}
                selected={draft.filter === o.id}
                onSelect={() =>
                  setDraft((d) => ({ ...d, filter: o.id as ItemQuantityFilter }))
                }
              />
            ))}
          </div>
        </section>

        <section>
          <h3 className="text-[length:calc(13px_*_var(--st-font-scale,1))] font-bold uppercase tracking-wide text-faint mb-2.5">
            Sort By
          </h3>
          <div role="radiogroup" aria-label="Sort By" className="space-y-2">
            {SORT_OPTIONS.map((o) => (
              <OptionRow
                key={o.id}
                label={o.label}
                selected={draft.sort === o.id}
                onSelect={() =>
                  setDraft((d) => ({ ...d, sort: o.id as ItemSort }))
                }
              />
            ))}
          </div>
        </section>

        <Button
          className="w-full uppercase tracking-wide"
          onClick={() => {
            onApply(draft);
            onClose();
          }}
        >
          Show Results
        </Button>
      </div>
    </Sheet>
  );
}

/**
 * The Filter/Sort button shown above the item lists. Shows the active
 * filter/sort in its label; a Reset chip appears when non-default.
 */
export function FilterSortButton({
  value,
  onOpen,
  onReset,
}: {
  value: ItemFilterSort;
  onOpen: () => void;
  onReset: () => void;
}) {
  const active = !isDefaultFilterSort(value);
  return (
    <div className="flex items-center gap-2 min-w-0">
      <button
        onClick={onOpen}
        aria-label={active ? `Filter and sort: ${filterSortLabel(value)}` : "Filter and sort"}
        className={`min-h-[44px] px-4 rounded-full border inline-flex items-center gap-2 text-sm font-semibold min-w-0 ${
          active
            ? "bg-ink text-paper border-ink"
            : "bg-card text-ink border-line active:bg-paper"
        }`}
      >
        <svg
          width="16"
          height="16"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.2"
          strokeLinecap="round"
          aria-hidden
          className="shrink-0"
        >
          <path d="M4 7h10M18 7h2M4 17h4M12 17h8" />
          <circle cx="16" cy="7" r="2.2" />
          <circle cx="10" cy="17" r="2.2" />
        </svg>
        <span className="truncate">
          {active ? filterSortLabel(value) : "Filter / Sort"}
        </span>
      </button>
      {active && (
        <button
          onClick={onReset}
          className="shrink-0 min-h-[44px] px-3 rounded-full text-sm font-semibold text-accent active:opacity-70"
        >
          Reset
        </button>
      )}
    </div>
  );
}
