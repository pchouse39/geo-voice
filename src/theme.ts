import type { ThemeMode } from "./types.js";

const THEME_STORAGE_KEY = "@geovoice/theme_mode";
const THEME_ORDER: ThemeMode[] = ["auto", "light", "dark"];

export function normalizeThemeMode(raw: string | null | undefined): ThemeMode {
  if (raw === "light" || raw === "dark" || raw === "auto") return raw;
  return "auto";
}

export function nextThemeMode(current: ThemeMode): ThemeMode {
  const idx = THEME_ORDER.indexOf(current);
  return THEME_ORDER[(idx + 1) % THEME_ORDER.length];
}

export function themeModeLabel(mode: ThemeMode): string {
  if (mode === "light") return "日間";
  if (mode === "dark") return "夜間";
  return "自動";
}

export function applyThemeMode(mode: ThemeMode): void {
  if (typeof document !== "undefined") {
    if (mode === "light" || mode === "dark") {
      document.documentElement.dataset.theme = mode;
    } else {
      delete document.documentElement.dataset.theme;
    }
  }
  if (typeof localStorage !== "undefined") {
    try {
      localStorage.setItem(THEME_STORAGE_KEY, mode);
    } catch {
      // Ignore storage error
    }
  }
}
