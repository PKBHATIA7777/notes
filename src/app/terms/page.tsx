import Link from 'next/link';
import type { Metadata } from 'next';

export const metadata: Metadata = {
  title: 'Terms of Service — Notepad',
  robots: { index: false, follow: false },
};

export default function TermsPage() {
  return (
    <main className="min-h-screen bg-white px-4 py-12 text-gray-800 dark:bg-gray-950 dark:text-gray-200">
      <div className="mx-auto max-w-2xl space-y-6">
        <div className="flex items-center justify-between">
          <h1 className="text-2xl font-bold">Terms of Service</h1>
          <Link href="/" className="text-sm text-blue-600 hover:underline dark:text-blue-400">
            ← Back to Notepad
          </Link>
        </div>

        <p className="text-sm text-gray-600 dark:text-gray-400">
          Short, plain-language terms for using this free notepad.
        </p>

        <section className="space-y-2 text-sm leading-relaxed">
          <h2 className="text-base font-semibold">1. Acceptable use</h2>
          <p>
            Use this notepad for personal notes and collaboration. Do not upload illegal content,
            malware, spam, or attempt to disrupt or bypass the service&apos;s security and rate
            limits. Shared notes include a Report abuse option and abusive notes may be removed.
          </p>
        </section>

        <section className="space-y-2 text-sm leading-relaxed">
          <h2 className="text-base font-semibold">2. Free service &amp; backups</h2>
          <p>
            This service runs on free infrastructure and is provided &ldquo;as is&rdquo; without
            warranties or uptime guarantees. Anonymous notes inactive for 180 days are automatically
            deleted. Please keep separate copies of critical information.
          </p>
        </section>

        <section className="space-y-2 text-sm leading-relaxed">
          <h2 className="text-base font-semibold">3. Your content</h2>
          <p>
            You retain full ownership of everything you write or upload. When you delete a note or
            delete your account, its stored contents and images are permanently removed.
          </p>
        </section>
      </div>
    </main>
  );
}
