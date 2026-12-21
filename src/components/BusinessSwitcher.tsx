"use client";

import { useStore } from "@/lib/store";

/** GD / Glow pill switcher. Staff see only their assigned warehouse (locked). */
export default function BusinessSwitcher() {
  const { state, actions, permissions, currentBusiness } = useStore();

  if (!permissions.isOwner) {
    return (
      <div className="inline-flex items-center gap-2">
        <span className="px-4 min-h-[40px] inline-flex items-center rounded-full bg-white text-black text-sm font-bold">
          {currentBusiness.name}
        </span>
        <span className="text-xs text-muted">your warehouse</span>
      </div>
    );
  }

  return (
    <div className="inline-flex rounded-full border border-line bg-card p-1">
      {state.businesses.map((b) => {
        const active = b.id === state.currentBusinessId;
        return (
          <button
            key={b.id}
            onClick={() => actions.setBusiness(b.id)}
            className={`min-h-[38px] px-5 rounded-full text-sm font-bold transition-colors ${
              active ? "bg-white text-black" : "text-muted active:bg-paper"
            }`}
          >
            {b.name}
          </button>
        );
      })}
    </div>
  );
}
