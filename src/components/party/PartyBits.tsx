"use client";

import Link from "next/link";
import { Card, PageHeader } from "@/components/ui";

/** Shown to staff — party management is owner-only. */
export function PartyStaffBlocked() {
  return (
    <div>
      <PageHeader title="Party" />
      <div className="px-4">
        <Card className="p-5 text-center">
          <p className="text-[length:calc(15px_*_var(--st-font-scale,1))] font-semibold text-ink">
            Parties are managed by the owner.
          </p>
          <p className="text-sm text-muted mt-1">
            You can do Stock In and Stock Out from the home screen.
          </p>
          <Link
            href="/"
            className="mt-4 min-h-[48px] px-5 rounded-xl bg-accent text-onaccent font-semibold text-[length:calc(15px_*_var(--st-font-scale,1))] inline-flex items-center justify-center active:bg-accent-dark"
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
