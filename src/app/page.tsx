'use client';

// ============================================================
// src/app/page.tsx — Home page with sidebar + editor (Step 6)
// ============================================================

import dynamic from 'next/dynamic';
import { useState, useCallback } from 'react';
import { useRouter } from 'next/navigation';
import { Share2, Smartphone, History, Users } from 'lucide-react';
import SettingsMenu from '@/components/SettingsMenu';
import ShareDialog from '@/components/ShareDialog';
import TransferDialog from '@/components/TransferDialog';
import VersionHistoryPanel from '@/components/VersionHistoryPanel';
import { useAuth } from '@/components/AuthContext';
import { sidebarGet, sidebarUpsert, type SidebarEntry } from '@/lib/local-db';
import type { RestoreRequest } from '@/components/editor/NoteEditor';
import EditorSkeleton from '@/components/EditorSkeleton';

const NoteEditor = dynamic(() => import('@/components/editor/NoteEditor'), {
  ssr: false,
  loading: () => <EditorSkeleton />,
});

const Sidebar = dynamic(() => import('@/components/Sidebar'), { ssr: false });

export default function Home() {
  const router = useRouter();
  const { user } = useAuth();

  const [activeNoteId, setActiveNoteId] = useState<string | null>(null);
  const [activeOwnerKey, setActiveOwnerKey] = useState<string | null>(null);
  const [activeIsSharedViewer, setActiveIsSharedViewer] = useState(false);
  const [isShared, setIsShared] = useState(false);
  const [cachedShareToken, setCachedShareToken] = useState<string | undefined>(undefined);
  const [skipRemembered, setSkipRemembered] = useState(false);

  const [sidebarKey, setSidebarKey] = useState(0);
  const [editorKey, setEditorKey] = useState(0);
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [title, setTitle] = useState('');

  const [showShareDialog, setShowShareDialog] = useState(false);
  const [showTransferDialog, setShowTransferDialog] = useState(false);
  const [showHistory, setShowHistory] = useState(false);
  const [restoreRequest, setRestoreRequest] = useState<RestoreRequest | null>(null);

  const handleNoteSelect = useCallback(
    (entry: SidebarEntry) => {
      if (entry.access === 'shared' && entry.shareToken) {
        router.push(`/s/${entry.shareToken}`);
        return;
      }
      setActiveNoteId(entry.id);
      setActiveOwnerKey(entry.ownerKey ?? null);
      setActiveIsSharedViewer(entry.access === 'shared');
      setIsShared(Boolean(entry.isShared));
      setCachedShareToken(entry.shareToken);
      setSkipRemembered(false);
      setTitle(entry.title);
      setEditorKey((k) => k + 1);
    },
    [router],
  );

  const handleNewNote = useCallback(() => {
    setActiveNoteId(null);
    setActiveOwnerKey(null);
    setActiveIsSharedViewer(false);
    setIsShared(false);
    setCachedShareToken(undefined);
    setSkipRemembered(true);
    setTitle('');
    setEditorKey((k) => k + 1);
  }, []);

  const handleNoteCreated = useCallback((entry: SidebarEntry) => {
    setActiveNoteId(entry.id);
    setActiveOwnerKey(entry.ownerKey ?? null);
    setActiveIsSharedViewer(false);
    setIsShared(Boolean(entry.isShared));
    setCachedShareToken(entry.shareToken);
    setTitle(entry.title);
    setSidebarKey((k) => k + 1);
  }, []);

  const handleNoteLoaded = useCallback((entry: SidebarEntry) => {
    setActiveNoteId(entry.id);
    setActiveOwnerKey(entry.ownerKey ?? null);
    setActiveIsSharedViewer(entry.access === 'shared');
    setIsShared(Boolean(entry.isShared));
    setCachedShareToken(entry.shareToken);
    setTitle(entry.title);
  }, []);

  const handleTitleChange = useCallback((t: string) => {
    setTitle(t);
    setSidebarKey((k) => k + 1);
  }, []);

  const handleShared = useCallback(
    async (shareToken: string) => {
      setIsShared(true);
      setCachedShareToken(shareToken);
      if (activeNoteId) {
        const existing = await sidebarGet(activeNoteId);
        if (existing) {
          await sidebarUpsert({ ...existing, isShared: true, shareToken });
        }
      }
      setSidebarKey((k) => k + 1);
    },
    [activeNoteId],
  );

  const handleUnshared = useCallback(async () => {
    setIsShared(false);
    setCachedShareToken(undefined);
    if (activeNoteId) {
      const existing = await sidebarGet(activeNoteId);
      if (existing) {
        const updated = { ...existing, isShared: false };
        delete updated.shareToken;
        await sidebarUpsert(updated);
      }
    }
    setSidebarKey((k) => k + 1);
  }, [activeNoteId]);

  const handleRestore = useCallback((content: Record<string, unknown>, restoredTitle: string) => {
    setRestoreRequest((prev) => ({
      seq: (prev?.seq ?? 0) + 1,
      content,
      title: restoredTitle,
    }));
    setSidebarKey((k) => k + 1);
  }, []);

  const canManageNote = Boolean(
    activeNoteId && !activeIsSharedViewer && (activeOwnerKey || user),
  );

  return (
    <div className="flex h-screen flex-col overflow-hidden bg-white dark:bg-gray-950">
      <header className="z-40 flex shrink-0 items-center justify-between border-b border-gray-200 bg-white/80 px-4 py-2 backdrop-blur-sm dark:border-gray-800 dark:bg-gray-950/80">
        <div className="flex min-w-0 items-center gap-2">
          <button
            onClick={() => setSidebarOpen((o) => !o)}
            title="Toggle sidebar"
            className="flex h-7 w-7 items-center justify-center rounded text-gray-500 hover:bg-gray-100 dark:hover:bg-gray-800 md:hidden"
          >
            ☰
          </button>
          <span className="shrink-0 text-sm font-semibold tracking-tight text-gray-800 dark:text-gray-100">
            📝 Notepad
          </span>
          {title && (
            <span className="hidden max-w-xs truncate text-sm text-gray-500 dark:text-gray-400 sm:block">
              — {title}
            </span>
          )}
        </div>

        <div className="flex items-center gap-1.5">
          {canManageNote && (
            <>
              <button
                type="button"
                onClick={() => setShowHistory(true)}
                title="Version history"
                className="flex items-center gap-1.5 rounded-lg border border-gray-200 px-2.5 py-1 text-xs font-medium text-gray-700 hover:bg-gray-100 dark:border-gray-700 dark:text-gray-200 dark:hover:bg-gray-800"
              >
                <History size={14} />
                <span className="hidden sm:inline">History</span>
              </button>

              {activeOwnerKey && (
                <button
                  type="button"
                  onClick={() => setShowTransferDialog(true)}
                  title="Open on another device"
                  className="flex items-center gap-1.5 rounded-lg border border-gray-200 px-2.5 py-1 text-xs font-medium text-gray-700 hover:bg-gray-100 dark:border-gray-700 dark:text-gray-200 dark:hover:bg-gray-800"
                >
                  <Smartphone size={14} />
                  <span className="hidden sm:inline">Other device</span>
                </button>
              )}

              <button
                type="button"
                onClick={() => setShowShareDialog(true)}
                title="Share note"
                className={[
                  'flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-medium transition-colors',
                  isShared
                    ? 'bg-emerald-100 text-emerald-800 hover:bg-emerald-200 dark:bg-emerald-900/50 dark:text-emerald-200'
                    : 'bg-blue-600 text-white hover:bg-blue-700',
                ].join(' ')}
              >
                <Share2 size={14} />
                <span>{isShared ? 'Shared' : 'Share'}</span>
              </button>
            </>
          )}
          <SettingsMenu onAccountDeleted={handleNewNote} />
        </div>
      </header>

      {activeIsSharedViewer && (
        <div className="flex items-center gap-1.5 border-b border-blue-100 bg-blue-50 px-4 py-1 text-xs text-blue-800 dark:border-blue-900/50 dark:bg-blue-950/40 dark:text-blue-200">
          <Users size={13} />
          Shared note saved to your account — you can view and edit
        </div>
      )}

      <div className="flex flex-1 overflow-hidden">
        <div
          className={[
            'shrink-0 overflow-hidden transition-all duration-200',
            sidebarOpen ? 'w-64' : 'w-0',
          ].join(' ')}
        >
          <Sidebar
            currentNoteId={activeNoteId}
            onNoteSelect={handleNoteSelect}
            onNewNote={handleNewNote}
            refreshTrigger={sidebarKey}
          />
        </div>

        <main className="flex flex-1 flex-col overflow-y-auto">
          <NoteEditor
            key={editorKey}
            mode="owner"
            initialNoteId={activeNoteId}
            initialOwnerKey={activeOwnerKey}
            skipRemembered={skipRemembered}
            restoreRequest={restoreRequest}
            onNoteCreated={handleNoteCreated}
            onNoteLoaded={handleNoteLoaded}
            onTitleChange={handleTitleChange}
            onNotFound={handleNewNote}
          />
        </main>
      </div>

      {showShareDialog && activeNoteId && (activeOwnerKey || user) && (
        <ShareDialog
          noteId={activeNoteId}
          ownerKey={activeOwnerKey}
          isShared={isShared}
          cachedShareToken={cachedShareToken}
          onShared={handleShared}
          onUnshared={handleUnshared}
          onClose={() => setShowShareDialog(false)}
        />
      )}

      {showTransferDialog && activeOwnerKey && (
        <TransferDialog
          ownerKey={activeOwnerKey}
          onClose={() => setShowTransferDialog(false)}
        />
      )}

      {showHistory && activeNoteId && (activeOwnerKey || user) && (
        <VersionHistoryPanel
          noteId={activeNoteId}
          ownerKey={activeOwnerKey}
          onRestore={handleRestore}
          onClose={() => setShowHistory(false)}
        />
      )}
    </div>
  );
}
