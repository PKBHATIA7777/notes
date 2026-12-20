// ============================================================
// src/middleware.ts
// Generates a per-request cryptographic nonce and attaches a
// strict Content-Security-Policy header (no 'unsafe-inline' and
// no 'unsafe-eval' in production script-src).
// ============================================================

import { NextRequest, NextResponse } from 'next/server';

/**
 * Build the strict Content-Security-Policy header value for a given nonce.
 * Exported so automated security tests can assert production directives directly.
 */
export function buildCspHeader(nonce: string, isProd: boolean): string {
  const scriptSrc = isProd
    ? `script-src 'self' 'nonce-${nonce}' 'strict-dynamic' https://challenges.cloudflare.com`
    : `script-src 'self' 'nonce-${nonce}' 'strict-dynamic' 'unsafe-eval' https://challenges.cloudflare.com`;

  const directives = [
    "default-src 'self'",
    scriptSrc,
    // style-src keeps 'unsafe-inline' because Tiptap/ProseMirror, Tailwind utility
    // animations, collaborator caret colors, and Turnstile apply inline styles.
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' blob: data: https://*.supabase.co",
    "font-src 'self' data:",
    "connect-src 'self' https://*.supabase.co wss://*.supabase.co https://challenges.cloudflare.com",
    "frame-src https://challenges.cloudflare.com",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ];

  return directives.join('; ');
}

export function middleware(request: NextRequest) {
  const nonce = Buffer.from(crypto.randomUUID()).toString('base64');
  const isProd = process.env.NODE_ENV === 'production';
  const cspHeaderValue = buildCspHeader(nonce, isProd);

  // Forward the nonce and CSP on request headers so Next.js automatically
  // attaches the nonce to its inline bootstrap and hydration scripts.
  const requestHeaders = new Headers(request.headers);
  requestHeaders.set('x-nonce', nonce);
  requestHeaders.set('Content-Security-Policy', cspHeaderValue);

  const response = NextResponse.next({
    request: {
      headers: requestHeaders,
    },
  });

  response.headers.set('Content-Security-Policy', cspHeaderValue);

  return response;
}

export const config = {
  matcher: [
    // Skip API routes, Next.js static/image assets, favicon, and static files.
    {
      source:
        '/((?!api|_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico|css|js|map|woff|woff2|txt|xml)$).*)',
      missing: [
        { type: 'header', key: 'next-router-prefetch' },
        { type: 'header', key: 'purpose', value: 'prefetch' },
      ],
    },
  ],
};
