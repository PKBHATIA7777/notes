const path = require('path');

const isProd = process.env.NODE_ENV === 'production';

// Non-CSP security headers stay here. Per-request nonce-based CSP is issued
// by src/middleware.ts (no 'unsafe-inline' or 'unsafe-eval' in production script-src).

/** @type {import('next').NextConfig} */
const nextConfig = {
  // Fix workspace root detection when parent dirs have lockfiles
  outputFileTracingRoot: path.join(__dirname),

  // Hide X-Powered-By header
  poweredByHeader: false,

  async headers() {
    return [
      {
        source: '/(.*)',
        headers: [
          { key: 'Strict-Transport-Security', value: 'max-age=63072000; includeSubDomains; preload' },
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'X-Frame-Options', value: 'DENY' },
          { key: 'Referrer-Policy', value: 'no-referrer' },
          { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=(), interest-cohort=()' },
          { key: 'X-Robots-Tag', value: 'noindex' },
        ],
      },
    ];
  },

  // Strip console.* in production builds (keep warn/error for server diagnostics)
  compiler: {
    removeConsole: isProd ? { exclude: ['warn', 'error'] } : false,
  },
};

module.exports = nextConfig;
