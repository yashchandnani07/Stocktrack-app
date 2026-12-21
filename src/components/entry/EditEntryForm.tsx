"use client";

import { useState } from "react";
import { Button, Card, ErrorBanner, Field, inputClass } from "@/components/ui";
import ItemPickerSheet from "@/components/new-entry/ItemPickerSheet";
import type { DraftLine as PickerLine } from "@/components/new-entry/shared";
import { formatQty, toDateInputValue } from "@/lib/format";
import { useStore } from "@/lib/store";
import type { Entry, EntryLine, Party } from "@/lib/types";
import type { ResolvedLine } from "./shared";

export interface EntryPatch {
  partyId: string | null;
  lines: EntryLine[];
  date: string;
  note: string;
}

interface DraftLine {
  itemId: string;
  name: string;
  unit: string;
  qty: string;
}

function toDateTimeLocalValue(iso: string): string {
  const d = new Date(iso);
  const pad = (v: number) => String(v).padStart(2, "0");
  return `${toDateInputValue(d)}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** Owner-only inline edit: date, party, line quantities, add/remove lines, note. */
export default function EditEntryForm({
  entry,
  lines,
  parties,
  onSave,
  onCancel,
}: {
  entry: Entry;
  lines: ResolvedLine[];
  /** Parties of this entry's business. */
  parties: Party[];
  /** Return an error message to show, or null on success. */
  onSave: (patch: EntryPatch) => Promise<string | null>;
  onCancel: () => void;
}) {
  const [date, setDate] = useState(() => toDateTimeLocalValue(entry.date));
  const [partyId, setPartyId] = useState(entry.partyId ?? "");
  const [note, setNote] = useState(entry.note);
  const [draft, setDraft] = useState<DraftLine[]>(() =>
    lines.map((l) => ({
      itemId: l.itemId,
      name: l.name,
      unit: l.unit,
      qty: String(l.qty),
    }))
  );
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  const { state } = useStore();

  /**
   * Replace the draft lines with the picker's result. The picker holds at
   * most one line per item, so adding an item that is already in the entry
   * merges into that line's quantity instead of duplicating the line.
   * Closing the picker without Done (or cancelling the edit) changes
   * nothing — the entry is only updated on Save, and the server recomputes
   * stock transactionally (including oversell checks on added lines).
   */
  function applyPickedLines(picked: PickerLine[]) {
    setDraft(
      picked.map((l) => {
        const item = state.items.find((i) => i.id === l.itemId);
        const existing = draft.find((d) => d.itemId === l.itemId);
        return {
          itemId: l.itemId,
          name: item?.name ?? existing?.name ?? "Deleted item",
          unit: item?.unit ?? existing?.unit ?? "Piece",
          qty: l.qty,
        };
      })
    );
    setError("");
  }

  const totalQty = draft.reduce((sum, l) => {
    const qty = parseFloat(l.qty);
    return sum + (Number.isFinite(qty) ? qty : 0);
  }, 0);

  function updateLine(index: number, patch: Partial<DraftLine>) {
    setDraft((prev) =>
      prev.map((l, i) => (i === index ? { ...l, ...patch } : l))
    );
  }

  async function handleSave() {
    if (saving) return;
    if (!date) {
      setError("Select a date.");
      return;
    }
    if (draft.length === 0) {
      setError("Add at least one item.");
      return;
    }
    const parsedLines: EntryLine[] = [];
    for (const l of draft) {
      const qty = parseFloat(l.qty);
      if (!Number.isFinite(qty) || qty <= 0) {
        setError(`Enter quantity for ${l.name}.`);
        return;
      }
      parsedLines.push({ itemId: l.itemId, qty });
    }
    setSaving(true);
    const saveError = await onSave({
      partyId: partyId || null,
      lines: parsedLines,
      date: new Date(date).toISOString(),
      note: note.trim(),
    });
    setSaving(false);
    setError(saveError ?? "");
  }

  return (
    <Card className="p-4 space-y-4">
      <h2 className="text-base font-bold text-ink">Edit entry</h2>
      <ErrorBanner message={error} />

      <Field label="Date">
        <input
          type="datetime-local"
          value={date}
          onChange={(e) => setDate(e.target.value)}
          className={inputClass}
        />
      </Field>

      <Field label="Party">
        <select
          value={partyId}
          onChange={(e) => setPartyId(e.target.value)}
          className={inputClass}
        >
          <option value="">None</option>
          {parties.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
      </Field>

      <div>
        <p className="text-sm font-semibold text-ink mb-2">Items</p>
        <div className="space-y-3">
          {draft.map((line, i) => (
            <div
              key={`${line.itemId}-${i}`}
              className="rounded-xl border border-line p-3"
            >
              <div className="flex items-start justify-between gap-2">
                <p className="text-sm font-semibold text-ink min-w-0">
                  {line.name}
                  <span className="block text-xs font-normal text-muted">
                    {line.unit}
                  </span>
                </p>
                <button
                  type="button"
                  aria-label={`Remove ${line.name}`}
                  disabled={draft.length === 1}
                  onClick={() =>
                    setDraft((prev) => prev.filter((_, j) => j !== i))
                  }
                  className="shrink-0 w-10 h-10 -mr-1 -mt-1 rounded-full flex items-center justify-center text-danger active:bg-danger-soft disabled:opacity-30"
                >
                  <svg
                    width="18"
                    height="18"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                  >
                    <path d="M4 7h16M9 7V5a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2m3 0l-.8 12.2a1 1 0 0 1-1 .8H7.8a1 1 0 0 1-1-.8L6 7" />
                  </svg>
                </button>
              </div>
              <div className="mt-2">
                <Field label="Quantity">
                  <input
                    type="number"
                    inputMode="decimal"
                    min="0"
                    step="any"
                    value={line.qty}
                    onChange={(e) => updateLine(i, { qty: e.target.value })}
                    className={inputClass}
                  />
                </Field>
              </div>
            </div>
          ))}
        </div>
        <Button
          variant="outline"
          onClick={() => setPickerOpen(true)}
          className="w-full mt-3"
        >
          <svg
            width="18"
            height="18"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.2"
            strokeLinecap="round"
            aria-hidden="true"
          >
            <path d="M12 5v14M5 12h14" />
          </svg>
          Add item
        </Button>
      </div>

      <ItemPickerSheet
        open={pickerOpen}
        onClose={() => setPickerOpen(false)}
        businessId={entry.businessId}
        lines={draft.map((l) => ({ itemId: l.itemId, qty: l.qty }))}
        onDone={applyPickedLines}
      />

      <Field label="Note">
        <textarea
          value={note}
          onChange={(e) => setNote(e.target.value)}
          rows={2}
          placeholder="Optional note"
          className={`${inputClass} py-3 resize-none`}
        />
      </Field>

      <div className="flex items-baseline justify-between pt-1">
        <span className="text-sm font-semibold text-muted">Total qty</span>
        <span className="text-base font-bold text-ink tabular-nums">
          {formatQty(totalQty)}
        </span>
      </div>

      <div className="flex gap-3">
        <Button variant="outline" onClick={onCancel} className="flex-1">
          Cancel
        </Button>
        <Button onClick={handleSave} className="flex-1" disabled={saving}>
          {saving ? "Saving…" : "Save changes"}
        </Button>
      </div>
    </Card>
  );
}
