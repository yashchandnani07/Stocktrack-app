"use client";

import { useState } from "react";
import { Button, Card, Sheet, inputClass } from "@/components/ui";
import { formatDateTime, formatQty } from "@/lib/format";
import { useStore, type OutboxRecord } from "@/lib/store";
import { ENTRY_TYPE_LABEL } from "@/lib/types";

/**
 * Queued (unsynced) entries at the top of Entries.
 * Pending entries show "Pending" instead of a number — the server assigns
 * the real number at sync, never guessed here. Failed entries are
 * "Needs attention": tap for the plain reason, edit quantity, or discard.
 */
export default function PendingEntries({
  businessId,
}: {
  businessId: string | null;
}) {
  const { state, permissions, outbox, actions } = useStore();
  const [selected, setSelected] = useState<OutboxRecord | null>(null);
  const [quantities, setQuantities] = useState<Record<string, string>>({});
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [busy, setBusy] = useState(false);

  const mine = outbox.filter(
    (r) => !businessId || r.payload.businessId === businessId
  );
  if (mine.length === 0) return null;

  const itemName = (itemId: string) =>
    state.items.find((i) => i.id === itemId)?.name ?? "Item";
  const itemUnit = (itemId: string) =>
    state.items.find((i) => i.id === itemId)?.unit ?? "Piece";

  function open(record: OutboxRecord) {
    setSelected(record);
    setConfirmDiscard(false);
    setQuantities(
      Object.fromEntries(
        record.payload.lines.map((l) => [l.itemId, String(l.qty)])
      )
    );
  }

  async function saveQuantities() {
    if (!selected || busy) return;
    const lines = selected.payload.lines.map((l) => ({
      ...l,
      qty: Number(quantities[l.itemId]),
    }));
    if (lines.some((l) => !(l.qty > 0))) return;
    setBusy(true);
    await actions.updateQueuedEntryQty(selected.clientId, lines);
    setBusy(false);
    setSelected(null);
  }

  async function discard() {
    if (!selected || busy) return;
    setBusy(true);
    await actions.discardQueuedEntry(selected.clientId);
    setBusy(false);
    setSelected(null);
  }

  return (
    <>
      <div className="space-y-3">
        {mine.map((record) => {
          const failed = record.status === "failed";
          return (
            <Card key={record.clientId} className="overflow-hidden opacity-90">
              <button
                type="button"
                onClick={() => open(record)}
                className="block w-full text-left p-4 active:bg-paper"
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="text-[length:calc(15px_*_var(--st-font-scale,1))] font-bold text-ink">
                      {ENTRY_TYPE_LABEL[record.payload.type]} · Pending
                    </p>
                    <p className="text-[length:calc(13px_*_var(--st-font-scale,1))] text-muted mt-0.5">
                      {formatDateTime(record.payload.date)}
                    </p>
                  </div>
                  <span
                    className={`shrink-0 text-[length:calc(12px_*_var(--st-font-scale,1))] font-semibold ${
                      failed ? "text-danger" : "text-muted"
                    }`}
                  >
                    {failed ? "Needs attention" : "Pending sync"}
                  </span>
                </div>
                <div className="mt-3 pt-3 border-t border-line space-y-1.5">
                  {record.payload.lines.map((line, i) => (
                    <div
                      key={`${line.itemId}-${i}`}
                      className="flex items-baseline justify-between gap-3 text-sm"
                    >
                      <span className="text-ink min-w-0 truncate">
                        {itemName(line.itemId)}
                      </span>
                      <span className="shrink-0 text-muted tabular-nums">
                        {formatQty(line.qty)} {itemUnit(line.itemId)}
                      </span>
                    </div>
                  ))}
                </div>
                {failed && record.reason && (
                  <p className="mt-2 text-[length:calc(13px_*_var(--st-font-scale,1))] font-medium text-danger">
                    {record.reason}
                  </p>
                )}
              </button>
            </Card>
          );
        })}
      </div>

      <Sheet
        open={selected !== null}
        onClose={() => setSelected(null)}
        title={
          selected
            ? `${ENTRY_TYPE_LABEL[selected.payload.type]} · Pending`
            : ""
        }
      >
        {selected && (
          <div className="space-y-4">
            {selected.status === "failed" ? (
              <p className="text-sm font-medium text-danger">
                {selected.reason ?? "This entry could not be synced."}
              </p>
            ) : (
              <p className="text-sm text-muted">
                Saved on this phone. It will sync when you are online, and
                the entry number will be given then.
              </p>
            )}

            <div className="space-y-3">
              {selected.payload.lines.map((line) => (
                <label key={line.itemId} className="block">
                  <span className="block text-sm font-semibold text-ink mb-1.5">
                    {itemName(line.itemId)} — quantity (
                    {itemUnit(line.itemId)})
                  </span>
                  <input
                    value={quantities[line.itemId] ?? ""}
                    onChange={(e) =>
                      setQuantities((prev) => ({
                        ...prev,
                        [line.itemId]: e.target.value,
                      }))
                    }
                    type="number"
                    inputMode="decimal"
                    min="0"
                    step="any"
                    disabled={selected.status !== "failed"}
                    aria-label={`Quantity for ${itemName(line.itemId)}`}
                    className={inputClass}
                  />
                </label>
              ))}
            </div>

            <p className="text-[length:calc(13px_*_var(--st-font-scale,1))] text-muted">
              Entry slip is available after this entry syncs.
            </p>

            {confirmDiscard ? (
              <div className="space-y-2">
                <p className="text-sm font-medium text-ink">
                  Discard this entry? It will not be synced.
                </p>
                <div className="flex gap-2">
                  <Button
                    variant="outline"
                    onClick={() => setConfirmDiscard(false)}
                    className="flex-1"
                  >
                    Keep entry
                  </Button>
                  <Button
                    variant="danger"
                    onClick={discard}
                    disabled={busy}
                    className="flex-1"
                  >
                    Discard entry
                  </Button>
                </div>
              </div>
            ) : (
              <div className="flex gap-2">
                <Button
                  variant="outline"
                  onClick={() => setConfirmDiscard(true)}
                  className="flex-1"
                >
                  Discard
                </Button>
                {selected.status === "failed" && (
                  <Button
                    onClick={saveQuantities}
                    disabled={busy}
                    className="flex-1"
                  >
                    Edit quantity &amp; retry
                  </Button>
                )}
              </div>
            )}
            {!permissions.isOwner && selected.status === "failed" && (
              <p className="text-[length:calc(13px_*_var(--st-font-scale,1))] text-muted">
                If you are not sure, ask the owner before changing the
                quantity.
              </p>
            )}
          </div>
        )}
      </Sheet>
    </>
  );
}
