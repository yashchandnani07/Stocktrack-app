"use client";

import type { StaffMember } from "@/lib/types";
import { formatDate } from "@/lib/format";

function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  return parts
    .slice(0, 2)
    .map((p) => p[0]!.toUpperCase())
    .join("");
}

export function roleLabel(member: StaffMember): string {
  if (member.role === "owner") return "Owner";
  if (member.role === "operator") return "Stock Operator";
  return "No role assigned";
}

export default function StaffRow({
  member,
  warehouseName,
  onManage,
  onAddRole,
}: {
  member: StaffMember;
  warehouseName: string | null;
  onManage: () => void;
  /** Shown instead of the overflow button for staff with no role. */
  onAddRole?: () => void;
}) {
  const isOwner = member.role === "owner";
  const missingWarehouse = member.role === "operator" && !warehouseName;

  return (
    <div className="flex items-center gap-1 py-1">
      <button
        type="button"
        onClick={onManage}
        className="flex min-h-[56px] min-w-0 flex-1 items-center gap-3 rounded-xl px-2 py-2 text-left active:bg-paper"
      >
        <span
          aria-hidden="true"
          className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-sm font-bold ${
            isOwner ? "bg-ink text-paper" : "bg-accent-soft text-accent"
          }`}
        >
          {initials(member.name)}
        </span>
        <span className="min-w-0 flex-1">
          <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="truncate text-[length:calc(15px_*_var(--st-font-scale,1))] font-semibold text-ink">
              {member.name}
            </span>
            {isOwner && (
              <span className="rounded-full bg-accent-soft px-2 py-0.5 text-[length:calc(11px_*_var(--st-font-scale,1))] font-bold text-accent">
                Owner
              </span>
            )}
            {member.role === "operator" &&
              (warehouseName ? (
                <span className="rounded-full bg-accent-soft px-2 py-0.5 text-[length:calc(11px_*_var(--st-font-scale,1))] font-bold text-accent">
                  {warehouseName} warehouse
                </span>
              ) : (
                <span className="rounded-full bg-amber-soft px-2 py-0.5 text-[length:calc(11px_*_var(--st-font-scale,1))] font-bold text-amber">
                  No warehouse
                </span>
              ))}
            {member.role === null && (
              <span className="rounded-full border border-line bg-paper px-2 py-0.5 text-[length:calc(11px_*_var(--st-font-scale,1))] font-bold text-muted">
                No role
              </span>
            )}
          </span>
          <span className="mt-0.5 block truncate text-sm text-muted">
            {member.phone || "No phone number"}
          </span>
          <span className="block text-xs text-faint">
            Added on {formatDate(member.addedOn)}
            {missingWarehouse && " · assign a warehouse to enable entries"}
          </span>
        </span>
      </button>

      {onAddRole ? (
        <button
          type="button"
          onClick={onAddRole}
          className="min-h-[44px] shrink-0 rounded-xl border border-accent px-3.5 text-sm font-semibold text-accent active:bg-accent-soft"
        >
          Add Role
        </button>
      ) : (
        <button
          type="button"
          onClick={onManage}
          aria-label={`Manage ${member.name}`}
          className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-muted active:bg-paper"
        >
          <svg
            width="20"
            height="20"
            viewBox="0 0 24 24"
            fill="currentColor"
            aria-hidden="true"
          >
            <circle cx="12" cy="5" r="1.8" />
            <circle cx="12" cy="12" r="1.8" />
            <circle cx="12" cy="19" r="1.8" />
          </svg>
        </button>
      )}
    </div>
  );
}
