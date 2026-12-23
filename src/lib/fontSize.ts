/**
 * App-wide font size preference, per login, on this device.
 *
 * Key scheme: stocktrack:font-size:v1:<userId>
 * Stored per user so owner and staff sharing a phone each keep their
 * own size; it survives logout/login on the same device (unlike entry
 * drafts, it is NOT cleared on logout; the login screen keeps the
 * last applied size and the next login's own size applies on sign-in).
 *
 * How it applies: --st-font-scale on <html>. globals.css sets the root
 * font size to calc(16px * var(--st-font-scale)) so rem utilities
 * scale, and every text-[Npx] utility in the app is written as
 * text-[length:calc(Npx_*_var(--st-font-scale,1))] so the px-sized
 * text scales by the same factor. Default (1.06) is the modest
 * app-wide bump over the old 16px base: root 17px, 15px text -> 15.9px.
 */

export type FontSizeOption = "small" | "default" | "large" | "xlarge";

export const FONT_SIZE_OPTIONS: {
  id: FontSizeOption;
  label: string;
  scale: number;
}[] = [
  { id: "small", label: "Small", scale: 0.94 },
  { id: "default", label: "Default", scale: 1.06 },
  { id: "large", label: "Large", scale: 1.18 },
  { id: "xlarge", label: "Extra Large", scale: 1.32 },
];

export const DEFAULT_FONT_SIZE: FontSizeOption = "default";

const PREFIX = "stocktrack:font-size:v1:";

export function fontSizeScale(option: FontSizeOption): number {
  return (
    FONT_SIZE_OPTIONS.find((o) => o.id === option)?.scale ??
    FONT_SIZE_OPTIONS[1].scale
  );
}

export function loadFontSize(userId: string | null): FontSizeOption {
  if (!userId) return DEFAULT_FONT_SIZE;
  try {
    const raw = window.localStorage.getItem(PREFIX + userId);
    if (FONT_SIZE_OPTIONS.some((o) => o.id === raw))
      return raw as FontSizeOption;
  } catch {
    /* storage unavailable */
  }
  return DEFAULT_FONT_SIZE;
}

export function saveFontSize(userId: string, option: FontSizeOption): void {
  try {
    window.localStorage.setItem(PREFIX + userId, option);
  } catch {
    /* storage unavailable: size still applies for this session */
  }
}

/** Apply a scale to the document root (instant, app-wide). */
export function applyFontSize(option: FontSizeOption): void {
  try {
    const root = document.documentElement;
    root.style.setProperty("--st-font-scale", String(fontSizeScale(option)));
    root.dataset.fontSize = option;
  } catch {
    /* ignore */
  }
}

/**
 * Load + apply the stored size for a login. Null (login screen)
 * keeps whatever size is already applied — the last user's — so
 * there is no flash before they log back in; the next login's own
 * size applies as soon as their session loads.
 */
export function applyFontSizeForUser(
  userId: string | null
): FontSizeOption {
  if (!userId) {
    const current = document.documentElement.dataset.fontSize;
    return FONT_SIZE_OPTIONS.some((o) => o.id === current)
      ? (current as FontSizeOption)
      : DEFAULT_FONT_SIZE;
  }
  const option = loadFontSize(userId);
  applyFontSize(option);
  return option;
}
