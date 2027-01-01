export type ThemeMode = "dark" | "light";

export interface AccentColor {
  id: string;
  label: string;
  h: number;
  s: number;
  l: number;
}

export const ACCENT_COLORS: AccentColor[] = [
  { id: "teal", label: "Teal", h: 175, s: 70, l: 44 },
  { id: "purple", label: "Purple", h: 250, s: 84, l: 60 },
  { id: "blue", label: "Blue", h: 213, s: 84, l: 56 },
  { id: "indigo", label: "Indigo", h: 240, s: 80, l: 58 },
  { id: "green", label: "Green", h: 152, s: 70, l: 42 },
  { id: "orange", label: "Orange", h: 30, s: 90, l: 52 },
  { id: "rose", label: "Rose", h: 350, s: 80, l: 58 },
  { id: "pink", label: "Pink", h: 312, s: 78, l: 58 },
];

const STORAGE_THEME = "ow_theme";
const STORAGE_ACCENT = "ow_accent";
const STORAGE_ACCENT_CUSTOM = "ow_accent_custom";
const CUSTOM_ACCENT_ID = "custom";

export function hexToHsl(hex: string): { h: number; s: number; l: number } {
  const normalized = hex.replace("#", "");
  const r = parseInt(normalized.substring(0, 2), 16) / 255;
  const g = parseInt(normalized.substring(2, 4), 16) / 255;
  const b = parseInt(normalized.substring(4, 6), 16) / 255;

  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;

  let h = 0;
  let s = 0;
  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    switch (max) {
      case r:
        h = (g - b) / d + (g < b ? 6 : 0);
        break;
      case g:
        h = (b - r) / d + 2;
        break;
      default:
        h = (r - g) / d + 4;
        break;
    }
    h *= 60;
  }

  return { h: Math.round(h), s: Math.round(s * 100), l: Math.round(l * 100) };
}

export function hslToHex(h: number, s: number, l: number): string {
  const sNorm = s / 100;
  const lNorm = l / 100;
  const c = (1 - Math.abs(2 * lNorm - 1)) * sNorm;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = lNorm - c / 2;

  let r = 0;
  let g = 0;
  let b = 0;
  if (h < 60) {
    r = c;
    g = x;
  } else if (h < 120) {
    r = x;
    g = c;
  } else if (h < 180) {
    g = c;
    b = x;
  } else if (h < 240) {
    g = x;
    b = c;
  } else if (h < 300) {
    r = x;
    b = c;
  } else {
    r = c;
    b = x;
  }

  const toHex = (v: number): string =>
    Math.round((v + m) * 255)
      .toString(16)
      .padStart(2, "0");

  return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
}

export function makeCustomAccent(hex: string): AccentColor {
  const { h, s, l } = hexToHsl(hex);
  return { id: CUSTOM_ACCENT_ID, label: "Custom", h, s, l };
}

function safeGetItem(key: string): string | null {
  try {
    if (
      typeof localStorage !== "undefined" &&
      typeof localStorage.getItem === "function"
    ) {
      return localStorage.getItem(key);
    }
  } catch {
    // Ignore storage errors in test or restricted environments
  }
  return null;
}

function safeSetItem(key: string, value: string): void {
  try {
    if (
      typeof localStorage !== "undefined" &&
      typeof localStorage.setItem === "function"
    ) {
      localStorage.setItem(key, value);
    }
  } catch {
    // Ignore storage errors in test or restricted environments
  }
}

export function getSavedTheme(): ThemeMode {
  return (safeGetItem(STORAGE_THEME) as ThemeMode | null) ?? "dark";
}

export function getSavedAccent(): AccentColor {
  const id = safeGetItem(STORAGE_ACCENT);
  if (id === CUSTOM_ACCENT_ID) {
    const hex = safeGetItem(STORAGE_ACCENT_CUSTOM);
    if (hex) return makeCustomAccent(hex);
  }
  const found = ACCENT_COLORS.find((c) => c.id === id);
  // ACCENT_COLORS is always non-empty — the fallback cast is safe
  // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
  return found ?? ACCENT_COLORS[0]!;
}

