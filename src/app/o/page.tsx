'use client';

// ============================================================
// src/app/o/page.tsx
// "Open on another device" owner transfer page (/o#<ownerKey>).
//
// Security (Plan §2 & Step 3):
//   - The owner key lives in the URL fragment (#), which browsers
//     NEVER send to the server in the HTTP GET request.
//   - This page reads the fragment in the browser, immediately
//     strips it from the address bar, verifies it via POST with
//     the key in the x-owner-key header, saves it in IndexedDB,
//     and redirects to "/".
// ============================================================

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { apiVerifyOwnerKey } from '@/lib/api-client';
import { keySet, kvSet, sidebarUpsert } from '@/lib/local-db';
import { base64ToUint8 } from '@/lib/b64';

export default function OpenOwnerNotePage() {
  const router = useRouter();
  const [status, setStatus] = useState<'verifying' | 'error'>('verifying');

  useEffect(() => {
    let cancelled = false;

    (async () => {
      const rawHash = window.location.hash.replace(/^#/, '').trim();
      // Scrub fragment from history immediately so it doesn't linger
      window.history.replaceState(null, '', '/o');

      if (!/^[0-9a-f]{64}$/i.test(rawHash)) {
        if (!cancelled) setStatus('error');
        return;
      }

      const ownerKey = rawHash.toLowerCase();
      const res = await apiVerifyOwnerKey(ownerKey);
      if (cancelled) return;

      if (!res.data || res.error) {
        setStatus('error');
        return;
      }

      const { id, title, yjsState, isShared, shareToken, updatedAt } = res.data;

      await keySet(id, ownerKey);
      if (yjsState) {
        await kvSet(`yjs:${id}`, Array.from(base64ToUint8(yjsState)));
      }
      await sidebarUpsert({
        id,
        access: 'owner',
        ownerKey,
        isShared,
        ...(isShared && shareToken ? { shareToken } : {}),
        title,
        updatedAt,
      });
      await kvSet('current-note-id', id);

      router.replace('/');
    })();

    return () => {
      cancelled = true;
    };
  }, [router]);

  if (status === 'error') {
    return (
      <main className="flex min-h-screen items-center justify-center bg-white p-4 dark:bg-gray-950">
        <div className="text-center">
          <p className="text-5xl font-bold text-gray-200 dark:text-gray-800">404</p>
          <p className="mt-2 text-sm text-gray-500 dark:text-gray-400">
            This link is invalid or the note no longer exists.
          </p>
          <button
            onClick={() => router.replace('/')}
            className="mt-4 rounded-lg bg-blue-600 px-4 py-2 text-sm text-white hover:bg-blue-700"
          >
            Go to Notepad
          </button>
        </div>
      </main>
    );
  }

  return (
    <main className="flex min-h-screen items-center justify-center bg-white dark:bg-gray-950">
      <div className="flex flex-col items-center gap-3">
        <div className="h-6 w-6 animate-spin rounded-full border-2 border-gray-300 border-t-blue-500" />
        <p className="text-sm text-gray-500 dark:text-gray-400">Opening your note…</p>
      </div>
    </main>
  );
}
