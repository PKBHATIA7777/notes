// ============================================================
// src/lib/theme.ts
// Theme helpers — reads from localStorage, applies 'dark' class
// to <html>. Used by ThemeProvider and the toggle button.
// ============================================================

export type Theme = 'light' | 'dark' | 'system';

export function getStoredTheme(): Theme {
  if (typeof window === 'undefined') return 'system';
  return (localStorage.getItem('theme') as Theme) ?? 'system';
}

export function setStoredTheme(theme: Theme): void {
  localStorage.setItem('theme', theme);
  applyTheme(theme);
}

export function applyTheme(theme: Theme): void {
  const root = document.documentElement;
  if (theme === 'dark' || (theme === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches)) {
    root.classList.add('dark');
  } else {
    root.classList.remove('dark');
  }
}

/** Call once on mount to sync the DOM with stored preference */
export function initTheme(): void {
  applyTheme(getStoredTheme());
}
