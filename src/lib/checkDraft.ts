/**
 * In-progress transfer-check drafts, autosaved to localStorage on
 * every change so Back / navigating away / reload never loses the
 * received quantities the receiver has counted so far.
 *
 * Key scheme: stocktrack:check-draft:v1:<userId>:<entryId>
 * One draft per login + entry, so a different login on a shared
 * phone can never see another user's counted quantities. On top of
 * the keying, the store clears ALL check drafts on logout / 401 /
 * user switch (clearAllCheckDrafts), like entry drafts.
 *
 * A draft is cleared only on successful submit or logout — never
 * just because the user left the screen. Quantities stay strings so
 * a half-typed box ("2.") restores exactly as typed; "" = not
 * counted yet (which is different from an explicit 0 = not received).
 */

export interface CheckDraft {
  v: 1;
  /** Received qty as typed, per sent item id. */
  received: Record<string, string>;
  /** Extra items that arrived but were not on the entry. */
  extras: { itemId: string; qty: string }[];
  savedAt: number;
}

const PREFIX = "stocktrack:check-draft:v1:";

export function checkDraftKey(userId: string, entryId: string): string {
  return `${PREFIX}${userId}:${entryId}`;
}

export function loadCheckDraft(
  userId: string,
  entryId: string
): CheckDraft | null {
  try {
    const raw = window.localStorage.getItem(checkDraftKey(userId, entryId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<CheckDraft>;
    if (!parsed || typeof parsed.received !== "object" || !parsed.received)
      return null;
    const received: Record<string, string> = {};
    for (const [itemId, qty] of Object.entries(parsed.received)) {
      if (typeof qty === "string") received[itemId] = qty;
    }
    const extras = Array.isArray(parsed.extras)
      ? parsed.extras.filter(
          (e): e is { itemId: string; qty: string } =>
            !!e && typeof e.itemId === "string" && typeof e.qty === "string"
        )
      : [];
    return {
      v: 1,
      received,
      extras,
      savedAt: typeof parsed.savedAt === "number" ? parsed.savedAt : 0,
    };
  } catch {
    return null;
  }
}

export function saveCheckDraft(
  userId: string,
  entryId: string,
  draft: Omit<CheckDraft, "v" | "savedAt">
): void {
  try {
    const value: CheckDraft = { v: 1, ...draft, savedAt: Date.now() };
    window.localStorage.setItem(
      checkDraftKey(userId, entryId),
      JSON.stringify(value)
    );
  } catch {
    /* storage full/unavailable: draft is best-effort */
  }
}

export function clearCheckDraft(userId: string, entryId: string): void {
  try {
    window.localStorage.removeItem(checkDraftKey(userId, entryId));
  } catch {
    /* ignore */
  }
}

/** Logout / 401 / user switch: no draft may leak to the next login. */
export function clearAllCheckDrafts(): void {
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

/** True when a restored draft actually carries counted quantities. */
export function checkDraftHasContent(draft: CheckDraft | null): boolean {
  if (!draft) return false;
  return (
    Object.values(draft.received).some((q) => q.trim() !== "") ||
    draft.extras.length > 0
  );
}
