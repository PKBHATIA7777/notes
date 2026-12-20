// ============================================================
// src/app/layout.tsx — Root layout
// ============================================================

import type { Metadata } from 'next';
import { Inter } from 'next/font/google';
import { headers } from 'next/headers';
import './globals.css';
import { ThemeScript } from '@/components/ThemeScript';
import { AuthProvider } from '@/components/AuthContext';

const inter = Inter({ subsets: ['latin'], variable: '--font-inter' });

export const metadata: Metadata = {
  title: 'Notepad — free online notes',
  description: 'A fast, free online notepad. Start typing instantly — no sign-in needed.',
  robots: { index: false, follow: false },
};

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const headersList = await headers();
  const nonce = headersList.get('x-nonce') ?? undefined;

  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        {/* Inject theme before paint to prevent flash */}
        <ThemeScript nonce={nonce} />
      </head>
      <body className={`${inter.variable} font-sans antialiased`}>
        <AuthProvider>{children}</AuthProvider>
      </body>
    </html>
  );
}