export function applyTheme(mode: ThemeMode): void {
  document.documentElement.setAttribute("data-theme", mode);
  safeSetItem(STORAGE_THEME, mode);
}

/** WCAG AA contrast for normal text. */
const MIN_CONTRAST = 4.5;

/**
 * --bg-elevated of each theme (index.css): the background closest to the accent, so a shade that can be read on it
 * can be read on the theme's other backgrounds too.
 */
const HARDEST_BACKGROUND: Record<ThemeMode, string> = {
  light: hslToHex(220, 18, 88),
  dark: hslToHex(222, 15, 27),
};

export function contrastRatio(hexA: string, hexB: string): number {
  const luminance = (hex: string): number => {
    const [r = 0, g = 0, b = 0] = [1, 3, 5].map((at) => {
      const value = parseInt(hex.slice(at, at + 2), 16) / 255;
      return value <= 0.04045
        ? value / 12.92
        : Math.pow((value + 0.055) / 1.055, 2.4);
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const a = luminance(hexA);
  const b = luminance(hexB);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

/** The lightness closest to `l` at which this colour can be read as text in the given theme. */
export function readableLightness(
  h: number,
  s: number,
  l: number,
  mode: ThemeMode,
): number {
  const step = mode === "light" ? -1 : 1;
  let lightness = l;
  while (
    lightness > 0 &&
    lightness < 100 &&
    contrastRatio(hslToHex(h, s, lightness), HARDEST_BACKGROUND[mode]) <
      MIN_CONTRAST
  ) {
    lightness += step;
  }
  return lightness;
}

export function applyAccent(color: AccentColor): void {
  const root = document.documentElement;
  const { h, s, l } = color;
  root.style.setProperty("--accent-h", String(h));
  root.style.setProperty("--accent-s", `${s}%`);
  root.style.setProperty("--accent-l", `${l}%`);
  // index.css picks the shades of the theme that is on.
  for (const mode of ["light", "dark"] as const) {
    const primary = readableLightness(h, s, l, mode);
    const secondaryHue = (h + 22) % 360;
    const secondary = readableLightness(secondaryHue, s, l - 6, mode);
    const hover =
      mode === "light" ? Math.max(primary - 6, 0) : Math.min(primary + 8, 95);
    root.style.setProperty(
      `--accent-primary-${mode}`,
      `hsl(${h}, ${s}%, ${primary}%)`,
    );
    root.style.setProperty(
      `--accent-secondary-${mode}`,
      `hsl(${secondaryHue}, ${s}%, ${secondary}%)`,
    );
    root.style.setProperty(
      `--accent-hover-${mode}`,
      `hsl(${h}, ${Math.min(s + 10, 100)}%, ${hover}%)`,
    );
  }
  root.style.setProperty("--border-focus", `hsla(${h}, ${s}%, ${l}%, 0.4)`);
  safeSetItem(STORAGE_ACCENT, color.id);
  if (color.id === CUSTOM_ACCENT_ID) {
    safeSetItem(STORAGE_ACCENT_CUSTOM, hslToHex(h, s, l));
  }
}

export function initTheme(): void {
  applyTheme(getSavedTheme());
  applyAccent(getSavedAccent());
}

export function withAlpha(hslColor: string, alpha: number): string {
  return hslColor.replace("hsl(", "hsla(").replace(")", `, ${alpha})`);
}

export function avatarColor(text: string): string {
  let hash = 0;
  for (let i = 0; i < text.length; i++) {
    hash = text.charCodeAt(i) + ((hash << 5) - hash);
  }
  const h = Math.abs(hash) % 360;
  return `hsl(${h}, 60%, 45%)`;
}
