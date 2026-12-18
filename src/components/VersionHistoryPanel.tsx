'use client';

// ============================================================
// src/components/VersionHistoryPanel.tsx
// Owner-only version history drawer to preview and restore any
// of the last 20 snapshots stored on the server.
// ============================================================

import { useEffect, useState } from 'react';
import { X, History, RotateCcw } from 'lucide-react';
import * as Y from 'yjs';
import { yXmlFragmentToProsemirrorJSON } from '@tiptap/y-tiptap';
import {
  apiListVersions,
  apiRestoreVersion,
  type NoteVersionEntry,
} from '@/lib/api-client';
import { base64ToUint8 } from '@/lib/b64';

interface Props {
  noteId: string;
  ownerKey?: string | null;
  onRestore: (prosemirrorJson: Record<string, unknown>, title: string) => void;
  onClose: () => void;
}

export default function VersionHistoryPanel({ noteId, ownerKey, onRestore, onClose }: Props) {
  const [versions, setVersions] = useState<NoteVersionEntry[]>([]);
  const [selected, setSelected] = useState<NoteVersionEntry | null>(null);
  const [loading, setLoading] = useState(true);
  const [restoring, setRestoring] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const res = await apiListVersions({ id: noteId, ownerKey });
      if (cancelled) return;
      if (res.error || !res.data) {
        setError('Could not load version history.');
      } else {
        setVersions(res.data.versions);
        setSelected(res.data.versions[0] ?? null);
      }
      setLoading(false);
    })();
    return () => {
      cancelled = true;
    };
  }, [noteId, ownerKey]);

  const handleRestore = async () => {
    if (!selected) return;
    if (!confirm('Restore this version? Your current content will be saved as a snapshot first.')) {
      return;
    }
    setRestoring(true);
    setError(null);
    const res = await apiRestoreVersion({
      id: noteId,
      ownerKey,
      versionId: selected.id,
    });
    setRestoring(false);

    if (res.error || !res.data) {
      setError('Could not restore version. Please try again.');
      return;
    }

    try {
      const tempDoc = new Y.Doc();
      Y.applyUpdate(tempDoc, base64ToUint8(res.data.yjsState));
      const json = yXmlFragmentToProsemirrorJSON(tempDoc.getXmlFragment('default'));
      onRestore(json as Record<string, unknown>, res.data.title);
      onClose();
    } catch {
      setError('Restored on server, please refresh to view.');
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-black/40"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="flex h-full w-full max-w-lg flex-col border-l border-gray-200 bg-white shadow-2xl dark:border-gray-800 dark:bg-gray-900">
        <div className="flex items-center justify-between border-b border-gray-200 px-4 py-3 dark:border-gray-800">
          <h2 className="flex items-center gap-2 text-sm font-semibold text-gray-900 dark:text-gray-100">
            <History size={16} />
            Version history (last 20)
          </h2>
          <button
            onClick={onClose}
            className="rounded p-1 text-gray-400 hover:bg-gray-100 hover:text-gray-700 dark:hover:bg-gray-800 dark:hover:text-gray-200"
          >
            <X size={18} />
          </button>
        </div>

        {error && (
          <p className="m-3 rounded-lg bg-red-50 px-3 py-2 text-xs text-red-700 dark:bg-red-950 dark:text-red-300">
            {error}
          </p>
        )}

        {loading ? (
          <div className="flex flex-1 items-center justify-center">
            <div className="h-5 w-5 animate-spin rounded-full border-2 border-gray-300 border-t-blue-500" />
          </div>
        ) : versions.length === 0 ? (
          <div className="flex flex-1 items-center justify-center p-6 text-center text-sm text-gray-500 dark:text-gray-400">
            No previous versions yet. Snapshots are created automatically as you edit over time.
          </div>
        ) : (
          <div className="flex flex-1 overflow-hidden">
            {/* Version list */}
            <ul className="w-48 shrink-0 overflow-y-auto border-r border-gray-200 py-1 dark:border-gray-800">
              {versions.map((v) => (
                <li key={v.id}>
                  <button
                    type="button"
                    onClick={() => setSelected(v)}
                    className={[
                      'w-full px-3 py-2 text-left text-xs transition-colors',
                      selected?.id === v.id
                        ? 'bg-blue-50 text-blue-700 dark:bg-blue-900/40 dark:text-blue-200'
                        : 'text-gray-700 hover:bg-gray-50 dark:text-gray-300 dark:hover:bg-gray-800',
                    ].join(' ')}
                  >
                    <div className="font-medium">
                      {new Date(v.createdAt).toLocaleString(undefined, {
                        month: 'short',
                        day: 'numeric',
                        hour: '2-digit',
                        minute: '2-digit',
                      })}
                    </div>
                    <div className="mt-0.5 truncate opacity-60">
                      {v.previewText || 'Empty note'}
                    </div>
                  </button>
                </li>
              ))}
            </ul>

            {/* Preview pane */}
            <div className="flex flex-1 flex-col overflow-hidden p-4">
              {selected && (
                <>
                  <div className="mb-2 text-xs text-gray-500 dark:text-gray-400">
                    Snapshot from {new Date(selected.createdAt).toLocaleString()}
                  </div>
                  <div className="flex-1 overflow-y-auto whitespace-pre-wrap rounded-lg border border-gray-200 bg-gray-50 p-3 text-sm text-gray-800 dark:border-gray-800 dark:bg-gray-950 dark:text-gray-200">
                    {extractReadableLines(selected.yjsState) || '(Empty note)'}
                  </div>
                  <div className="mt-3 flex justify-end">
                    <button
                      type="button"
                      onClick={handleRestore}
                      disabled={restoring}
                      className="flex items-center gap-1.5 rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-700 disabled:opacity-50"
                    >
                      <RotateCcw size={13} />
                      {restoring ? 'Restoring…' : 'Restore this version'}
                    </button>
                  </div>
                </>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

function extractReadableLines(yjsB64: string): string {
  try {
    const doc = new Y.Doc();
    Y.applyUpdate(doc, base64ToUint8(yjsB64));
    const xml = doc.getXmlFragment('default');
    return xml
      .toString()
      .replace(/<\/(paragraph|heading|blockquote|codeBlock|listItem|taskItem|tableRow)>/gi, '\n')
      .replace(/<[^>]+>/g, '')
      .trim();
  } catch {
    return '';
  }
}
