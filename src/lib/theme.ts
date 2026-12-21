export type AppTheme = 'hearth' | 'midnight';

const THEME_STORAGE_KEY = 'murmur_theme_v1';

export function loadTheme(): AppTheme {
  if (typeof window === 'undefined') return 'hearth';
  try {
    const saved = window.localStorage.getItem(THEME_STORAGE_KEY);
    return saved === 'midnight' ? 'midnight' : 'hearth';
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
