"use client";

import { useState } from "react";
import { useStore } from "@/lib/store";
import type { StaffMember } from "@/lib/types";
import BusinessSwitcher from "@/components/BusinessSwitcher";
import { Button, Card, PageHeader } from "@/components/ui";
import PermissionsList from "@/components/settings/PermissionsList";
import StaffRow, { roleLabel } from "@/components/settings/StaffRow";
import {
  AddStaffSheet,
  ManageStaffSheet,
} from "@/components/settings/StaffSheets";

function AccountCard() {
  const { state, actions } = useStore();
  const [loggingOut, setLoggingOut] = useState(false);
  const displayName = state.session.displayName;
  return (
    <Card className="p-4">
      <h2 className="text-[15px] font-bold text-ink">Account</h2>
      <p className="mt-1 text-sm text-muted">
        Logged in as{" "}
        <span className="font-semibold text-ink">
          {displayName ?? state.session.authId}
        </span>
        {displayName && state.session.authId && (
          <> ({state.session.authId})</>
        )}
      </p>
      <Button
        variant="outline"
        disabled={loggingOut}
        onClick={async () => {
          if (loggingOut) return;
          setLoggingOut(true);
          await actions.logout();
        }}
        className="mt-3 w-full !text-danger"
      >
        {loggingOut ? "Logging out…" : "Log out"}
      </Button>
    </Card>
  );
}

function SectionTitle({ title, count }: { title: string; count?: number }) {
  return (
    <h3 className="text-sm font-bold text-ink">
      {title}
      {count !== undefined && (
        <span className="ml-1.5 font-semibold text-faint">{count}</span>
      )}
    </h3>
  );
}

