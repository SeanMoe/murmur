export type AppTheme = 'hearth' | 'midnight' | 'evergreen' | 'amethyst';

export interface ThemeOption {
  id: AppTheme;
  label: string;
  description: string;
}

export const APP_THEMES: readonly ThemeOption[] = [
  { id: 'hearth', label: 'Hearth', description: 'Warm charcoal & slate' },
  { id: 'midnight', label: 'Midnight', description: 'Deep navy & arctic blue' },
  { id: 'evergreen', label: 'Evergreen', description: 'Pine charcoal & soft emerald' },
  { id: 'amethyst', label: 'Amethyst', description: 'Obsidian violet & lavender' },
] as const;

const VALID_THEMES = new Set<AppTheme>(APP_THEMES.map((t) => t.id));
const THEME_STORAGE_KEY = 'murmur_theme_v1';

export function getThemeLabel(theme: AppTheme): string {
  return APP_THEMES.find((t) => t.id === theme)?.label ?? 'Hearth';
}

export function getNextTheme(theme: AppTheme): AppTheme {
  const idx = APP_THEMES.findIndex((t) => t.id === theme);
  return APP_THEMES[(idx + 1) % APP_THEMES.length].id;
}

export function loadTheme(): AppTheme {
  if (typeof window === 'undefined') return 'hearth';
  try {
    const saved = window.localStorage.getItem(THEME_STORAGE_KEY) as AppTheme | null;
    return saved && VALID_THEMES.has(saved) ? saved : 'hearth';
  } catch {
    return 'hearth';
  }
}

export function applyTheme(theme: AppTheme): void {
  if (typeof document === 'undefined') return;
  document.documentElement.dataset.theme = theme;
}

export function saveTheme(theme: AppTheme): void {
  applyTheme(theme);
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(THEME_STORAGE_KEY, theme);
  } catch {
    // Ignore storage errors
  }
}
