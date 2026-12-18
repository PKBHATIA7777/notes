'use client';

// ============================================================
// src/components/ThemeToggle.tsx
// Light / Dark / System toggle button
// ============================================================

import { Moon, Sun, Monitor } from 'lucide-react';
import { useSyncExternalStore } from 'react';
import { type Theme, getStoredTheme, setStoredTheme } from '@/lib/theme';

const CYCLE: Theme[] = ['system', 'light', 'dark'];
const ICONS: Record<Theme, React.ReactNode> = {
  system: <Monitor size={16} />,
  light: <Sun size={16} />,
  dark: <Moon size={16} />,
};
const LABELS: Record<Theme, string> = {
  system: 'System theme',
  light: 'Light mode',
  dark: 'Dark mode',
};

const listeners = new Set<() => void>();

function subscribe(cb: () => void) {
  listeners.add(cb);
  const onStorage = (e: StorageEvent) => {
    if (e.key === 'theme') cb();
  };
  window.addEventListener('storage', onStorage);
  return () => {
    listeners.delete(cb);
    window.removeEventListener('storage', onStorage);
  };
}

export default function ThemeToggle() {
  const theme = useSyncExternalStore<Theme>(
    subscribe,
    getStoredTheme,
    () => 'system',
  );

  const toggle = () => {
    const next = CYCLE[(CYCLE.indexOf(theme) + 1) % CYCLE.length];
    setStoredTheme(next);
    listeners.forEach((cb) => cb());
  };

  return (
    <button
      type="button"
      onClick={toggle}
      title={LABELS[theme]}
      className="flex h-8 w-8 items-center justify-center rounded-md text-gray-500 transition-colors hover:bg-gray-100 hover:text-gray-800 dark:text-gray-400 dark:hover:bg-gray-800 dark:hover:text-gray-100"
    >
      {ICONS[theme]}
    </button>
  );
}
