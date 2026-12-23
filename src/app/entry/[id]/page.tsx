"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, use, useEffect, useState } from "react";
import EditEntryForm, {
  type EntryPatch,
} from "@/components/entry/EditEntryForm";
import CheckDetail from "@/components/entry/CheckDetail";
import { CheckStatusIcon } from "@/components/entry/CheckBadge";
import EntrySlip from "@/components/entry/EntrySlip";
import {
  SLIP_TITLE,
  TYPE_BADGE_CLASS,
  type ResolvedLine,
} from "@/components/entry/shared";
import {
  Button,
  Card,
  EmptyState,
  ErrorBanner,
  Sheet,
} from "@/components/ui";
import { formatDateTime, formatQty } from "@/lib/format";
import { entryQtyTotal, useStore } from "@/lib/store";
import { ENTRY_TYPE_LABEL, type EntryCheckDetail } from "@/lib/types";

function BackLink() {
  return (
    <Link
      href="/entry"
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
      Entries
    </Link>
  );
}

function EntryDetail({ id }: { id: string }) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { state, actions, permissions, currentStaff, hydrated, online } = useStore();
  const [slipMode, setSlipMode] = useState(
    () => searchParams.get("slip") === "1"
  );
  const [editing, setEditing] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [error, setError] = useState("");
  const [deleting, setDeleting] = useState(false);
  // Transfer-check detail (Stock Out only), fetched fresh so the
  // badge/history never show a stale check after someone re-checks.
  const [checkLatest, setCheckLatest] = useState<EntryCheckDetail | null>(null);
  const [checkHistory, setCheckHistory] = useState<EntryCheckDetail[]>([]);
  const [entryChangedSinceCheck, setEntryChangedSinceCheck] = useState(false);
  const [checkRefresh, setCheckRefresh] = useState(0);
  // Fresh check detail load state, so the check section shows a
  // skeleton instead of a badge-only half state while it loads.
  const [checkLoadState, setCheckLoadState] = useState<
    "loading" | "loaded" | "failed"
  >("loading");
  const foundType = state.entries.find((e) => e.id === id)?.type;
  const wantCheckSection = searchParams.get("check") === "1";
  useEffect(() => {
    if (!wantCheckSection || !hydrated) return;
    const timer = setTimeout(() => {
      document
        .getElementById("goods-check")
        ?.scrollIntoView({ behavior: "smooth", block: "start" });
    }, 350);
    return () => clearTimeout(timer);
  }, [wantCheckSection, hydrated, checkLatest]);
  useEffect(() => {
    if (!hydrated || foundType !== "store_out") return;
    let cancelled = false;
    fetch(`/api/entries/${id}/check`, {
      credentials: "same-origin",
      cache: "no-store",
    })
      .then(async (res) => {
        if (!res.ok) return null;
        return res.json().catch(() => null);
      })
      .then((body) => {
        if (cancelled) return;
        if (!body) {
          setCheckLoadState((prev) => (prev === "loaded" ? prev : "failed"));
          return;
        }
        setCheckLoadState("loaded");
        setCheckLatest(body.latest ?? null);
        setCheckHistory(Array.isArray(body.history) ? body.history : []);
        setEntryChangedSinceCheck(body.entryChangedSinceCheck === true);
        if (body.latest) {
          const { lines: _lines, id: _checkId, entryId: _entryId, ...summary } =
            body.latest;
          actions.applyEntryCheck(id, summary);
        }
      })
      .catch(() => {
        /* offline: the store summary still paints the badge */
        if (!cancelled)
          setCheckLoadState((prev) => (prev === "loaded" ? prev : "failed"));
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, hydrated, foundType, checkRefresh]);

  if (!hydrated) {
    return <div className="px-4 pt-10 text-muted">Loading…</div>;
  }

  const isOwner = permissions.isOwner;
  const found = state.entries.find((e) => e.id === id);
  // Owner: entry must belong to the current business.
  // Staff: their own entries, plus anyone's Stock Out in their
  // assigned warehouse (transfer checker) — anything else looks
  // exactly like a missing entry.
  const entry =
    found &&
    (isOwner
      ? found.businessId === state.currentBusinessId
      : currentStaff !== null &&
        found.businessId === permissions.assignedBusinessId &&
        (found.addedBy === currentStaff.name || found.type === "store_out"))
      ? found
      : null;

  if (!entry) {
    return (
      <div className="px-4 pt-3">
        <BackLink />
        <Card className="mt-2">
          <EmptyState
            title="Entry not found"
            message={
              isOwner
                ? "This entry does not exist in the current business. Switch business and try again."
                : "This entry does not exist."
            }
          />
        </Card>
      </div>
    );
  }

  const businessName =
    state.businesses.find((b) => b.id === entry.businessId)?.name ?? "";
  const partyName =
    state.parties.find((p) => p.id === entry.partyId)?.name ?? null;
  const lines: ResolvedLine[] = entry.lines.map((l) => {
    const item = state.items.find((i) => i.id === l.itemId);
    return {
      itemId: l.itemId,
      name: item?.name ?? "Deleted item",
      unit: item?.unit ?? "Piece",
      qty: l.qty,
    };
  });

  async function handleSave(patch: EntryPatch): Promise<string | null> {
    if (!entry) return "Entry not found.";
    const result = await actions.updateEntry(entry.id, patch);
    if (!result.ok) return result.error;
    setEditing(false);
    setCheckRefresh((n) => n + 1);
    setError("");
    return null;
  }

  async function handleDelete() {
    if (!entry || deleting) return;
    setDeleting(true);
    const result = await actions.deleteEntry(entry.id);
    setDeleting(false);
    if (!result.ok) {
      setConfirmDelete(false);
      setError(result.error);
      return;
    }
    router.push("/entry");
  }

  if (slipMode) {
    return (
      <div className="px-4 pt-3 print:px-0 print:pt-0">
        {/* The bottom nav lives in the layout; hide it when printing. */}
        <style>{`@media print { nav { display: none !important; } body { background: #fff !important; } }`}</style>
        <div className="print:hidden">
          <BackLink />
        </div>
        <div className="mt-2 print:mt-0">
          <EntrySlip
            entry={entry}
            businessName={businessName}
            partyName={partyName}
            lines={lines}
          />
        </div>
        <div className="flex gap-3 mt-4 print:hidden">
          <Button
            variant="outline"
            onClick={() => setSlipMode(false)}
            className="flex-1"
          >
            Back to entry
          </Button>
          <Button onClick={() => window.print()} className="flex-1">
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
              <path d="M6 9V3h12v6" />
              <path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2" />
              <path d="M6 14h12v7H6z" />
            </svg>
            Print
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="px-4 pt-3">
      <BackLink />

      <div className="flex items-start justify-between gap-3 mt-1">
        <div>
          <h1 className="text-[length:calc(30px_*_var(--st-font-scale,1))] leading-9 font-normal text-ink">
            {ENTRY_TYPE_LABEL[entry.type]} · {entry.number}
          </h1>
          <p className="text-sm text-muted mt-0.5">
            {businessName} · {formatDateTime(entry.date)}
          </p>
          {entry.type === "store_out" && (
            <p className="text-sm text-muted mt-0.5">
              Stock out by {entry.addedBy}
              {entry.check ? (
                <>
                  {" · "}
                  <span
                    className={`inline-flex items-center gap-1 font-semibold ${
                      entry.check.status === "matched"
                        ? "text-accent"
                        : "text-danger"
                    }`}
                  >
                    Checked by {entry.check.checkedBy}
                    <CheckStatusIcon
                      matched={entry.check.status === "matched"}
                    />
                  </span>
                </>
              ) : (
                " · Not checked"
              )}
            </p>
          )}
        </div>
        <span
          className={`shrink-0 px-2.5 py-1 rounded-full text-[length:calc(11px_*_var(--st-font-scale,1))] font-bold mt-1 ${TYPE_BADGE_CLASS[entry.type]}`}
        >
          {ENTRY_TYPE_LABEL[entry.type]}
        </span>
      </div>

      <div className="mt-4">
        <ErrorBanner message={error} />
      </div>

      {editing && isOwner ? (
        <div className="mt-4">
          <EditEntryForm
            entry={entry}
            lines={lines}
            parties={state.parties
              .filter((p) => p.businessId === entry.businessId)
              .sort((a, b) => a.name.localeCompare(b.name))}
            onSave={handleSave}
            onCancel={() => setEditing(false)}
          />
        </div>
      ) : (
        <>
          <Card className="p-4 mt-4">
            <dl className="space-y-2 text-sm">
              <div className="flex justify-between gap-3">
                <dt className="text-muted">Business</dt>
                <dd className="font-medium text-ink">{businessName}</dd>
              </div>
              <div className="flex justify-between gap-3">
                <dt className="text-muted">Date</dt>
                <dd className="font-medium text-ink">
                  {formatDateTime(entry.date)}
                </dd>
              </div>
              {partyName && (
                <div className="flex justify-between gap-3">
                  <dt className="text-muted">Party</dt>
                  <dd className="font-medium text-ink">{partyName}</dd>
                </div>
              )}
              <div className="flex justify-between gap-3">
                <dt className="text-muted">
                  {entry.type === "store_out" ? "Stock out by" : "Added by"}
                </dt>
                <dd className="font-medium text-ink">{entry.addedBy}</dd>
              </div>
              {entry.type === "store_out" && entry.check && (
                <div className="flex justify-between gap-3">
                  <dt className="text-muted">Checked by</dt>
                  <dd
                    className={`inline-flex items-center gap-1 font-semibold ${
                      entry.check.status === "matched"
                        ? "text-accent"
                        : "text-danger"
                    }`}
                  >
                    {entry.check.checkedBy}
                    <CheckStatusIcon
                      matched={entry.check.status === "matched"}
                    />
                  </dd>
                </div>
              )}
            </dl>

            <table className="w-full text-sm mt-4">
              <thead>
                <tr className="text-left text-muted border-y border-line">
                  <th className="py-2 pr-2 font-semibold">Item</th>
                  <th className="py-2 px-2 font-semibold text-right">Qty</th>
                </tr>
              </thead>
              <tbody>
                {lines.map((line, i) => (
                  <tr
                    key={`${line.itemId}-${i}`}
                    className="border-b border-line"
                  >
                    <td className="py-2.5 pr-2 text-ink">{line.name}</td>
                    <td className="py-2.5 px-2 text-right text-ink tabular-nums whitespace-nowrap">
                      {formatQty(line.qty)} {line.unit}
                    </td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr className="font-bold text-ink">
                  <td className="pt-3 pr-2">Total qty</td>
                  <td className="pt-3 px-2 text-right tabular-nums whitespace-nowrap">
                    {formatQty(entryQtyTotal(entry))}
                  </td>
                </tr>
              </tfoot>
            </table>

            {entry.note && (
              <p className="text-sm text-muted mt-4">
                <span className="font-semibold text-ink">Note: </span>
                {entry.note}
              </p>
            )}
          </Card>

          {entry.type === "store_out" && (
            <CheckDetail
              entryId={entry.id}
              entryNumber={entry.number}
              summary={entry.check}
              latest={checkLatest}
              history={checkHistory}
              entryChangedSinceCheck={entryChangedSinceCheck}
              canCheck={permissions.canCheckEntries}
              loading={checkLoadState === "loading"}
              loadFailed={checkLoadState === "failed"}
            />
          )}

          <div className="mt-4 space-y-3">
            <Button
              variant="outline"
              onClick={() => setSlipMode(true)}
              className="w-full"
            >
              View {SLIP_TITLE[entry.type].toLowerCase()} slip
            </Button>

            {isOwner && (
              <>
                <Button onClick={() => setEditing(true)} disabled={!online} className="w-full">
                  Edit entry
                </Button>
                <button
                  type="button"
                  disabled={!online}
                  onClick={() => setConfirmDelete(true)}
                  className="w-full min-h-[48px] rounded-xl border border-danger/40 bg-card text-danger font-semibold text-[length:calc(15px_*_var(--st-font-scale,1))] active:bg-danger-soft"
                >
                  Delete entry
                </button>
                {!online && (
                  <p className="text-[length:calc(13px_*_var(--st-font-scale,1))] text-muted">
                    Needs internet to make changes.
                  </p>
                )}
              </>
            )}
          </div>
        </>
      )}

      <Sheet
        open={confirmDelete}
        onClose={() => setConfirmDelete(false)}
        title="Delete this entry?"
      >
        <p className="text-sm text-muted">
          {ENTRY_TYPE_LABEL[entry.type]} {entry.number} will be removed and
          stock will be adjusted. This cannot be undone.
        </p>
        <div className="flex gap-3 mt-5">
          <Button
            variant="outline"
            onClick={() => setConfirmDelete(false)}
            className="flex-1"
          >
            Keep entry
          </Button>
          <Button variant="danger" onClick={handleDelete} className="flex-1" disabled={deleting}>
            {deleting ? "Deleting…" : "Delete"}
          </Button>
        </div>
      </Sheet>
    </div>
  );
}

export default function EntryDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = use(params);
  return (
    <Suspense
      fallback={<div className="px-4 pt-10 text-muted">Loading…</div>}
    >
      <EntryDetail id={id} />
    </Suspense>
  );
}
