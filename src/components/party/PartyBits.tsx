"use client";

import Link from "next/link";
import { Card, PageHeader } from "@/components/ui";
import type { PartyType } from "@/lib/types";
import { PARTY_TYPE_LABEL } from "./party";

export function PartyTypePill({ type }: { type: PartyType }) {
  return (
    <span className="shrink-0 inline-flex items-center min-h-[26px] px-2.5 rounded-full bg-accent-soft text-accent-dark text-xs font-bold">
      {PARTY_TYPE_LABEL[type]}
    </span>
  );
}

/** Shown to staff — parties (and their money totals) are owner-only. */
export function PartyStaffBlocked() {
  return (
    <div>
      <PageHeader title="Party" />
      <div className="px-4">
        <Card className="p-5 text-center">
          <p className="text-[15px] font-semibold text-ink">
            Parties are managed by the owner.
          </p>
          <p className="text-sm text-muted mt-1">
            You can do Stock In and Stock Out from the home screen.
          </p>
          <Link
            href="/"
            className="mt-4 min-h-[48px] px-5 rounded-xl bg-accent text-black font-semibold text-[15px] inline-flex items-center justify-center active:bg-accent-dark"
          >
            Go to Stock
          </Link>
        </Card>
      </div>
    </div>
  );
}

export function Loading() {
  return <div className="px-4 pt-10 text-muted">Loading…</div>;
}
