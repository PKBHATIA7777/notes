'use client';

// ============================================================
// src/app/s/[token]/page.tsx
// Shared note page (/s/<token>).
// Visitors can view and edit, see a "Shared note" banner,
// save the shared note to their device sidebar or Google account,
// and report abuse.
// ============================================================

import dynamic from 'next/dynamic';
import { useParams, useRouter } from 'next/navigation';
import { useState, useCallback } from 'react';
import { Flag, Users, BookmarkPlus, Check } from 'lucide-react';
import SettingsMenu from '@/components/SettingsMenu';
import ReportDialog from '@/components/ReportDialog';
import { useAuth } from '@/components/AuthContext';
import { apiSaveSharedToAccount } from '@/lib/api-client';
import { kvSet, type SidebarEntry } from '@/lib/local-db';
import EditorSkeleton from '@/components/EditorSkeleton';

const NoteEditor = dynamic(() => import('@/components/editor/NoteEditor'), {
  ssr: false,
  loading: () => <EditorSkeleton />,
});

const Sidebar = dynamic(() => import('@/components/Sidebar'), { ssr: false });

export default function SharedNotePage() {
  const params = useParams<{ token: string }>();
  const router = useRouter();
  const { user } = useAuth();
  const token = params?.token ?? '';

  const [noteId, setNoteId] = useState<string | null>(null);
  const [title, setTitle] = useState('');
  const [missing, setMissing] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [sidebarKey, setSidebarKey] = useState(0);
  const [showReport, setShowReport] = useState(false);
  const [savedToAccount, setSavedToAccount] = useState(false);

  const handleNoteLoaded = useCallback((entry: SidebarEntry) => {
    setNoteId(entry.id);
    setTitle(entry.title);
    setSidebarKey((k) => k + 1);
  }, []);

  const handleTitleChange = useCallback((t: string) => {
    setTitle(t);
    setSidebarKey((k) => k + 1);
  }, []);

  const handleSidebarSelect = useCallback(
    async (entry: SidebarEntry) => {
      if (entry.access === 'shared' && entry.shareToken) {
        router.push(`/s/${entry.shareToken}`);
        return;
      }
      await kvSet('current-note-id', entry.id);
      router.push('/');
    },
    [router],
  );

  const handleNewNote = useCallback(async () => {
    const { kvDelete } = await import('@/lib/local-db');
    await kvDelete('current-note-id');
    router.push('/');
  }, [router]);

  const handleSaveToAccount = async () => {
    if (!noteId || !token) return;
    const res = await apiSaveSharedToAccount({ noteId, shareToken: token });
    if (res.data?.ok) {
      setSavedToAccount(true);
      setSidebarKey((k) => k + 1);
    }
  };

  if (missing) {
    return (
      <main className="flex min-h-screen items-center justify-center bg-white dark:bg-gray-950">
        <div className="text-center">
          <p className="text-5xl font-bold text-gray-200 dark:text-gray-800">404</p>
          <p className="mt-2 text-gray-500 dark:text-gray-400">Page not found.</p>
          <button
            onClick={handleNewNote}
            className="mt-4 rounded-lg bg-blue-600 px-4 py-2 text-sm text-white hover:bg-blue-700"
          >
            Create a new note
          </button>
        </div>
      </main>
    );
  }

  return (
    <div className="flex h-screen flex-col overflow-hidden bg-white dark:bg-gray-950">
      <header className="z-40 flex shrink-0 items-center justify-between border-b border-gray-200 bg-white/80 px-4 py-2 backdrop-blur-sm dark:border-gray-800 dark:bg-gray-950/80">
        <div className="flex min-w-0 items-center gap-2">
          <button
            onClick={() => setSidebarOpen((o) => !o)}
            title="Toggle sidebar"
            className="flex h-7 w-7 items-center justify-center rounded text-gray-500 hover:bg-gray-100 dark:hover:bg-gray-800"
          >
            ☰
          </button>
          <button
            onClick={handleNewNote}
            className="shrink-0 text-sm font-semibold tracking-tight text-gray-800 dark:text-gray-100"
          >
            📝 Notepad
          </button>
          {title && (
            <span className="hidden max-w-xs truncate text-sm text-gray-500 dark:text-gray-400 sm:block">
              — {title}
            </span>
          )}
        </div>
        <SettingsMenu />
      </header>

      {/* Shared note banner */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-blue-100 bg-blue-50 px-4 py-1.5 text-xs text-blue-800 dark:border-blue-900/50 dark:bg-blue-950/40 dark:text-blue-200">
        <span className="flex items-center gap-1.5">
          <Users size={13} />
          Shared note — anyone with this link can view and edit
        </span>
        <div className="flex items-center gap-2">
          {user && noteId && (
            <button
              type="button"
              disabled={savedToAccount}
              onClick={() => void handleSaveToAccount()}
              className="flex items-center gap-1 rounded bg-blue-100 px-2 py-0.5 font-medium text-blue-800 hover:bg-blue-200 disabled:opacity-70 dark:bg-blue-900/60 dark:text-blue-200"
            >
              {savedToAccount ? <Check size={12} /> : <BookmarkPlus size={12} />}
              {savedToAccount ? 'Saved to account' : 'Save to account'}
            </button>
          )}
          <button
            type="button"
            onClick={() => setShowReport(true)}
            className="flex items-center gap-1 rounded px-2 py-0.5 text-blue-700 hover:bg-blue-100 dark:text-blue-300 dark:hover:bg-blue-900/50"
          >
            <Flag size={12} />
            Report abuse
          </button>
        </div>
      </div>

      <div className="flex flex-1 overflow-hidden">
        <div
          className={[
            'shrink-0 overflow-hidden transition-all duration-200',
            sidebarOpen ? 'w-64' : 'w-0',
          ].join(' ')}
        >
          <Sidebar
            currentNoteId={noteId}
            onNoteSelect={handleSidebarSelect}
            onNewNote={handleNewNote}
            refreshTrigger={sidebarKey}
          />
        </div>

        <main className="flex flex-1 flex-col overflow-y-auto">
          <NoteEditor
            mode="shared"
            shareToken={token}
            onNoteLoaded={handleNoteLoaded}
            onTitleChange={handleTitleChange}
            onNotFound={() => setMissing(true)}
          />
        </main>
      </div>

      {showReport && <ReportDialog shareToken={token} onClose={() => setShowReport(false)} />}
    </div>
  );
}
