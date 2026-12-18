'use client';

// ============================================================
// src/components/SettingsMenu.tsx
// Settings popover: Theme selector, optional Google Sign-In/Out,
// Delete Account, and links to Privacy & Terms pages.
// ============================================================

import Link from 'next/link';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Settings, Sun, Moon, Monitor, LogIn, LogOut, Trash2, Shield, FileText } from 'lucide-react';
import { type Theme, getStoredTheme, setStoredTheme } from '@/lib/theme';
import { useAuth } from './AuthContext';

const THEME_OPTIONS: Array<{ value: Theme; label: string; icon: React.ReactNode }> = [
  { value: 'system', label: 'System', icon: <Monitor size={13} /> },
  { value: 'light', label: 'Light', icon: <Sun size={13} /> },
  { value: 'dark', label: 'Dark', icon: <Moon size={13} /> },
];

const listeners = new Set<() => void>();
function subscribeTheme(cb: () => void) {
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
}

export default function SettingsMenu({ onAccountDeleted }: { onAccountDeleted?: () => void }) {
  const { user, signInWithGoogle, signOut, deleteAccount } = useAuth();
  const [open, setOpen] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  const theme = useSyncExternalStore<Theme>(subscribeTheme, getStoredTheme, () => 'system');

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setOpen(false);
        setConfirmDelete(false);
      }
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [open]);

  const handleTheme = (next: Theme) => {
    setStoredTheme(next);
    listeners.forEach((cb) => cb());
  };

  const handleDeleteAccount = async () => {
    setBusy(true);
    setError(null);
    const res = await deleteAccount();
    setBusy(false);
    if (!res.ok) {
      setError(res.error ?? 'Could not delete account.');
      return;
    }
    setConfirmDelete(false);
    setOpen(false);
    onAccountDeleted?.();
  };

  return (
    <div ref={menuRef} className="relative">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        title="Settings"
        className="flex h-8 items-center gap-1.5 rounded-md px-2 text-gray-600 transition-colors hover:bg-gray-100 hover:text-gray-900 dark:text-gray-300 dark:hover:bg-gray-800 dark:hover:text-gray-100"
      >
        <Settings size={15} />
        {user && (
          <span
            className="h-2 w-2 rounded-full bg-emerald-500"
            title={`Signed in as ${user.email ?? 'Google user'}`}
          />
        )}
      </button>

      {open && (
        <div className="absolute right-0 z-50 mt-2 w-72 rounded-xl border border-gray-200 bg-white p-3 shadow-xl dark:border-gray-700 dark:bg-gray-900">
          {/* Theme */}
          <div className="mb-3">
            <div className="mb-1.5 text-[11px] font-semibold uppercase tracking-wider text-gray-400 dark:text-gray-500">
              Theme
            </div>
            <div className="grid grid-cols-3 gap-1 rounded-lg bg-gray-100 p-1 dark:bg-gray-800">
              {THEME_OPTIONS.map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  onClick={() => handleTheme(opt.value)}
                  className={[
                    'flex items-center justify-center gap-1 rounded-md py-1 text-xs font-medium transition-colors',
                    theme === opt.value
                      ? 'bg-white text-gray-900 shadow-sm dark:bg-gray-700 dark:text-gray-100'
                      : 'text-gray-600 hover:text-gray-900 dark:text-gray-400 dark:hover:text-gray-100',
                  ].join(' ')}
                >
                  {opt.icon}
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          {/* Account */}
          <div className="border-t border-gray-200 py-3 dark:border-gray-800">
            <div className="mb-1.5 text-[11px] font-semibold uppercase tracking-wider text-gray-400 dark:text-gray-500">
              Account (optional)
            </div>

            {!user ? (
              <div className="space-y-2">
                <p className="text-xs text-gray-500 dark:text-gray-400">
                  Sync your notes across devices and keep them permanently (anonymous notes expire
                  after 180 days of inactivity).
                </p>
                <button
                  type="button"
                  onClick={() => void signInWithGoogle()}
                  className="flex w-full items-center justify-center gap-2 rounded-lg border border-gray-300 bg-white px-3 py-1.5 text-xs font-medium text-gray-800 hover:bg-gray-50 dark:border-gray-700 dark:bg-gray-800 dark:text-gray-100 dark:hover:bg-gray-700"
                >
                  <LogIn size={14} />
                  Sign in with Google
                </button>
              </div>
            ) : !confirmDelete ? (
              <div className="space-y-2">
                <div className="truncate rounded-lg bg-gray-50 px-2.5 py-1.5 text-xs text-gray-700 dark:bg-gray-800 dark:text-gray-200">
                  {user.email ?? 'Signed in with Google'}
                </div>
                <div className="flex items-center justify-between gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      void signOut();
                      setOpen(false);
                    }}
                    className="flex flex-1 items-center justify-center gap-1.5 rounded-lg border border-gray-200 px-2.5 py-1.5 text-xs font-medium text-gray-700 hover:bg-gray-50 dark:border-gray-700 dark:text-gray-200 dark:hover:bg-gray-800"
                  >
                    <LogOut size={13} />
                    Sign out
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmDelete(true)}
                    className="flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-medium text-red-600 hover:bg-red-50 dark:text-red-400 dark:hover:bg-red-950/40"
                  >
                    <Trash2 size={13} />
                    Delete
                  </button>
                </div>
              </div>
            ) : (
              <div className="space-y-2 rounded-lg border border-red-200 bg-red-50 p-2.5 dark:border-red-900/50 dark:bg-red-950/40">
                <p className="text-xs text-red-800 dark:text-red-200">
                  Delete your account and ALL your notes and images permanently?
                </p>
                {error && <p className="text-xs text-red-600">{error}</p>}
                <div className="flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setConfirmDelete(false)}
                    className="rounded px-2 py-1 text-xs text-gray-700 hover:bg-white/60 dark:text-gray-300"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleDeleteAccount()}
                    className="rounded bg-red-600 px-2.5 py-1 text-xs font-medium text-white hover:bg-red-700 disabled:opacity-50"
                  >
                    {busy ? 'Deleting…' : 'Confirm delete'}
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* Legal links */}
          <div className="flex items-center justify-between border-t border-gray-200 pt-2.5 text-xs text-gray-500 dark:border-gray-800 dark:text-gray-400">
            <Link
              href="/privacy"
              onClick={() => setOpen(false)}
              className="flex items-center gap-1 hover:text-gray-900 dark:hover:text-gray-100"
            >
              <Shield size={12} />
              Privacy
            </Link>
            <Link
              href="/terms"
              onClick={() => setOpen(false)}
              className="flex items-center gap-1 hover:text-gray-900 dark:hover:text-gray-100"
            >
              <FileText size={12} />
              Terms
            </Link>
          </div>
        </div>
      )}
    </div>
  );
}
