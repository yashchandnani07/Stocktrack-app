"use client";

import { use, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  Button,
  Card,
  EmptyState,
  ErrorBanner,
  Sheet,
} from "@/components/ui";
import CheckBadge from "@/components/entry/CheckBadge";
import PartyFormSheet from "@/components/party/PartyFormSheet";
import {
  Loading,
  PartyStaffBlocked,
} from "@/components/party/PartyBits";
import { partyStats } from "@/components/party/party";
import { formatDate, formatQty } from "@/lib/format";
import { entryQtyTotal, useStore } from "@/lib/store";
import { ENTRY_TYPE_LABEL, type Entry } from "@/lib/types";

export default function PartyDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = use(params);
  const router = useRouter();
  const { state, actions, permissions, hydrated } = useStore();
  const [editOpen, setEditOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleteError, setDeleteError] = useState("");
  const [deleting, setDeleting] = useState(false);

  const party = state.parties.find(
    (p) => p.id === id && p.businessId === state.currentBusinessId
  );

  const stats = useMemo(
    () => partyStats(state, state.currentBusinessId, id),
    [state, id]
  );

  const itemName = useMemo(() => {
    const map = new Map(state.items.map((i) => [i.id, i]));
    return (itemId: string) => map.get(itemId);
  }, [state.items]);

  if (!hydrated) return <Loading />;
  if (!permissions.isOwner) return <PartyStaffBlocked />;

  if (!party) {
    return (
      <div className="pb-6">
        <BackLink />
        <div className="px-4">
          <Card>
            <EmptyState
              title="Party not found"
              message="This party may have been deleted, or it belongs to the other business."
            />
            <div className="px-5 pb-5 -mt-6">
              <Link
                href="/party"
                className="w-full min-h-[48px] px-5 rounded-xl bg-accent text-onaccent font-semibold text-[length:calc(15px_*_var(--st-font-scale,1))] inline-flex items-center justify-center active:bg-accent-dark"
              >
                Back to Party list
              </Link>
            </div>
          </Card>
        </div>
      </div>
    );
  }

  function itemsSummary(entry: Entry): string {
    const parts = entry.lines.map((line) => {
      const item = itemName(line.itemId);
      const name = item?.name ?? "Item";
      return `${name} × ${formatQty(line.qty)}${item ? ` ${item.unit}` : ""}`;
    });
    if (parts.length <= 2) return parts.join(", ");
    return `${parts.slice(0, 2).join(", ")} +${parts.length - 2} more`;
  }

  async function handleDelete() {
    if (deleting) return;
    setDeleting(true);
    const result = await actions.deleteParty(party!.id);
    setDeleting(false);
    if (!result.ok) {
      setDeleteError(result.error);
      return;
    }
    router.push("/party");
  }

  return (
    <div className="pb-6">
      <BackLink />

      <div className="px-4 space-y-4">
        {/* Party header */}
        <Card className="p-4">
          <div className="flex items-start gap-3">
            <div
              aria-hidden="true"
              className="shrink-0 w-12 h-12 rounded-full bg-accent-soft text-accent-dark flex items-center justify-center text-lg font-bold"
            >
              {party.name.trim().charAt(0).toUpperCase() || "?"}
            </div>
            <div className="flex-1 min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <h1 className="text-[length:calc(30px_*_var(--st-font-scale,1))] leading-9 font-normal text-ink break-words">
                  {party.name}
                </h1>
              </div>
              {party.phone ? (
                <a
                  href={`tel:${party.phone.replace(/[^\d+]/g, "")}`}
                  className="mt-1 inline-flex items-center gap-1.5 min-h-[32px] text-[length:calc(15px_*_var(--st-font-scale,1))] font-semibold text-accent active:opacity-70"
                >
                  <svg
                    width="16"
                    height="16"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                  >
                    <path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6A19.79 19.79 0 0 1 2.12 4.18 2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72c.13.96.36 1.9.7 2.81a2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45c.91.34 1.85.57 2.81.7A2 2 0 0 1 22 16.92z" />
                  </svg>
                  {party.phone}
                </a>
              ) : (
                <p className="text-sm text-muted mt-1">No phone</p>
              )}
            </div>
            <Button
              variant="outline"
              onClick={() => setEditOpen(true)}
              className="shrink-0 !min-h-[44px] !px-4"
            >
              Edit
            </Button>
          </div>
        </Card>

        {/* Quick actions */}
        <div className="grid grid-cols-2 gap-3">
          <Link
            href={`/entry/new?type=store_in&party=${party.id}`}
            className="min-h-[52px] px-4 rounded-xl bg-accent text-onaccent font-semibold text-[length:calc(15px_*_var(--st-font-scale,1))] inline-flex items-center justify-center gap-2 active:bg-accent-dark"
          >
            <PlusIcon />
            Stock In
          </Link>
          <Link
            href={`/entry/new?type=store_out&party=${party.id}`}
            className="min-h-[52px] px-4 rounded-xl bg-out text-white font-semibold text-[length:calc(15px_*_var(--st-font-scale,1))] inline-flex items-center justify-center gap-2 active:opacity-90"
          >
            <PlusIcon />
            Stock Out
          </Link>
        </div>

        {/* Summary */}
        <div className="grid grid-cols-3 gap-3">
          <SummaryCard label="Stock In qty" value={formatQty(stats.qtyIn)} />
          <SummaryCard label="Stock Out qty" value={formatQty(stats.qtyOut)} />
          <SummaryCard label="Entries" value={String(stats.entryCount)} />
        </div>

        {/* Entries */}
        <section>
          <h2 className="text-[length:calc(16px_*_var(--st-font-scale,1))] font-bold text-ink mb-2.5">
            Entries
            {stats.entryCount > 0 && (
              <span className="text-muted font-semibold"> · {stats.entryCount}</span>
            )}
          </h2>

          {stats.entries.length === 0 ? (
            <Card>
              <EmptyState
                title="No entries with this party yet"
                message="Use Stock In or Stock Out above to add the first one."
              />
            </Card>
          ) : (
            <div className="space-y-3">
              {stats.entries.map((entry) => (
                <Link key={entry.id} href={`/entry/${entry.id}`} className="block">
                  <Card className="p-4 active:bg-paper">
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <p className="text-[length:calc(15px_*_var(--st-font-scale,1))] font-bold text-ink">
                          <span
                            className={
                              entry.type === "store_out"
                                ? "text-danger"
                                : "text-accent"
                            }
                          >
                            {ENTRY_TYPE_LABEL[entry.type]}
                          </span>
                          <span className="text-muted font-semibold">
                            {" "}
                            · {entry.number}
                          </span>
                        </p>
                        <p className="text-sm text-muted mt-0.5">
                          {formatDate(entry.date)}
                        </p>
                        <p className="text-sm text-muted mt-1 break-words">
                          {itemsSummary(entry)}
                        </p>
                        {entry.type === "store_out" && (
                          <span className="mt-2 block">
                            <CheckBadge check={entry.check} showDifferences />
                          </span>
                        )}
                      </div>
                      <div className="shrink-0 flex items-center gap-1">
                        <p className="text-[length:calc(15px_*_var(--st-font-scale,1))] font-bold text-ink">
                          {formatQty(entryQtyTotal(entry))} qty
                        </p>
                        <svg
                          width="18"
                          height="18"
                          viewBox="0 0 24 24"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="2.2"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          className="text-faint"
                          aria-hidden="true"
                        >
                          <path d="M9 6l6 6-6 6" />
                        </svg>
                      </div>
                    </div>
                  </Card>
                </Link>
              ))}
            </div>
          )}
        </section>

        {/* Delete */}
        <Button
          variant="outline"
          onClick={() => {
            setDeleteError("");
            setDeleteOpen(true);
          }}
          className="w-full !text-danger !border-danger/30"
        >
          Delete Party
        </Button>
      </div>

      <PartyFormSheet
        open={editOpen}
        onClose={() => setEditOpen(false)}
        title="Edit Party"
        saveLabel="Save Changes"
        initial={{ name: party.name, phone: party.phone }}
        onSave={async (values) => {
          const result = await actions.updateParty(party.id, values);
          return result.ok ? null : result.error;
        }}
      />

      <Sheet
        open={deleteOpen}
        onClose={() => setDeleteOpen(false)}
        title={`Delete ${party.name}?`}
      >
        <div className="space-y-4">
          <ErrorBanner message={deleteError} />
          <p className="text-[length:calc(15px_*_var(--st-font-scale,1))] text-muted leading-6">
            This party will be removed from the list. Past entries will stay as
            they are, just without this party&apos;s name on them. Stock will
            not change.
          </p>
          <div className="flex gap-3">
            <Button
              variant="outline"
              onClick={() => setDeleteOpen(false)}
              className="flex-1"
            >
              Keep Party
            </Button>
            <Button variant="danger" onClick={handleDelete} className="flex-1" disabled={deleting}>
              {deleting ? "Deleting…" : "Delete"}
            </Button>
          </div>
        </div>
      </Sheet>
    </div>
  );
}

function BackLink() {
  return (
    <div className="px-4 pt-4 pb-3">
      <Link
        href="/party"
        className="inline-flex items-center gap-1 min-h-[44px] -ml-1 pr-2 text-[length:calc(15px_*_var(--st-font-scale,1))] font-semibold text-accent active:opacity-70"
      >
        <svg
          width="20"
          height="20"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.2"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M15 6l-6 6 6 6" />
        </svg>
        Party
      </Link>
    </div>
  );
}

function SummaryCard({ label, value }: { label: string; value: string }) {
  return (
    <Card className="p-3.5 min-w-0">
      <p className="text-[length:calc(11px_*_var(--st-font-scale,1))] font-semibold uppercase tracking-wide text-faint leading-4">
        {label}
      </p>
      <p className="text-[length:calc(16px_*_var(--st-font-scale,1))] font-bold text-ink mt-1 break-words">{value}</p>
    </Card>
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
      strokeWidth="2.4"
      strokeLinecap="round"
      aria-hidden="true"
    >
      <path d="M12 5v14M5 12h14" />
    </svg>
  );
}