export default function SettingsPage() {
  const { state, actions, permissions, currentBusiness, currentStaff, hydrated, online } =
    useStore();
  const [addOpen, setAddOpen] = useState(false);
  const [manageTarget, setManageTarget] = useState<{
    member: StaffMember;
    presetOperator: boolean;
  } | null>(null);
  const [notice, setNotice] = useState("");

  if (!hydrated) {
    return <div className="px-4 pt-10 text-muted">Loading…</div>;
  }

  const businessName = (id: string | null) =>
    state.businesses.find((b) => b.id === id)?.name ?? null;

  const noticeBanner = notice ? (
    <div className="rounded-xl border border-accent/25 bg-accent-soft px-4 py-3 text-sm font-medium text-ink">
      {notice}
    </div>
  ) : null;

  /* -------------------------------------------------------------- */
  /* Staff view                                                      */
  /* -------------------------------------------------------------- */
  if (!permissions.isOwner) {
    const warehouseName = currentStaff
      ? businessName(currentStaff.businessId)
      : null;
    const needsAssignment =
      !currentStaff || currentStaff.role !== "operator" || !warehouseName;

    return (
      <div>
        <PageHeader title="Settings" subtitle="Your profile and access" />
        <div className="space-y-4 px-4">
          {currentStaff ? (
            <Card className="p-4">
              <div className="flex items-center gap-3">
                <span
                  aria-hidden="true"
                  className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-accent-soft text-base font-bold text-accent"
                >
                  {currentStaff.name.trim().charAt(0).toUpperCase() || "?"}
                </span>
                <div className="min-w-0">
                  <p className="truncate text-base font-bold text-ink">
                    {currentStaff.name}
                  </p>
                  <p className="truncate text-sm text-muted">
                    {currentStaff.phone || "No phone number"}
                  </p>
                </div>
              </div>
              <dl className="mt-4 space-y-2.5 border-t border-line pt-4 text-sm">
                <div className="flex items-center justify-between gap-3">
                  <dt className="text-muted">Role</dt>
                  <dd className="font-semibold text-ink">
                    {roleLabel(currentStaff)}
                  </dd>
                </div>
                <div className="flex items-center justify-between gap-3">
                  <dt className="text-muted">Assigned warehouse</dt>
                  <dd className="font-semibold text-ink">
                    {warehouseName ?? "Not assigned"}
                  </dd>
                </div>
              </dl>
            </Card>
          ) : (
            <Card className="p-4">
              <p className="text-[15px] font-semibold text-ink">
                This staff profile is no longer available.
              </p>
              <p className="mt-1 text-sm text-muted">
                Ask the owner to check your staff profile, then log in again.
              </p>
            </Card>
          )}

          {needsAssignment && currentStaff && (
            <div className="rounded-card border border-amber/30 bg-amber-soft px-4 py-3 text-sm text-ink">
              <span className="font-semibold">No warehouse assigned yet.</span>{" "}
              Ask the owner to give you the Sales Purchase Operator role and
              assign a warehouse before making entries.
            </div>
          )}

          <Card className="p-4">
            <h2 className="mb-3 text-[15px] font-bold text-ink">
              What you can do
            </h2>
            <PermissionsList variant="staff" warehouseName={warehouseName} />
          </Card>

          <AccountCard />
        </div>
      </div>
    );
  }

  /* -------------------------------------------------------------- */
  /* Owner view                                                      */
  /* -------------------------------------------------------------- */
  const owners = state.staff.filter((s) => s.role === "owner");
  const operators = state.staff.filter((s) => s.role === "operator");
  const noRole = state.staff.filter((s) => s.role === null);

  return (
    <div>
      <PageHeader
        title="Settings"
        subtitle="Staff, roles and warehouses"
      />
      <div className="space-y-4 px-4">
        {noticeBanner}

        {/* Staff Setting */}
        <Card className="overflow-hidden">
          <div className="px-4 pt-4">
            <h2 className="text-[15px] font-bold text-ink">Staff Setting</h2>
            <p className="mt-1 text-sm text-muted">
              Assign each staff member to one warehouse. They can do Stock In
              and Stock Out only there.
            </p>
            <div className="mt-3">
              <BusinessSwitcher />
            </div>
            <p className="mt-2 text-xs text-faint">
              Viewing {currentBusiness.name}. All staff are listed below — the
              chip on each person shows their assigned warehouse.
            </p>
          </div>

          <div className="mt-2 px-2">
            <div className="px-2 pb-1 pt-3">
              <SectionTitle title="Owner" count={owners.length} />
            </div>
            {owners.map((member) => (
              <StaffRow
                key={member.id}
                member={member}
                warehouseName={null}
                onManage={() =>
                  setManageTarget({ member, presetOperator: false })
                }
              />
            ))}
          </div>

          <div className="mt-1 border-t border-line px-2">
            <div className="px-2 pb-1 pt-3">
              <SectionTitle
                title="Sales Purchase Operator"
                count={operators.length}
              />
            </div>
            {operators.length === 0 ? (
              <p className="px-2 pb-3 text-sm text-muted">
                No operators yet. Add staff below, then give them a role.
              </p>
            ) : (
              operators.map((member) => (
                <StaffRow
                  key={member.id}
                  member={member}
                  warehouseName={businessName(member.businessId)}
                  onManage={() =>
                    setManageTarget({ member, presetOperator: false })
                  }
                />
              ))
            )}
          </div>

          <div className="mt-1 border-t border-line px-2">
            <div className="px-2 pb-1 pt-3">
              <SectionTitle title="No Role Assigned" count={noRole.length} />
            </div>
            {noRole.length === 0 ? (
              <p className="px-2 pb-3 text-sm text-muted">
                Everyone has a role.
              </p>
            ) : (
              noRole.map((member) => (
                <StaffRow
                  key={member.id}
                  member={member}
                  warehouseName={null}
                  onManage={() =>
                    setManageTarget({ member, presetOperator: false })
                  }
                  onAddRole={() =>
                    setManageTarget({ member, presetOperator: true })
                  }
                />
              ))
            )}
          </div>

          <div className="px-4 pb-4 pt-3">
            <Button onClick={() => setAddOpen(true)} disabled={!online} className="w-full">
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
              Add Staff
            </Button>
            {!online && (
              <p className="text-[13px] text-muted mt-2">
                Needs internet to make changes.
              </p>
            )}
          </div>
        </Card>

        {/* Permissions explainer */}
        <Card className="p-4">
          <h2 className="mb-3 text-[15px] font-bold text-ink">
            What staff can do
          </h2>
          <PermissionsList variant="owner" />
        </Card>

        {/* Businesses */}
        <Card className="p-4">
          <h2 className="text-[15px] font-bold text-ink">Businesses</h2>
          <div className="mt-3 divide-y divide-line">
            {state.businesses.map((business) => {
              const itemCount = state.items.filter(
                (i) => i.businessId === business.id
              ).length;
              const entryCount = state.entries.filter(
                (e) => e.businessId === business.id
              ).length;
              const staffCount = state.staff.filter(
                (s) => s.businessId === business.id && s.role === "operator"
              ).length;
              const isCurrent = business.id === state.currentBusinessId;
              return (
                <div
                  key={business.id}
                  className="flex items-center justify-between gap-3 py-3 first:pt-0 last:pb-0"
                >
                  <div className="min-w-0">
                    <p className="flex flex-wrap items-center gap-2 text-[15px] font-semibold text-ink">
                      {business.name}
                      {isCurrent && (
                        <span className="rounded-full bg-accent-soft px-2 py-0.5 text-[11px] font-bold text-accent">
                          Current
                        </span>
                      )}
                    </p>
                    <p className="mt-0.5 text-sm text-muted">
                      {itemCount} {itemCount === 1 ? "item" : "items"} ·{" "}
                      {entryCount} {entryCount === 1 ? "entry" : "entries"} ·{" "}
                      {staffCount} staff assigned
                    </p>
                  </div>
                  {!isCurrent && (
                    <button
                      type="button"
                      onClick={() => actions.setBusiness(business.id)}
                      className="min-h-[44px] shrink-0 rounded-xl border border-line px-3.5 text-sm font-semibold text-ink active:bg-paper"
                    >
                      Switch
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        </Card>

        {/* Data */}
        <Card className="p-4">
          <h2 className="text-[15px] font-bold text-ink">Data</h2>
          <p className="mt-1 text-sm text-muted">
            Your data is saved securely and shared across devices. Log in
            with the same id anywhere to see the same stock and entries.
          </p>
        </Card>

        <AccountCard />
      </div>

      <AddStaffSheet
        open={addOpen}
        onClose={() => setAddOpen(false)}
        onAdded={(member) =>
          setNotice(
            `${member.name} added with no role. Tap Add Role next to their name to assign a warehouse.`
          )
        }
      />

      {manageTarget && (
        <ManageStaffSheet
          key={`${manageTarget.member.id}-${manageTarget.presetOperator ? "add-role" : "manage"}`}
          member={
            state.staff.find((s) => s.id === manageTarget.member.id) ??
            manageTarget.member
          }
          presetOperator={manageTarget.presetOperator}
          onClose={() => setManageTarget(null)}
          onSaved={(member) => setNotice(`${member.name} saved.`)}
          onRemoved={(member) => setNotice(`${member.name} removed.`)}
        />
      )}

    </div>
  );
}
