"use client";

import { useState } from "react";
import { useStore } from "@/lib/store";
import type { StaffMember, StaffRole } from "@/lib/types";
import { Button, ErrorBanner, Field, Sheet, inputClass } from "@/components/ui";
import { roleLabel } from "./StaffRow";

/* ------------------------------------------------------------------ */
/* Add staff                                                           */
/* ------------------------------------------------------------------ */

export function AddStaffSheet({
  open,
  onClose,
  onAdded,
}: {
  open: boolean;
  onClose: () => void;
  onAdded: (member: StaffMember) => void;
}) {
  const { actions } = useStore();
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  function close() {
    setName("");
    setPhone("");
    setError("");
    onClose();
  }

  async function submit() {
    if (busy) return;
    if (!name.trim()) {
      setError("Enter the staff member's name.");
      return;
    }
    setBusy(true);
    const result = await actions.addStaff({ name, phone });
    setBusy(false);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    const member = result.value;
    close();
    onAdded(member);
  }

  return (
    <Sheet open={open} onClose={close} title="Add Staff">
      <div className="space-y-4">
        <ErrorBanner message={error} />
        <Field label="Name">
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="e.g. prashant"
            autoComplete="name"
            className={inputClass}
          />
        </Field>
        <Field label="Phone number">
          <input
            value={phone}
            onChange={(e) => setPhone(e.target.value)}
            placeholder="e.g. 98765 43210"
            type="tel"
            inputMode="tel"
            autoComplete="tel"
            className={inputClass}
          />
        </Field>
        <p className="text-sm text-muted">
          New staff start with no role. After adding, tap{" "}
          <span className="font-semibold text-ink">Add Role</span> to make them
          a Sales Purchase Operator and assign a warehouse.
        </p>
        <Button onClick={submit} className="w-full" disabled={busy}>
          {busy ? "Adding…" : "Add Staff"}
        </Button>
        <Button variant="ghost" onClick={close} className="w-full">
          Cancel
        </Button>
      </div>
    </Sheet>
  );
}

/* ------------------------------------------------------------------ */
/* Manage staff                                                        */
/* ------------------------------------------------------------------ */

