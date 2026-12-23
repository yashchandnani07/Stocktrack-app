"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useStore } from "@/lib/store";

function Icon({ d, active }: { d: React.ReactNode; active: boolean }) {
  return (
    <svg
      width="24"
      height="24"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={active ? 2.2 : 1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {d}
    </svg>
  );
}

const ICONS = {
  party: (
    <>
      <circle cx="9" cy="8" r="3.2" />
      <path d="M3.5 19c.6-3 2.8-4.5 5.5-4.5S13.9 16 14.5 19" />
      <circle cx="17" cy="9" r="2.6" />
      <path d="M16.5 14.6c2.2.2 3.7 1.6 4.1 4" />
    </>
  ),
  entry: (
    <>
      <path d="M6 3h12v18l-2-1.4L14 21l-2-1.4L10 21l-2-1.4L6 21Z" />
      <path d="M9 8h6M9 12h6" />
    </>
  ),
  stock: (
    <>
      <path d="M4 8l8-4 8 4v8l-8 4-8-4Z" />
      <path d="M4 8l8 4 8-4M12 12v8" />
    </>
  ),
  items: (
    <>
      <path d="M4 6h16M4 12h16M4 18h10" />
      <circle cx="19" cy="18" r="1.6" fill="currentColor" stroke="none" />
    </>
  ),
  activities: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M12 7.5V12l3 2" />
    </>
  ),
  settings: (
    <>
      <circle cx="12" cy="12" r="3.2" />
      <path d="M12 3v3M12 18v3M3 12h3M18 12h3M5.6 5.6l2.1 2.1M16.3 16.3l2.1 2.1M18.4 5.6l-2.1 2.1M7.7 16.3l-2.1 2.1" />
    </>
  ),
};

export default function BottomNav() {
  const pathname = usePathname();
  const { permissions } = useStore();

  const tabs = [
    { href: "/party", label: "Party", icon: ICONS.party, ownerOnly: true },
    { href: "/entry", label: "Entries", icon: ICONS.entry, ownerOnly: false },
    { href: "/", label: "Stock", icon: ICONS.stock, ownerOnly: false },
    { href: "/items", label: "Items", icon: ICONS.items, ownerOnly: true },
    // Owner-only audit trail; staff nav is unchanged (3 tabs).
    { href: "/activities", label: "Activities", icon: ICONS.activities, ownerOnly: true },
    { href: "/settings", label: "Settings", icon: ICONS.settings, ownerOnly: false },
  ].filter((t) => permissions.isOwner || !t.ownerOnly);

  const isActive = (href: string) =>
    href === "/" ? pathname === "/" : pathname.startsWith(href);

  return (
    <nav className="fixed bottom-0 inset-x-0 z-40 bg-paper/95 backdrop-blur shadow-nav print:hidden">
      <div className="mx-auto max-w-3xl flex">
        {tabs.map((tab) => {
          const active = isActive(tab.href);
          return (
            <Link
              key={tab.href}
              href={tab.href}
              className={`flex-1 min-w-0 min-h-[64px] pb-[env(safe-area-inset-bottom)] flex flex-col items-center justify-center gap-1 ${
                tabs.length > 5
                  ? "text-[length:calc(10px_*_min(var(--st-font-scale,1),1.18))]"
                  : "text-[length:calc(11px_*_var(--st-font-scale,1))]"
              } font-semibold whitespace-nowrap ${
                active ? "text-ink" : "text-faint"
              }`}
            >
              <Icon d={tab.icon} active={active} />
              {tab.label}
            </Link>
          );
        })}
      </div>
    </nav>
  );
}
