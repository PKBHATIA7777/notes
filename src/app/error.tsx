// ============================================================
// src/app/error.tsx
// Generic error boundary — no stack traces to the client.
// ============================================================
'use client';

export default function GlobalError({ reset }: { error: Error; reset: () => void }) {
  return (
    <main className="flex min-h-screen items-center justify-center bg-white dark:bg-gray-950">
      <div className="text-center">
        <p className="text-2xl font-semibold text-gray-700 dark:text-gray-200">
          Something went wrong.
        </p>
        <button
          onClick={reset}
          className="mt-4 rounded-lg bg-blue-600 px-4 py-2 text-sm text-white hover:bg-blue-700"
        >
          Try again
        </button>
      </div>
    </main>
  );
}
