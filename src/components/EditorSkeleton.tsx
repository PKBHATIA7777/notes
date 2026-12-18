// ============================================================
// src/components/EditorSkeleton.tsx
// Lightweight skeleton loader matching the exact dimensions of
// NoteEditor (toolbar + centered max-w-3xl canvas) for zero CLS.
// ============================================================

export default function EditorSkeleton() {
  return (
    <div
      className="flex min-h-full flex-col bg-white dark:bg-gray-950"
      aria-busy="true"
      aria-label="Loading note editor"
    >
      {/* Toolbar skeleton matching sticky top-0 toolbar height */}
      <div className="sticky top-0 z-20 flex h-[45px] items-center gap-2 border-b border-gray-100 bg-white/95 px-4 dark:border-gray-800/80 dark:bg-gray-950/95">
        <div className="h-6 w-20 animate-pulse rounded bg-gray-100 dark:bg-gray-800" />
        <div className="h-6 w-16 animate-pulse rounded bg-gray-100 dark:bg-gray-800" />
        <div className="h-6 w-24 animate-pulse rounded bg-gray-100 dark:bg-gray-800" />
        <div className="ml-auto h-6 w-20 animate-pulse rounded bg-gray-100 dark:bg-gray-800" />
      </div>

      {/* Document canvas skeleton matching NoteEditor max-w-3xl layout */}
      <div className="mx-auto w-full max-w-3xl flex-1 px-6 py-8 sm:px-10">
        <div className="mb-6 h-9 w-2/5 animate-pulse rounded-md bg-gray-100 dark:bg-gray-800/80" />
        <div className="space-y-3">
          <div className="h-4 w-full animate-pulse rounded bg-gray-100 dark:bg-gray-800/60" />
          <div className="h-4 w-11/12 animate-pulse rounded bg-gray-100 dark:bg-gray-800/60" />
          <div className="h-4 w-4/5 animate-pulse rounded bg-gray-100 dark:bg-gray-800/60" />
          <div className="h-4 w-9/12 animate-pulse rounded bg-gray-100 dark:bg-gray-800/60" />
        </div>
      </div>
    </div>
  );
}
