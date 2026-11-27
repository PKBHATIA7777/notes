'use client';

// ============================================================
// src/app/page.tsx — Home page (IS the editor)
// Must be 'use client' because it uses next/dynamic with ssr:false
// ============================================================

import dynamic from 'next/dynamic';
import ThemeToggle from '@/components/ThemeToggle';

// NoteEditor is a heavy client component — load it dynamically
// to avoid SSR mismatch (IndexedDB / Yjs are browser-only).
const NoteEditor = dynamic(() => import('@/components/editor/NoteEditor'), {
  ssr: false,
  loading: () => (
    <div className="flex min-h-screen items-center justify-center">
      <div className="h-6 w-6 animate-spin rounded-full border-2 border-gray-300 border-t-blue-500" />
    </div>
  ),
});

export default function Home() {
  return (
    <main className="relative min-h-screen bg-white dark:bg-gray-950">
      {/* Minimal top bar */}
      <header className="sticky top-0 z-40 flex items-center justify-between border-b border-gray-200 bg-white/80 px-4 py-2 backdrop-blur-sm dark:border-gray-800 dark:bg-gray-950/80">
        <span className="text-sm font-semibold tracking-tight text-gray-800 dark:text-gray-100">
          📝 Notepad
        </span>
        <ThemeToggle />
      </header>

      {/* Editor fills the rest of the viewport */}
      <NoteEditor />
    </main>
  );
}
