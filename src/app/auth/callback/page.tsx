'use client';

// ============================================================
// src/app/auth/callback/page.tsx
// Handles Google OAuth PKCE redirect from Supabase Auth,
// claims local anonymous notes, and redirects back to "/".
// ============================================================

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { getBrowserSupabase } from '@/lib/supabase-browser';
import { useAuth } from '@/components/AuthContext';

export default function AuthCallbackPage() {
  const router = useRouter();
  const { claimLocalNotes } = useAuth();
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;

    (async () => {
      try {
        const supabase = getBrowserSupabase();
        const params = new URLSearchParams(window.location.search);
        const code = params.get('code');
        const errDesc = params.get('error_description');

        if (errDesc) {
          if (!cancelled) setErrorMsg('Google sign-in was cancelled or failed.');
          return;
        }

        if (code) {
          const { error } = await supabase.auth.exchangeCodeForSession(code);
          if (error && !cancelled) {
            setErrorMsg('Could not complete sign-in. Please try again.');
            return;
          }
        }

        await claimLocalNotes();
        if (!cancelled) {
          router.replace('/');
        }
      } catch {
        if (!cancelled) setErrorMsg('Could not complete sign-in.');
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [claimLocalNotes, router]);

  if (errorMsg) {
    return (
      <main className="flex min-h-screen items-center justify-center bg-white p-4 dark:bg-gray-950">
        <div className="max-w-sm text-center">
          <p className="text-sm text-red-600 dark:text-red-400">{errorMsg}</p>
          <button
            onClick={() => router.replace('/')}
            className="mt-4 rounded-lg bg-blue-600 px-4 py-2 text-sm text-white hover:bg-blue-700"
          >
            Back to Notepad
          </button>
        </div>
      </main>
    );
  }

  return (
    <main className="flex min-h-screen items-center justify-center bg-white dark:bg-gray-950">
      <div className="flex flex-col items-center gap-3">
        <div className="h-6 w-6 animate-spin rounded-full border-2 border-gray-300 border-t-blue-500" />
        <p className="text-sm text-gray-500 dark:text-gray-400">Signing you in and syncing notes…</p>
      </div>
    </main>
  );
}
