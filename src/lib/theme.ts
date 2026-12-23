/**
 * App theme preference, per login, on this device.
 *
 * Key scheme: stocktrack:theme:v1:<userId> — survives reload and
 * logout/login on the same device; owner and staff sharing a phone
 * each keep their own. The login screen keeps the last applied theme
 * (no flash, no data leak); the next login's theme applies as soon as
 * their session loads.
 *
 * Palettes live as CSS variables in globals.css under
 * html[data-theme="..."]; tailwind.config.ts maps the color tokens
 * (paper/card/ink/muted/faint/line/accent/danger/amber/out/onaccent)
 * to those variables. The swatch hexes below are only for the
 * Settings preview cards — keep them in sync with globals.css.
 *
 * Contrast (WCAG ratio, worst of paper/card): ink >= 13.6, muted
 * >= 6.8, faint >= 4.9, accent (stock-in green) >= 4.5, danger
 * (stock-out red) >= 5.8, text on accent/out buttons >= 5.0 in
 * every theme.
 */

export type ThemeId = "dark" | "light" | "cream" | "forest" | "slate";

export interface ThemeOption {
  id: ThemeId;
  label: string;
  description: string;
  swatches: { paper: string; card: string; ink: string; accent: string };
}

export const THEME_OPTIONS: ThemeOption[] = [
  {
    id: "dark",
    label: "Dark",
    description: "Finora black",
    swatches: { paper: "#0A0A0C", card: "#16161A", ink: "#F4F4F5", accent: "#4ADE80" },
  },
  {
    id: "light",
    label: "Light",
    description: "Clean white",
    swatches: { paper: "#FAFAF9", card: "#FFFFFF", ink: "#18181B", accent: "#15803D" },
  },
  {
    id: "cream",
    label: "Cream",
    description: "Warm paper",
    swatches: { paper: "#F7F2E9", card: "#FFFCF5", ink: "#292524", accent: "#466E0C" },
  },
  {
    id: "forest",
    label: "Forest",
    description: "Deep green",
    swatches: { paper: "#0C1512", card: "#14201B", ink: "#ECFDF5", accent: "#4ADE80" },
  },
  {
    id: "slate",
    label: "Slate",
    description: "Blue grey",
    swatches: { paper: "#101826", card: "#1B2638", ink: "#F1F5F9", accent: "#34D399" },
  },
];

export const DEFAULT_THEME: ThemeId = "dark";

const PREFIX = "stocktrack:theme:v1:";

export function loadTheme(userId: string | null): ThemeId {
  if (!userId) return DEFAULT_THEME;
  try {
    const raw = window.localStorage.getItem(PREFIX + userId);
    if (THEME_OPTIONS.some((o) => o.id === raw)) return raw as ThemeId;
  } catch {
    /* storage unavailable */
  }
  return DEFAULT_THEME;
}

export function saveTheme(userId: string, theme: ThemeId): void {
  try {
    window.localStorage.setItem(PREFIX + userId, theme);
  } catch {
    /* storage unavailable: theme still applies for this session */
  }
}

/** Apply a theme to the document root (instant, app-wide). */
export function applyTheme(theme: ThemeId): void {
  try {
    document.documentElement.dataset.theme = theme;
  } catch {
    /* ignore */
  }
}

/**
 * Load + apply the stored theme for a login. Null (login screen)
 * keeps whatever theme is already applied — the last user's — so
 * there is no flash to a different theme before they log back in.
 */
export function applyThemeForUser(userId: string | null): ThemeId {
  if (!userId) {
    const current = document.documentElement.dataset.theme;
    return THEME_OPTIONS.some((o) => o.id === current)
      ? (current as ThemeId)
      : DEFAULT_THEME;
  }
  const theme = loadTheme(userId);
  applyTheme(theme);
  return theme;
}
