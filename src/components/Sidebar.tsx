'use client';

// ============================================================
// src/components/Sidebar.tsx
// Left sidebar showing:
//   - Local browser notes from IndexedDB (anonymous owner keys & shared links)
//   - When signed in with Google: synced owned notes + saved shared notes
//     across all devices (never persisted without ownerKey on sign-out).
// ============================================================

import { useEffect, useState, useCallback } from 'react';
import { Plus, Trash2, FileText, Users, Cloud } from 'lucide-react';
import {
  sidebarList, sidebarDelete, keyDelete, sidebarUpsert,
  type SidebarEntry,
} from '@/lib/local-db';
import {
  apiDeleteNote,
  apiListNotes,
  apiGetAccountNotes,
  apiRemoveSavedSharedFromAccount,
} from '@/lib/api-client';
import { useAuth } from './AuthContext';

interface Props {
  currentNoteId: string | null;
  onNoteSelect: (entry: SidebarEntry) => void;
  onNewNote: () => void;
  refreshTrigger: number;
}

async function fetchSyncedEntries(isSignedIn: boolean): Promise<SidebarEntry[]> {
  const local = await sidebarList();
  const byId = new Map<string, SidebarEntry>();

  for (const e of local) {
    byId.set(e.id, e);
  }

  // 1. Refresh titles for local IndexedDB entries
  if (local.length > 0) {
    const ownerItems = local
      .filter((e) => e.access !== 'shared' && Boolean(e.ownerKey))
      .map((e) => ({ id: e.id, ownerKey: e.ownerKey! }));

    const sharedItems = local
      .filter((e) => e.access === 'shared' && Boolean(e.shareToken))
      .map((e) => ({ id: e.id, shareToken: e.shareToken! }));

    if (ownerItems.length > 0 || sharedItems.length > 0) {
      const result = await apiListNotes(ownerItems, sharedItems);
      if (result.data) {
        await Promise.all([
          ...result.data.notes.map((n) => {
            const existing = byId.get(n.id);
            if (!existing) return Promise.resolve();
            const updated: SidebarEntry = {
              ...existing,
              title: n.title || existing.title,
              updatedAt: n.updatedAt,
              isShared: n.isShared,
            };
            byId.set(n.id, updated);
            return sidebarUpsert(updated);
          }),
          ...result.data.sharedNotes.map((n) => {
            const existing = byId.get(n.id);
            if (!existing) return Promise.resolve();
            const updated: SidebarEntry = {
              ...existing,
              title: n.title || existing.title,
              updatedAt: n.updatedAt,
            };
            byId.set(n.id, updated);
            return sidebarUpsert(updated);
          }),
        ]);
      }
    }
  }

  // 2. If signed in, merge all account-synced notes & saved shared notes
  if (isSignedIn) {
    const accRes = await apiGetAccountNotes();
    if (accRes.data) {
      for (const n of accRes.data.notes) {
        const existing = byId.get(n.id);
        byId.set(n.id, {
          ...existing,
          id: n.id,
          access: 'owner',
          title: n.title || existing?.title || '',
          updatedAt: n.updatedAt,
          isShared: n.isShared,
        });
      }
      for (const s of accRes.data.savedSharedNotes) {
        const existing = byId.get(s.id);
        if (existing && existing.access !== 'shared' && existing.ownerKey) continue;
        byId.set(s.id, {
          ...existing,
          id: s.id,
          access: 'shared',
          title: s.title || existing?.title || '',
          updatedAt: s.updatedAt,
        });
      }
    }
  }

  return Array.from(byId.values()).sort(
    (a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime(),
  );
}

export default function Sidebar({ currentNoteId, onNoteSelect, onNewNote, refreshTrigger }: Props) {
  const { user, syncVersion } = useAuth();
  const isSignedIn = Boolean(user);

  const [entries, setEntries] = useState<SidebarEntry[]>([]);
  const [deleting, setDeleting] = useState<string | null>(null);

  const syncFromCloud = useCallback(async () => {
    setEntries(await fetchSyncedEntries(isSignedIn));
  }, [isSignedIn]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const local = await sidebarList();
      if (!cancelled) setEntries(local);
      const synced = await fetchSyncedEntries(isSignedIn);
      if (!cancelled) setEntries(synced);
    })();
    return () => {
      cancelled = true;
    };
  }, [refreshTrigger, isSignedIn, syncVersion]);

  const handleDelete = async (entry: SidebarEntry) => {
    const isSharedVisitor = entry.access === 'shared';
    const msg = isSharedVisitor
      ? `Remove shared note "${entry.title || 'Untitled'}" from your list?`
      : `Delete "${entry.title || 'Untitled'}"? This permanently deletes the note.`;

    if (!confirm(msg)) return;
    setDeleting(entry.id);

    try {
      if (isSharedVisitor) {
        if (isSignedIn) {
          await apiRemoveSavedSharedFromAccount(entry.id);
        }
      } else if (entry.ownerKey || isSignedIn) {
        await apiDeleteNote({ id: entry.id, ownerKey: entry.ownerKey });
      }
    } finally {
      await sidebarDelete(entry.id);
      if (!isSharedVisitor) {
        await keyDelete(entry.id);
      }
      setDeleting(null);
      await syncFromCloud();
      if (entry.id === currentNoteId) onNewNote();
    }
  };

  return (
    <aside className="flex h-full w-64 shrink-0 flex-col border-r border-gray-200 bg-gray-50 dark:border-gray-800 dark:bg-gray-900">
      <div className="flex items-center justify-between border-b border-gray-200 px-3 py-2 dark:border-gray-800">
        <span className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-gray-500 dark:text-gray-400">
          Notes
          {isSignedIn && (
            <span title="Synced with Google account">
              <Cloud size={12} className="text-emerald-500" />
            </span>
          )}
        </span>
        <button
          onClick={onNewNote}
          title="New note"
          className="flex h-6 w-6 items-center justify-center rounded text-gray-500 hover:bg-gray-200 hover:text-gray-800 dark:hover:bg-gray-700 dark:hover:text-gray-100"
        >
          <Plus size={14} />
        </button>
      </div>

      <ul className="flex-1 overflow-y-auto py-1">
        {entries.length === 0 && (
          <li className="px-4 py-6 text-center text-xs text-gray-400 dark:text-gray-600">
            No notes yet. Start typing to create one.
          </li>
        )}
        {entries.map((entry) => {
          const isSharedEntry = entry.access === 'shared';
          return (
            <li
              key={entry.id}
              className={[
                'group flex items-start gap-1 px-2 py-1.5 text-sm transition-colors',
                entry.id === currentNoteId
                  ? 'bg-blue-50 text-blue-700 dark:bg-blue-900/30 dark:text-blue-300'
                  : 'text-gray-700 hover:bg-gray-100 dark:text-gray-300 dark:hover:bg-gray-800',
              ].join(' ')}
            >
              <button
                type="button"
                onClick={() => onNoteSelect(entry)}
                className="flex min-w-0 flex-1 items-start gap-2 px-1 py-0.5 text-left"
              >
                {isSharedEntry ? (
                  <Users size={14} className="mt-0.5 shrink-0 text-blue-500" />
                ) : (
                  <FileText size={14} className="mt-0.5 shrink-0 opacity-50" />
                )}
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-medium">
                    {entry.title || 'Untitled'}
                  </span>
                  <span className="flex items-center gap-1.5 text-xs opacity-60">
                    <span>{new Date(entry.updatedAt).toLocaleDateString()}</span>
                    {isSharedEntry && (
                      <span className="rounded bg-blue-100 px-1 py-0.2 text-[10px] font-medium text-blue-700 dark:bg-blue-900 dark:text-blue-200">
                        Shared
                      </span>
                    )}
                    {!isSharedEntry && entry.isShared && (
                      <span className="rounded bg-emerald-100 px-1 py-0.2 text-[10px] font-medium text-emerald-700 dark:bg-emerald-900 dark:text-emerald-200">
                        Public link
                      </span>
                    )}
                  </span>
                </span>
              </button>

              <button
                type="button"
                onClick={() => handleDelete(entry)}
                disabled={deleting === entry.id}
                title={isSharedEntry ? 'Remove from sidebar' : 'Delete note'}
                className="mt-1 hidden shrink-0 rounded p-1 text-gray-400 hover:bg-red-100 hover:text-red-600 group-hover:flex dark:hover:bg-red-900/30 dark:hover:text-red-400"
              >
                <Trash2 size={12} />
              </button>
            </li>
          );
        })}
      </ul>
    </aside>
  );
}
