// ============================================================
// src/app/not-found.tsx
// Generic 404 — identical response regardless of whether the
// resource exists, per Plan §2 "Failure behaviour".
// ============================================================

export default function NotFound() {
  return (
    <main className="flex min-h-screen items-center justify-center bg-white dark:bg-gray-950">
      <div className="text-center">
        <p className="text-5xl font-bold text-gray-200 dark:text-gray-800">404</p>
        <p className="mt-2 text-gray-500 dark:text-gray-400">Page not found.</p>
      </div>
    </main>
  );
}
