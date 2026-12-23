"use client";

/**
 * Activities tab — OWNER ONLY. Read-only audit trail: every Stock In /
 * Stock Out, edit, delete, catalog/staff change, CSV import, transfer
 * check and login, with accurate IST time. Rows are written
 * server-side in the same transaction as each operation
 * (src/lib/server/activity.ts); this page only reads
 * GET /api/activities, which itself returns 403 for staff. There is
 * no delete/edit UI for log rows, by design.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { Button, Card, Chip, EmptyState, PageHeader, SearchInput } from "@/components/ui";
import { useStore } from "@/lib/store";

interface Activity {
  id: string;
  createdAt: string;
  actorUserId: string;
  actorName: string;
  actorRole: string;
  action: string;
  entityLabel: string | null;
  businessName: string | null;
  summary: string;
  detail: string;
  /** True when the entity was deleted after this row was written. */
  entityDeleted: boolean;
  href: string | null;
}

interface ActorOption {
  userId: string;
  name: string;
  role: string;
}

const RANGES = [
  { id: "today", label: "Today" },
  { id: "week", label: "Last 7 days" },
  { id: "all", label: "All time" },
] as const;

const ACTION_FILTERS = [
  { id: "all", label: "All" },
  // Exact action ids: Stock In and Stock Out filter separately
  // (the API's combined `stock` group stays available for API users).
  { id: "entry.stock_in", label: "Stock In" },
  { id: "entry.stock_out", label: "Stock Out" },
  { id: "entry_changes", label: "Entry edits" },
  { id: "items", label: "Items" },
  { id: "categories", label: "Categories" },
  { id: "parties", label: "Parties" },
  { id: "staff", label: "Staff" },
  { id: "import", label: "CSV Import" },
  { id: "checks", label: "Checks" },
  { id: "login", label: "Login" },
] as const;

const PAGE_SIZE = 50;

/** IST day key (yyyy-mm-dd in Asia/Kolkata) for grouping. */
function istDayKey(iso: string): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date(iso));
}

function istDayLabel(iso: string): string {
  const key = istDayKey(iso);
  const today = istDayKey(new Date().toISOString());
  const yesterday = istDayKey(
    new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString()
  );
  if (key === today) return "Today";
  if (key === yesterday) return "Yesterday";
  return new Intl.DateTimeFormat("en-IN", {
    timeZone: "Asia/Kolkata",
    day: "numeric",
    month: "short",
    year: "numeric",
    weekday: "short",
  }).format(new Date(iso));
}

/** "5:42 PM IST" — always IST, whatever the phone timezone is. */
function istTime(iso: string): string {
  const time = new Intl.DateTimeFormat("en-IN", {
    timeZone: "Asia/Kolkata",
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  })
    .format(new Date(iso))
    .toUpperCase();
  return `${time} IST`;
}

/** Small coloured dot per action kind (theme tokens only). */
function dotClass(action: string): string {
  if (action === "entry.stock_in") return "bg-accent";
  if (action === "entry.stock_out") return "bg-out";
  if (action.endsWith(".delete")) return "bg-danger";
  if (action.endsWith(".edit")) return "bg-amber";
  if (action.startsWith("auth.")) return "bg-faint";
  return "bg-accent";
}

function ActivityRow({ activity }: { activity: Activity }) {
  const body = (
    <>
      <span
        aria-hidden
        className={`mt-[7px] h-2.5 w-2.5 shrink-0 rounded-full ${dotClass(activity.action)}`}
      />
      <span className="min-w-0 flex-1">
        <span className="block text-[length:calc(15px_*_var(--st-font-scale,1))] font-semibold leading-snug text-ink">
          {activity.summary}
        </span>
        {activity.detail && (
          <span className="mt-0.5 block text-[length:calc(13px_*_var(--st-font-scale,1))] leading-snug text-muted">
            {activity.detail}
          </span>
        )}
        <span className="mt-1 block text-[length:calc(13px_*_var(--st-font-scale,1))] text-faint">
          {istTime(activity.createdAt)} ·{" "}
          {activity.actorRole === "owner" ? "Owner" : "Staff"}
          {activity.businessName ? ` · ${activity.businessName}` : ""}
          {/* Earlier row for an entity deleted since: no tap link
              (href is null from the API), just say why. The delete
              row itself already says "deleted" in its summary. */}
          {activity.entityDeleted && !activity.action.endsWith(".delete")
            ? " · deleted"
            : ""}
        </span>
      </span>
      {activity.href && (
        <svg
          aria-hidden
          width="18"
          height="18"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.2"
          strokeLinecap="round"
          strokeLinejoin="round"
          className="mt-1 shrink-0 text-faint"
        >
          <path d="M9.5 5.5L16 12l-6.5 6.5" />
        </svg>
      )}
    </>
  );
  const className =
    "flex min-h-[64px] items-start gap-3 px-4 py-3.5 text-left";
  return activity.href ? (
    <Link href={activity.href} className={`${className} active:bg-paper`}>
      {body}
    </Link>
  ) : (
    <div className={className}>{body}</div>
  );
}

