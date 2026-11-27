const path = require('path');

/** @type {import('next').NextConfig} */
const nextConfig = {
  // Fix workspace root detection when parent dirs have lockfiles
  outputFileTracingRoot: path.join(__dirname),

  // Security headers scaffold — Step 7 will add full CSP
  async headers() {
    return [
      {
        source: '/(.*)',
        headers: [
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'X-Frame-Options', value: 'DENY' },
          { key: 'Referrer-Policy', value: 'no-referrer' },
          { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' },
          { key: 'X-Robots-Tag', value: 'noindex' },
        ],
      },
    ];
  },

  // Strip console.* in production builds
  compiler: {
    removeConsole: process.env.NODE_ENV === 'production',
  },
};

module.exports = nextConfig;
