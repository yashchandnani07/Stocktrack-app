"use client";

import { useMemo, useState } from "react";
import { useStore } from "@/lib/store";
import {
  Button,
  EmptyState,
  ErrorBanner,
  Field,
  SearchInput,
  Sheet,
  inputClass,
} from "@/components/ui";

export default function PartySheet({
  open,
  onClose,
  businessId,
  selectedId,
  onSelect,
}: {
  open: boolean;
  onClose: () => void;
  businessId: string;
  selectedId: string | null;
  onSelect: (partyId: string | null) => void;
}) {
  const { state, actions, permissions, online } = useStore();
  const [search, setSearch] = useState("");
  const [showAdd, setShowAdd] = useState(false);
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const parties = useMemo(() => {
    const q = search.trim().toLowerCase();
    return state.parties
      .filter((p) => p.businessId === businessId)
      .filter(
        (p) =>
          !q ||
          p.name.toLowerCase().includes(q) ||
          // Staff never see phone numbers, so don't match on them either.
          (permissions.isOwner && p.phone.toLowerCase().includes(q))
      )
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [state.parties, businessId, search, permissions.isOwner]);

  function close() {
    setSearch("");
    setShowAdd(false);
    setError("");
    onClose();
  }

  function pick(partyId: string | null) {
    onSelect(partyId);
    close();
  }

  async function addParty() {
    if (busy) return;
    setBusy(true);
    const res = await actions.addParty({ name, phone: phone.trim() });
    setBusy(false);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    setName("");
    setPhone("");
    pick(res.value.id);
  }

  return (
    <Sheet open={open} onClose={close} title="Select party">
      <div className="space-y-3">
        <SearchInput
          value={search}
          onChange={setSearch}
          placeholder={
            permissions.isOwner
              ? "Search party by name or phone"
              : "Search party"
          }
        />
        <ErrorBanner message={error} />

        <div className="bg-card border border-line rounded-card divide-y divide-line overflow-hidden">
          <button
            onClick={() => pick(null)}
            className="w-full min-h-[52px] px-4 flex items-center gap-3 text-left active:bg-paper"
          >
            <Radio checked={selectedId === null} />
            <span className="text-[length:calc(15px_*_var(--st-font-scale,1))] font-medium text-muted">No party</span>
          </button>
          {parties.map((party) => (
            <button
              key={party.id}
              onClick={() => pick(party.id)}
              className="w-full min-h-[56px] px-4 py-2.5 flex items-center gap-3 text-left active:bg-paper"
            >
              <Radio checked={selectedId === party.id} />
              <span className="flex-1 min-w-0">
                <span className="block text-[length:calc(15px_*_var(--st-font-scale,1))] font-semibold text-ink truncate">
                  {party.name}
                </span>
                {permissions.isOwner && online && party.phone && (
                  <span className="block text-[length:calc(13px_*_var(--st-font-scale,1))] text-muted">
                    {party.phone}
                  </span>
                )}
              </span>
            </button>
          ))}
          {parties.length === 0 && (
            <EmptyState
              title="No parties found"
              message={
                search
                  ? "Try a different search."
                  : "Add your first party below."
              }
            />
          )}
        </div>

        {permissions.isOwner &&
          (showAdd ? (
            <div className="bg-card border border-line rounded-card p-4 space-y-3">
              <p className="text-[length:calc(15px_*_var(--st-font-scale,1))] font-bold text-ink">Add new party</p>
              <Field label="Name">
                <input
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Party name"
                  autoFocus
                  className={inputClass}
                />
              </Field>
              <Field label="Phone (optional)">
                <input
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                  placeholder="Phone number"
                  inputMode="tel"
                  className={inputClass}
                />
              </Field>
              <div className="flex gap-2">
                <Button onClick={addParty} className="flex-1" disabled={busy}>
                  Add party
                </Button>
                <Button variant="outline" onClick={() => setShowAdd(false)}>
                  Cancel
                </Button>
              </div>
            </div>
          ) : (
            <Button
              variant="outline"
              onClick={() => setShowAdd(true)}
              className="w-full"
            >
              <PlusIcon /> Add new party
            </Button>
          ))}
      </div>
    </Sheet>
  );
}

function Radio({ checked }: { checked: boolean }) {
  return (
    <span
      className={`shrink-0 w-5 h-5 rounded-full border-2 flex items-center justify-center ${
        checked ? "border-accent" : "border-line"
      }`}
    >
      {checked && <span className="w-2.5 h-2.5 rounded-full bg-accent" />}
    </span>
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