export default function ActivitiesPage() {
  const { permissions, hydrated } = useStore();
  const [range, setRange] = useState<string>("all");
  const [action, setAction] = useState<string>("all");
  const [actor, setActor] = useState<string>("all");
  const [search, setSearch] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [activities, setActivities] = useState<Activity[]>([]);
  const [actors, setActors] = useState<ActorOption[]>([]);
  const [total, setTotal] = useState(0);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState("");
  const requestSeq = useRef(0);

  useEffect(() => {
    const t = setTimeout(() => setDebouncedSearch(search.trim()), 300);
    return () => clearTimeout(t);
  }, [search]);

  const fetchPage = useCallback(
    async (cursor: string | null) => {
      const seq = ++requestSeq.current;
      if (cursor) setLoadingMore(true);
      else setLoading(true);
      setError("");
      const params = new URLSearchParams({
        range,
        action,
        limit: String(PAGE_SIZE),
      });
      if (actor !== "all") params.set("actor", actor);
      if (debouncedSearch) params.set("q", debouncedSearch);
      if (cursor) params.set("cursor", cursor);
      try {
        const res = await fetch(`/api/activities?${params.toString()}`, {
          credentials: "same-origin",
        });
        const body = await res.json().catch(() => null);
        if (seq !== requestSeq.current) return; // stale response
        if (!res.ok || !body?.ok) {
          throw new Error(body?.error || "Could not load activities.");
        }
        setActivities((prev) =>
          cursor ? [...prev, ...body.activities] : body.activities
        );
        setActors(body.actors ?? []);
        setTotal(body.total ?? 0);
        setNextCursor(body.nextCursor ?? null);
      } catch (err) {
        if (seq !== requestSeq.current) return;
        setError(
          err instanceof Error ? err.message : "Could not load activities."
        );
      } finally {
        if (seq === requestSeq.current) {
          setLoading(false);
          setLoadingMore(false);
        }
      }
    },
    [range, action, actor, debouncedSearch]
  );

  useEffect(() => {
    if (hydrated && permissions.isOwner) void fetchPage(null);
  }, [hydrated, permissions.isOwner, fetchPage]);

  const groups = useMemo(() => {
    const out: { key: string; label: string; rows: Activity[] }[] = [];
    for (const activity of activities) {
      const key = istDayKey(activity.createdAt);
      const last = out[out.length - 1];
      if (last && last.key === key) last.rows.push(activity);
      else out.push({ key, label: istDayLabel(activity.createdAt), rows: [activity] });
    }
    return out;
  }, [activities]);

  if (!hydrated) {
    return (
      <div className="px-4 py-14 text-center">
        <p className="text-[length:calc(15px_*_var(--st-font-scale,1))] font-semibold text-ink">
          Loading…
        </p>
      </div>
    );
  }

  // Staff never see this tab in the nav; a direct visit lands here.
  // The API independently returns 403 for staff.
  if (!permissions.isOwner) {
    return (
      <div>
        <PageHeader title="Activities" />
        <div className="px-4">
          <Card className="p-5 text-center">
            <p className="text-[length:calc(15px_*_var(--st-font-scale,1))] font-semibold text-ink">
              Activities are visible to the owner only.
            </p>
            <p className="mt-1 text-sm text-muted">
              You can do Stock In and Stock Out from the home screen.
            </p>
            <Link
              href="/"
              className="mt-4 inline-flex min-h-[48px] items-center justify-center rounded-xl bg-accent px-5 text-[length:calc(15px_*_var(--st-font-scale,1))] font-semibold text-onaccent active:bg-accent-dark"
            >
              Go to Stock
            </Link>
          </Card>
        </div>
      </div>
    );
  }

  const filtersActive =
    range !== "all" || action !== "all" || actor !== "all" || debouncedSearch;

  return (
    <div className="pb-6">
      <header className="px-4 pt-6 pb-3">
        <div className="flex items-center justify-between gap-3">
          <h1 className="text-[length:calc(32px_*_var(--st-font-scale,1))] leading-9 font-normal text-ink">
            Activities
          </h1>
          <Button
            variant="outline"
            onClick={() => void fetchPage(null)}
            disabled={loading}
            className="shrink-0 !min-h-[48px] !px-4"
          >
            Refresh
          </Button>
        </div>
        <p className="mt-0.5 text-sm text-muted">
          Every stock entry and change, with time
        </p>
      </header>

      <div className="space-y-3 px-4">
        <SearchInput
          value={search}
          onChange={setSearch}
          placeholder="Search person, item, entry no…"
        />

        <div className="flex gap-2 overflow-x-auto pb-1 [-ms-overflow-style:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
          {RANGES.map((r) => (
            <Chip
              key={r.id}
              label={r.label}
              active={range === r.id}
              onClick={() => setRange(r.id)}
            />
          ))}
        </div>

        <div className="flex gap-2 overflow-x-auto pb-1 [-ms-overflow-style:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
          {ACTION_FILTERS.map((a) => (
            <Chip
              key={a.id}
              label={a.label}
              active={action === a.id}
              onClick={() => setAction(a.id)}
            />
          ))}
        </div>

        <label className="block">
          <span className="mb-1.5 block text-sm font-semibold text-ink">
            Person
          </span>
          <select
            value={actor}
            onChange={(e) => setActor(e.target.value)}
            className="min-h-[52px] w-full rounded-xl border border-line bg-card px-4 text-[length:calc(15px_*_var(--st-font-scale,1))] font-medium text-ink outline-none focus:border-ink/40"
          >
            <option value="all">All users</option>
            {actors.map((a) => (
              <option key={a.userId} value={a.userId}>
                {a.name} ({a.role === "owner" ? "Owner" : "Staff"})
              </option>
            ))}
          </select>
        </label>

        {/* Keep the previous rows on screen while a filter/search/
            refresh loads (subtle "Updating…" below) instead of
            blanking the list to a loading card on every tap. The
            full loading/error/empty cards only show when there are
            no rows to keep. */}
        {error && activities.length === 0 ? (
          <Card className="p-5 text-center">
            <p className="text-[length:calc(15px_*_var(--st-font-scale,1))] font-semibold text-danger">
              {error}
            </p>
            <Button onClick={() => void fetchPage(null)} className="mt-4">
              Try again
            </Button>
          </Card>
        ) : loading && activities.length === 0 ? (
          <Card>
            <EmptyState title="Loading activities…" />
          </Card>
        ) : activities.length === 0 ? (
          <Card>
            {filtersActive ? (
              <EmptyState
                title="No activities match"
                message="Try a different person, type or date."
              />
            ) : (
              <EmptyState
                title="No activities yet"
                message="Logging starts now. Every Stock In, Stock Out and change will appear here with its exact time."
              />
            )}
          </Card>
        ) : (
          <>
            {error && (
              <Card className="p-4 text-center">
                <p className="text-[length:calc(14px_*_var(--st-font-scale,1))] font-semibold text-danger">
                  {error}
                </p>
                <Button onClick={() => void fetchPage(null)} className="mt-3">
                  Try again
                </Button>
              </Card>
            )}
            <p
              aria-live="polite"
              className="text-[length:calc(13px_*_var(--st-font-scale,1))] text-muted"
            >
              Showing {activities.length} of {total}{" "}
              {total === 1 ? "activity" : "activities"} · newest first · times
              in IST
              {loading ? " · Updating…" : ""}
            </p>
            <div
              aria-busy={loading || undefined}
              className={`space-y-3 transition-opacity ${loading ? "opacity-60" : ""}`}
            >
            {groups.map((group) => (
              <section key={group.key}>
                <h2 className="mb-2 mt-4 text-[length:calc(13px_*_var(--st-font-scale,1))] font-bold uppercase tracking-wide text-faint">
                  {group.label}
                </h2>
                <Card className="divide-y divide-line overflow-hidden">
                  {group.rows.map((activity) => (
                    <ActivityRow key={activity.id} activity={activity} />
                  ))}
                </Card>
              </section>
            ))}
            </div>
            {nextCursor && (
              <Button
                variant="outline"
                onClick={() => void fetchPage(nextCursor)}
                disabled={loadingMore}
                className="w-full"
              >
                {loadingMore ? "Loading…" : "Show older activities"}
              </Button>
            )}
          </>
        )}
      </div>
    </div>
  );
}