export function ManageStaffSheet({
  member,
  presetOperator = false,
  onClose,
  onSaved,
  onRemoved,
}: {
  member: StaffMember | null;
  /** Open with the operator role pre-selected (from "Add Role"). */
  presetOperator?: boolean;
  onClose: () => void;
  onSaved: (member: StaffMember) => void;
  onRemoved: (member: StaffMember) => void;
}) {
  const { state, actions } = useStore();

  // Parent remounts this sheet per member (key), so initial state is fresh.
  const [name, setName] = useState(member?.name ?? "");
  const [phone, setPhone] = useState(member?.phone ?? "");
  const [role, setRole] = useState<StaffRole>(
    presetOperator && member?.role === null ? "operator" : member?.role ?? null
  );
  const [businessId, setBusinessId] = useState<string>(member?.businessId ?? "");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirmingRemove, setConfirmingRemove] = useState(false);

  if (!member) return null;
  const isOwner = member.role === "owner";

  async function save() {
    if (!member || busy) return;
    if (!name.trim()) {
      setError("Enter the staff member's name.");
      return;
    }
    if (!isOwner && role === "operator" && !businessId) {
      setError("Choose a warehouse. A Sales Purchase Operator must be assigned to one warehouse.");
      return;
    }
    const patch: Partial<StaffMember> = isOwner
      ? { name: name.trim(), phone: phone.trim() }
      : {
          name: name.trim(),
          phone: phone.trim(),
          role,
          // No role means no warehouse access.
          businessId: role === "operator" ? businessId : null,
        };
    setBusy(true);
    const result = await actions.updateStaff(member.id, patch);
    setBusy(false);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    onSaved({ ...member, ...patch });
    onClose();
  }

  async function remove() {
    if (!member || busy) return;
    setBusy(true);
    const result = await actions.removeStaff(member.id);
    setBusy(false);
    if (!result.ok) {
      setError(result.error);
      setConfirmingRemove(false);
      return;
    }
    onRemoved(member);
    onClose();
  }

  return (
    <Sheet
      open
      onClose={onClose}
      title={isOwner ? "Owner" : `Manage ${member.name}`}
    >
      <div className="space-y-4">
        <ErrorBanner message={error} />

        <Field label="Name">
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            autoComplete="name"
            className={inputClass}
          />
        </Field>
        <Field label="Phone number">
          <input
            value={phone}
            onChange={(e) => setPhone(e.target.value)}
            placeholder="e.g. 98765 43210"
            type="tel"
            inputMode="tel"
            autoComplete="tel"
            className={inputClass}
          />
        </Field>

        {isOwner ? (
          <div className="rounded-xl border border-line bg-card px-4 py-3">
            <p className="text-sm font-semibold text-ink">Role: Owner</p>
            <p className="mt-0.5 text-sm text-muted">
              Full access to both businesses. The owner can edit previous
              entries and manage staff.
            </p>
          </div>
        ) : (
          <>
            <Field label="Role">
              <select
                value={role ?? ""}
                onChange={(e) =>
                  setRole(e.target.value === "operator" ? "operator" : null)
                }
                className={inputClass}
              >
                <option value="">No role</option>
                <option value="operator">Sales Purchase Operator</option>
              </select>
            </Field>

            <Field
              label="Assigned warehouse"
              hint={
                role === "operator"
                  ? "Required. Staff can do Stock In / Stock Out only in this warehouse."
                  : "Assign a role first, then choose the warehouse."
              }
            >
              <select
                value={role === "operator" ? businessId : ""}
                onChange={(e) => setBusinessId(e.target.value)}
                disabled={role !== "operator"}
                className={`${inputClass} disabled:opacity-50`}
              >
                <option value="">None — not assigned</option>
                {state.businesses.map((business) => (
                  <option key={business.id} value={business.id}>
                    {business.name}
                  </option>
                ))}
              </select>
            </Field>

            {role === "operator" && (
              <p className="rounded-xl bg-accent-soft px-4 py-3 text-sm text-ink">
                As a Sales Purchase Operator, {name.trim() || member.name} can
                do Stock In and Stock Out in the assigned warehouse only. They
                cannot view inventory, delete items, or edit previous entries.
              </p>
            )}
            {role === null && (
              <p className="rounded-xl bg-amber-soft px-4 py-3 text-sm text-ink">
                With no role, {name.trim() || member.name} cannot make any
                entries.
              </p>
            )}
          </>
        )}

        <Button onClick={save} className="w-full" disabled={busy}>
          {busy ? "Saving…" : "Save"}
        </Button>

        {!isOwner &&
          (confirmingRemove ? (
            <div className="rounded-xl border border-danger/25 bg-danger-soft px-4 py-3">
              <p className="text-sm font-semibold text-ink">
                Remove {member.name}?
              </p>
              <p className="mt-0.5 text-sm text-muted">
                They will no longer be able to make entries. Entries they
                already added will stay.
              </p>
              <div className="mt-3 flex gap-2">
                <Button variant="danger" onClick={remove} className="flex-1" disabled={busy}>
                  Remove staff
                </Button>
                <Button
                  variant="outline"
                  onClick={() => setConfirmingRemove(false)}
                  className="flex-1"
                >
                  Keep
                </Button>
              </div>
            </div>
          ) : (
            <Button
              variant="ghost"
              onClick={() => setConfirmingRemove(true)}
              className="w-full !text-danger active:!bg-danger-soft"
            >
              Remove staff
            </Button>
          ))}

        <p className="text-center text-xs text-faint">
          Current role: {roleLabel(member)}
        </p>
      </div>
    </Sheet>
  );
}
