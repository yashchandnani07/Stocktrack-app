"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import BusinessSwitcher from "@/components/BusinessSwitcher";
import {
  Button,
  Card,
  Chip,
  EmptyState,
  PageHeader,
  SearchInput,
} from "@/components/ui";
import PartyFormSheet from "@/components/party/PartyFormSheet";
import { Loading, PartyStaffBlocked, PartyTypePill } from "@/components/party/PartyBits";
import { businessParties, partyStats } from "@/components/party/party";
import { formatDate, formatINR } from "@/lib/format";
import { useStore } from "@/lib/store";

type Filter = "all" | "suppliers" | "customers";

const FILTERS: { key: Filter; label: string }[] = [
  { key: "all", label: "All" },
  { key: "suppliers", label: "Suppliers" },
  { key: "customers", label: "Customers" },
];

export default function PartyPage() {
  const { state, actions, permissions, currentBusiness, hydrated, online } = useStore();
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const [addOpen, setAddOpen] = useState(false);

  const parties = useMemo(() => businessParties(state), [state]);

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    const qDigits = q.replace(/\D/g, "");
    return parties.filter((p) => {
      if (filter === "suppliers" && p.type === "customer") return false;
      if (filter === "customers" && p.type === "supplier") return false;
      if (!q) return true;
      if (p.name.toLowerCase().includes(q)) return true;
      return qDigits.length > 0 && p.phone.replace(/\D/g, "").includes(qDigits);
    });
  }, [parties, query, filter]);

  if (!hydrated) return <Loading />;
  if (!permissions.isOwner) return <PartyStaffBlocked />;

  return (
    <div className="pb-6">
      <PageHeader
        title="Party"
        subtitle={`${parties.length} ${parties.length === 1 ? "party" : "parties"} · ${currentBusiness.name}`}
        right={
          <Button onClick={() => setAddOpen(true)} disabled={!online} className="shrink-0">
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
            Add Party
          </Button>
        }
      />

      <div className="px-4 space-y-3">
        {!online && (
          <p className="text-[13px] text-muted">Needs internet to make changes.</p>
        )}
        <BusinessSwitcher />

        <SearchInput
          value={query}
          onChange={setQuery}
          placeholder="Search by name or phone"
        />

        <div className="flex gap-2 overflow-x-auto pb-0.5 -mx-4 px-4">
          {FILTERS.map((f) => (
            <Chip
              key={f.key}
              label={f.label}
              active={filter === f.key}
              onClick={() => setFilter(f.key)}
            />
          ))}
        </div>

        {parties.length === 0 ? (
          <Card>
            <EmptyState
              title="No parties yet"
              message={`Add the suppliers and customers you buy from and sell to in ${currentBusiness.name}.`}
            />
            <div className="px-5 pb-5 -mt-6">
              <Button onClick={() => setAddOpen(true)} disabled={!online} className="w-full">
                Add Party
              </Button>
            </div>
          </Card>
        ) : visible.length === 0 ? (
          <Card>
            <EmptyState
              title="No matching parties"
              message="Try a different name, phone number, or filter."
            />
          </Card>
        ) : (
          <div className="space-y-3">
            {visible.map((party) => {
              const stats = partyStats(state, state.currentBusinessId, party.id);
              return (
                <Link key={party.id} href={`/party/${party.id}`} className="block">
                  <Card className="p-4 active:bg-paper">
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <p className="text-[16px] font-bold text-ink truncate">
                          {party.name}
                        </p>
                        <p className="text-sm text-muted mt-0.5">
                          {party.phone || "No phone"}
                        </p>
                      </div>
                      <PartyTypePill type={party.type} />
                    </div>

                    <div className="mt-3 pt-3 border-t border-line grid grid-cols-3 gap-2">
                      <div className="min-w-0">
                        <p className="text-[11px] font-semibold uppercase tracking-wide text-faint">
                          Purchased
                        </p>
                        <p
                          className={`text-[15px] font-bold truncate ${
                            stats.totalPurchase > 0 ? "text-ink" : "text-faint"
                          }`}
                        >
                          {formatINR(stats.totalPurchase)}
                        </p>
                      </div>
                      <div className="min-w-0">
                        <p className="text-[11px] font-semibold uppercase tracking-wide text-faint">
                          Sold
                        </p>
                        <p
                          className={`text-[15px] font-bold truncate ${
                            stats.totalSale > 0 ? "text-ink" : "text-faint"
                          }`}
                        >
                          {formatINR(stats.totalSale)}
                        </p>
                      </div>
                      <div className="min-w-0">
                        <p className="text-[11px] font-semibold uppercase tracking-wide text-faint">
                          Entries
                        </p>
                        <p
                          className={`text-[15px] font-bold ${
                            stats.entryCount > 0 ? "text-ink" : "text-faint"
                          }`}
                        >
                          {stats.entryCount}
                        </p>
                      </div>
                    </div>

                    <p className="text-xs text-muted mt-2.5">
                      {stats.lastEntryDate
                        ? `Last entry ${formatDate(stats.lastEntryDate)}`
                        : "No entries yet"}
                    </p>
                  </Card>
                </Link>
              );
            })}
          </div>
        )}
      </div>

      <PartyFormSheet
        open={addOpen}
        onClose={() => setAddOpen(false)}
        title="Add Party"
        saveLabel="Save Party"
        onSave={async (values) => {
          const result = await actions.addParty(values);
          return result.ok ? null : result.error;
        }}
      />
    </div>
  );
}
