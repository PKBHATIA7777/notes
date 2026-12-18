import Link from 'next/link';
import type { Metadata } from 'next';

export const metadata: Metadata = {
  title: 'Privacy Policy — Notepad',
  robots: { index: false, follow: false },
};

export default function PrivacyPage() {
  return (
    <main className="min-h-screen bg-white px-4 py-12 text-gray-800 dark:bg-gray-950 dark:text-gray-200">
      <div className="mx-auto max-w-2xl space-y-6">
        <div className="flex items-center justify-between">
          <h1 className="text-2xl font-bold">Privacy Policy</h1>
          <Link href="/" className="text-sm text-blue-600 hover:underline dark:text-blue-400">
            ← Back to Notepad
          </Link>
        </div>

        <p className="text-sm text-gray-600 dark:text-gray-400">
          Plain-language summary of how this free notepad handles your data.
        </p>

        <section className="space-y-2 text-sm leading-relaxed">
          <h2 className="text-base font-semibold">1. Notes without an account</h2>
          <p>
            You can create and edit notes without signing in. Your browser generates a random
            owner key stored locally in IndexedDB, and the server stores only a cryptographic hash
            of that key. Note contents are encrypted on the server (AES-256-GCM).
          </p>
        </section>

        <section className="space-y-2 text-sm leading-relaxed">
          <h2 className="text-base font-semibold">2. Expiry</h2>
          <p>
            Anonymous notes that have no activity for 180 days are automatically deleted along with
            their version history and uploaded images. Notes claimed by or created under a signed-in
            Google account do not expire.
          </p>
        </section>

        <section className="space-y-2 text-sm leading-relaxed">
          <h2 className="text-base font-semibold">3. Sharing &amp; images</h2>
          <p>
            Notes are private by default. If you click Share, anyone with the generated share link
            can view and edit that note until you click Unshare. Uploaded images are stripped of
            EXIF/location metadata and served only through short-lived signed URLs after access
            verification.
          </p>
        </section>

        <section className="space-y-2 text-sm leading-relaxed">
          <h2 className="text-base font-semibold">4. Optional Google sign-in</h2>
          <p>
            If you choose to sign in with Google, we store only your account ID and email address
            via Supabase Auth to sync your notes list across devices. We do not use ad trackers or
            analytics that log private keys or share tokens. You can permanently delete your account
            and all your notes and images at any time from Settings.
          </p>
        </section>
      </div>
    </main>
  );
}
