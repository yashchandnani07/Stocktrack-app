"use client";

import { useEffect, useMemo, useState } from "react";
import { formatQty } from "@/lib/format";
import { Button } from "@/components/ui";
import ItemSearchList from "./ItemSearchList";
import { linesQtyTotal, parseNum, type DraftLine } from "./shared";

/**
 * Full-page item picker (used by Edit Entry; the new-entry screen has
 * the same search list inline as the whole page). Rows carry the
 * quantity box on the right — owner rows show available qty + unit
 * under the name (staff: unit only), no category.
 * Edits stay local until Done; closing discards them.
 */
export default function ItemPickerSheet({
  open,
  onClose,
  businessId,
  lines,
  onDone,
}: {
  open: boolean;
  onClose: () => void;
  businessId: string;
  lines: DraftLine[];
  onDone: (lines: DraftLine[]) => void;
}) {
  const [draft, setDraft] = useState<DraftLine[]>(lines);

  useEffect(() => {
    if (open) setDraft(lines);
    // Only re-seed when the picker opens, not on every parent change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open ]);

  const selected = useMemo(
    () => draft.filter((l) => parseNum(l.qty) > 0),
    [draft]
  );
  const totalQty = linesQtyTotal(selected);

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-paper">
      <div className="mx-auto flex w-full max-w-3xl flex-1 flex-col min-h-0">
        <div className="flex items-center gap-2 px-4 pt-4 pb-2">
          <button
            onClick={onClose}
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
          <h2 className="text-[length:calc(24px_*_var(--st-font-scale,1))] font-medium text-ink">
            Add items
          </h2>
        </div>

        <div className="flex-1 overflow-y-auto px-4 pb-4">
          <ItemSearchList
            businessId={businessId}
            lines={draft}
            onLinesChange={setDraft}
          />
        </div>

        <div className="border-t border-line bg-paper px-4 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
          <div className="mb-2.5 flex items-center justify-between px-1">
            <span className="text-sm font-medium text-muted">
              {selected.length} item{selected.length === 1 ? "" : "s"} ·
              Total qty
            </span>
            <span className="text-[length:calc(17px_*_var(--st-font-scale,1))] font-bold text-ink">
              {formatQty(totalQty)}
            </span>
          </div>
          <Button
            onClick={() => {
              onDone(selected);
              onClose();
            }}
            className="min-h-[54px] w-full text-base"
          >
            Done
          </Button>
        </div>
      </div>
    </div>
  );
}
