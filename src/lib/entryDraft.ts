import type { EntryType } from "./types";
import type { DraftLine } from "@/components/new-entry/shared";

/**
 * In-progress Stock In/Out entry drafts, autosaved to localStorage on
 * every change so Back / navigating away / reload never loses typed
 * quantities.
 *
 * Key scheme: stocktrack:entry-draft:v1:<userId>:<entryType>:<warehouseId>
 * One draft per login + entry type + warehouse, so Stock In and Stock
 * Out (and GD vs Glow) each keep their own, and a different login on a
 * shared phone can never see another user's draft. On top of the keying,
 * the store clears ALL drafts on logout / 401 / user switch
 * (clearAllEntryDrafts), so nothing survives a logout.
 *
 * A draft is cleared only on successful save, explicit discard, or
 * logout — never just because the user left the screen.
 */

export interface EntryDraft {
  v: 1;
  lines: DraftLine[];
  partyId: string | null;
  date: string;
  time: string;
  numberOverride: string | null;
  savedAt: number;
}

const PREFIX = "stocktrack:entry-draft:v1:";

export function entryDraftKey(
  userId: string,
  type: EntryType,
  warehouseId: string
): string {
  return `${PREFIX}${userId}:${type}:${warehouseId}`;
}

export function loadEntryDraft(
  userId: string,
  type: EntryType,
  warehouseId: string
): EntryDraft | null {
  try {
    const raw = window.localStorage.getItem(
      entryDraftKey(userId, type, warehouseId)
    );
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<EntryDraft>;
    if (!parsed || !Array.isArray(parsed.lines)) return null;
    const lines = parsed.lines.filter(
      (l): l is DraftLine =>
        !!l && typeof l.itemId === "string" && typeof l.qty === "string"
    );
    return {
      v: 1,
      lines,
      partyId: typeof parsed.partyId === "string" ? parsed.partyId : null,
      date: typeof parsed.date === "string" ? parsed.date : "",
      time: typeof parsed.time === "string" ? parsed.time : "",
      numberOverride:
        typeof parsed.numberOverride === "string"
          ? parsed.numberOverride
          : null,
      savedAt: typeof parsed.savedAt === "number" ? parsed.savedAt : 0,
    };
  } catch {
    return null;
  }
}

export function saveEntryDraft(
  userId: string,
  type: EntryType,
  warehouseId: string,
  draft: Omit<EntryDraft, "v" | "savedAt">
): void {
  try {
    const value: EntryDraft = { v: 1, ...draft, savedAt: Date.now() };
    window.localStorage.setItem(
      entryDraftKey(userId, type, warehouseId),
      JSON.stringify(value)
    );
  } catch {
    /* storage full/unavailable: draft is best-effort */
  }
}

export function clearEntryDraft(
  userId: string,
  type: EntryType,
  warehouseId: string
): void {
  try {
    window.localStorage.removeItem(entryDraftKey(userId, type, warehouseId));
  } catch {
    /* ignore */
  }
}

/** Logout / 401 / user switch: no draft may leak to the next login. */
export function clearAllEntryDrafts(): void {
  try {
    const keys: string[] = [];
    for (let i = 0; i < window.localStorage.length; i++) {
      const key = window.localStorage.key(i);
      if (key && key.startsWith(PREFIX)) keys.push(key);
    }
    for (const key of keys) window.localStorage.removeItem(key);
  } catch {
    /* ignore */
  }
}

/** True when a restored draft actually carries user work worth flagging. */
export function draftHasContent(draft: EntryDraft | null): boolean {
  if (!draft) return false;
  return (
    draft.lines.some((l) => l.qty.trim() !== "") ||
    draft.partyId !== null ||
    (draft.numberOverride !== null && draft.numberOverride.trim() !== "")
  );
}
