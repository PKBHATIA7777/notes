# Notepad — Free Online Notepad

> A fast, privacy-focused online notepad modeled on [hypernotepad.com](https://hypernotepad.com) with rich formatting, real-time cross-device sync, images, tables, task lists, optional Google sign-in, and zero dark patterns — all free.

---

## Architecture Overview

| Layer | Technology | Role |
|---|---|---|
| Frontend + API | Next.js 15.5 (App Router, TypeScript, Tailwind CSS) | UI + authenticated/rate-limited serverless API routes (Vercel `bom1`) |
| Rich Editor & Sync | Tiptap 3.35 + Yjs 13.6 + IndexedDB | Local-first CRDT editing, instant reload persistence, offline merge |
| Database, Storage, Auth & Realtime | Supabase (`ap-south-1` Mumbai) | Encrypted PostgreSQL notes/versions, private `note-images` bucket, Broadcast channels, optional Google OAuth |
| Rate Limiting & Burst Shield | Upstash Redis | Sliding-window per-IP & per-note rate limits + automated burst counters |
| Bot Protection | Cloudflare Turnstile (Invisible) | Lazy-loaded only on abnormal create/upload bursts; invisible to normal users |
| Scheduled Maintenance | Vercel Cron (`vercel.json`) | Daily expired anonymous note cleanup + Supabase keep-alive |

### Data Flow
1. **Local-first typing:** Opening `/` renders the editor immediately via `EditorSkeleton` + dynamic client chunk (`ssr: false`). Every keystroke updates a local Yjs `Y.Doc` and debounces to IndexedDB (`src/lib/local-db.ts`).
2. **Cloud persistence:** On first keystroke, the client generates a 256-bit `ownerKey` in the browser and calls `POST /api/<prefix>/notes`. The server encrypts the Yjs state with **AES-256-GCM** (`CONTENT_ENCRYPTION_KEY`) and stores only the **SHA-256 hash** of `ownerKey`.
3. **Sharing & live collaboration:** Sharing generates a 192-bit token stored as an **HMAC-SHA256** digest (`SHARE_TOKEN_HMAC_SECRET`). Visitors connect to `/s/<token>`, send the token only in `x-share-token` headers (never in API URLs), fetch a short-lived Realtime ticket, and sync CRDT updates + collaborator carets over an unguessable epoch-rotated HMAC Broadcast channel.

---

## Security Model

- **Zero public database access:** All 5 Supabase tables (`notes`, `note_versions`, `note_images`, `user_notes`, `reports`) and the private `note-images` storage bucket have Row Level Security (RLS) enabled with **zero client policies**. Only Next.js API routes using `SUPABASE_SERVICE_ROLE_KEY` touch the DB or storage.
- **No secret keys in DB or API URLs:** `ownerKey` (256-bit) is stored hashed (`SHA-256`); `shareToken` (192-bit) is stored keyed (`HMAC-SHA256`); credentials travel in `x-owner-key`, `x-share-token`, and `Authorization: Bearer <jwt>` headers (never in REST URLs). Device transfer uses URL fragments (`/o#<ownerKey>`), which are never sent to servers, and scrubs `window.history` immediately.
- **Anti-enumeration (`404` uniformity):** Missing note IDs, wrong owner keys, revoked share tokens, wrong API prefixes, and unknown sub-routes (`[...rest]`) all return the identical `404 { error: 'Not found.' }`.
- **Encryption at rest:** Note and snapshot payloads are encrypted server-side with **AES-256-GCM** + key-version tag (`CONTENT_KEY_VERSION`).
- **XSS & dangerous link prevention:** Tiptap Link validation and Toolbar URL entry use `sanitizeSafeUrl()` (`src/lib/sanitize.ts`) to strip control whitespace and block `javascript:`, `data:`, `vbscript:`, and `file:` schemes. React/Tiptap rendering avoids unsafe raw HTML injection, and `sanitizePlainText()` strips angle brackets and control bytes.
- **Image upload hardening:** Magic-byte validation (`src/lib/image-security.ts`) permits only JPEG, PNG, WebP, and GIF (blocking SVG XSS scripts and renamed executables), caps uploads at **4 MB** (`LIMITS.MAX_IMAGE_BYTES`, safely below Vercel's 4.5 MB serverless request body limit; `20 MB` per anonymous note / `200 MB` per signed-in account), strips EXIF/GPS/XMP/comment metadata in pure JS, and serves images via private 5-minute signed URLs.
- **Transport & browser headers (`src/middleware.ts` & `next.config.js`):** Per-request **nonce-based** strict `Content-Security-Policy` (`script-src 'self' 'nonce-<n>' 'strict-dynamic' https://challenges.cloudflare.com` with no `'unsafe-inline'` or `'unsafe-eval'` in production; `style-src 'self' 'unsafe-inline'` retained for Tiptap/ProseMirror, Tailwind, collaborator carets, and Turnstile inline styles; `object-src 'none'`, `frame-ancestors 'none'`, `base-uri 'self'`, `form-action 'self'`, allowlisted Supabase + Cloudflare Turnstile origins), HSTS (`max-age=63072000; includeSubDomains; preload`), `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, `Permissions-Policy`, `X-Robots-Tag: noindex`, `poweredByHeader: false`, and production `console.log` stripping.
- **API prefix defense-in-depth:** `src/lib/prefix.ts` fails closed in production if `API_PREFIX` is missing or still set to the public example value (`xn7q`). Reminder: the prefix is only a minor extra layer — the owner-key, share-token, and session access checks inside every route are the real protection.
- **Automated abuse & cron protection:** Upstash sliding-window rate limits run on every API route (`src/lib/ratelimit.ts`). Abnormal per-IP bursts on note creation (`>4/min`) or image upload (`>6/min`) trigger invisible Cloudflare Turnstile (`403 { requireTurnstile: true }`). Cron jobs require constant-time `CRON_SECRET` Bearer auth (`src/lib/cron.ts`).

---

## Running Locally & Running Tests

### Prerequisites
- Node.js `>= 20` and npm `>= 10`
- A free [Supabase](https://supabase.com) project and free [Upstash Redis](https://upstash.com) database

### Setup & Dev Commands

```bash
# 1. Install dependencies
npm install

# 2. Configure environment variables
cp .env.example .env.local
# Fill in all required values in .env.local (never commit .env.local)

# 3. Start local development server
npm run dev
```

Open [http://localhost:3000](http://localhost:3000).

### Verification & Test Commands

```bash
npm test            # Run all 6 Jest suites (access control, sharing, realtime, images, accounts/cron, and tests/security/attack.test.ts)
npm run typecheck   # Strict TypeScript verification
npm run lint        # ESLint (Next.js + React Hooks rules)
npm run build       # Production Next.js build
npm run format      # Prettier + Tailwind class sorting
```

The automated security suite (`tests/security/attack.test.ts`) exercises security headers, ID guessing, route/prefix enumeration, share-token revocation after unshare, forged/expired/epoch-revoked Realtime tickets, SVG/EXE/oversize uploads, `javascript:`/`data:` link & XSS sanitization, SQLi-style strings, rate-limit hammering (`429`), Turnstile burst triggering (`403` -> verified pass), and unauthorized cron invocations (`401`).

---

## Environment Variables Reference

| Variable | Required | Purpose |
|---|---|---|
| `NEXT_PUBLIC_SUPABASE_URL` | Yes | Supabase project URL (`https://<ref>.supabase.co`) |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Yes | Supabase public `anon` key (used for Realtime Broadcast & OAuth client) |
| `SUPABASE_SERVICE_ROLE_KEY` | Yes (Server) | Supabase `service_role` secret key for API routes (never expose to client) |
| `CONTENT_ENCRYPTION_KEY` | Yes (Server) | 64-char hex (32-byte) AES-256-GCM encryption key (`openssl rand -hex 32`) |
| `CONTENT_KEY_VERSION` | Yes (Server) | Integer key version for seamless rotation (starts at `1`) |
| `UPSTASH_REDIS_REST_URL` | Yes (Server) | Upstash Redis REST endpoint for rate limiting & burst detection |
| `UPSTASH_REDIS_REST_TOKEN` | Yes (Server) | Upstash Redis REST token |
| `API_PREFIX` | Yes (Server) | Non-obvious API path prefix segment (prod throws if missing or `xn7q`; dev default `xn7q`). Minor extra layer only — real security comes from route access checks. |
| `NEXT_PUBLIC_API_PREFIX` | Yes | Must match `API_PREFIX` for client API calls |
| `SHARE_TOKEN_HMAC_SECRET` | Yes (Server) | 64-char hex HMAC secret for share tokens (`openssl rand -hex 32`) |
| `REALTIME_TICKET_SECRET` | Optional | Dedicated HMAC secret for Realtime tickets (derives subkey from `CONTENT_ENCRYPTION_KEY` if omitted) |
| `NEXT_PUBLIC_SITE_URL` | Yes | Public origin (`http://localhost:3000` locally, `https://your-domain` in prod) |
| `CRON_SECRET` | Yes (Server) | Bearer secret used by Vercel Cron for `/api/cron/*` (`openssl rand -hex 32`) |
| `NEXT_PUBLIC_TURNSTILE_SITE_KEY` | Prod recommended | Cloudflare Turnstile site key (invisible mode; skipped in dev if placeholder) |
| `TURNSTILE_SECRET_KEY` | Prod recommended | Cloudflare Turnstile secret key (server verification on burst traffic) |

---

## Step-by-Step Deployment Checklist

1. **Supabase (`ap-south-1` Mumbai)**
   - Create a project in **Mumbai (`ap-south-1`)**.
   - In **SQL Editor**, run the 3 migrations in order:
     1. [`supabase/migrations/0001_initial_schema.sql`](supabase/migrations/0001_initial_schema.sql)
     2. [`supabase/migrations/0002_realtime_epoch.sql`](supabase/migrations/0002_realtime_epoch.sql)
     3. [`supabase/migrations/0003_storage_bucket.sql`](supabase/migrations/0003_storage_bucket.sql)
   - Copy `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, and `SUPABASE_SERVICE_ROLE_KEY` from **Project Settings -> API**.
2. **Upstash Redis**
   - Create a free Redis database in the region closest to Mumbai (`ap-south-1`).
   - Copy `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN`.
3. **Cryptographic Secrets**
   - Generate distinct random hex secrets with `openssl rand -hex 32` for:
     - `CONTENT_ENCRYPTION_KEY`
     - `SHARE_TOKEN_HMAC_SECRET`
     - `CRON_SECRET`
     - *(Optional)* `REALTIME_TICKET_SECRET`
4. **Cloudflare Turnstile**
   - In Cloudflare Dashboard -> **Turnstile**, add your production domain (plus `localhost` for testing) and select **Invisible** widget mode.
   - Copy **Site Key** -> `NEXT_PUBLIC_TURNSTILE_SITE_KEY` and **Secret Key** -> `TURNSTILE_SECRET_KEY`.
5. **Google OAuth (Optional Cross-Device Sign-In)**
   - In [Google Cloud Console](https://console.cloud.google.com/apis/credentials), create an **OAuth 2.0 Client ID** (Web application) with Authorized redirect URI:
     `https://<your-supabase-project-ref>.supabase.co/auth/v1/callback`
   - In **Supabase Dashboard -> Authentication -> Providers -> Google**, enable Google and paste Client ID + Client Secret.
   - In **Supabase Dashboard -> Authentication -> URL Configuration**:
     - Set **Site URL** to `https://<your-vercel-domain>`
     - Add **Redirect URLs**: `https://<your-vercel-domain>/auth/callback` (and `http://localhost:3000/auth/callback` for local dev).
6. **Vercel (`bom1` Mumbai)**
   - Import the repository in Vercel and set **Function Region** to **Mumbai (`bom1`)** in Project Settings -> Functions.
   - Add all Environment Variables above (setting `NEXT_PUBLIC_SITE_URL=https://<your-vercel-domain>`).
   - Deploy. Verify `vercel.json` cron jobs (`/api/cron/housekeeping` at `0 3 * * *` UTC and `/api/cron/keepalive` at `0 15 * * *` UTC) appear under Project Settings -> Cron Jobs.
   - Smoke-test in production: create a note, refresh, share via link/QR, open on another device, upload an image, test Google Sign-In, and verify response headers (`curl -I https://<your-domain>`).

---

## Free-Tier Limits to Monitor

| Service | Free-Tier Limits |
|---|---|
| **Supabase** | 500 MB database, 1 GB file storage, 2 GB bandwidth / month, 200 concurrent Realtime connections, 2M Realtime messages / month (daily keep-alive cron prevents 7-day auto-pause) |
| **Vercel** | 100 GB bandwidth / month, 100K serverless invocations / month, 2 daily Cron executions |
| **Upstash Redis** | 10,000 commands / day |
| **Cloudflare Turnstile** | Unlimited verifications on Free plan |

---

## Known Limitations

- **Anonymous local keys:** If an anonymous user clears browser site data (`IndexedDB`) before signing in with Google or copying their `/o#<ownerKey>` transfer link, server-side recovery is impossible by design (`ownerKey` is hashed on the server).
- **Anonymous inactivity expiry:** Unsigned-in notes expire after `180` days of inactivity (`LIMITS.ANONYMOUS_NOTE_EXPIRY_DAYS`) and are permanently purged by the daily housekeeping cron. Signed-in notes do not expire.
- **Realtime ticket enforcement:** Although `/realtime/ticket` issues short-lived, note-scoped HMAC tickets, **Supabase does not currently enforce those tickets** on the WebSocket connection because this project uses public Broadcast channels and a `sb_publishable_` key setup without a server-side Supabase JWT signing secret or `realtime.messages` RLS policy configured. Channels rely on unguessable epoch-rotated 256-bit HMAC channel names (`realtime_epoch` rotates on unshare/delete). To prevent spoofed disconnects, clients treat incoming `'revoked'` broadcasts only as a hint: they re-request a ticket from `/realtime/ticket` and leave the note only if the server returns `404`. All durable writes remain strictly authenticated through Next.js API routes. (Enabling full private-channel authorization later requires configuring a project JWT signing key server-side, adding an RLS policy on `realtime.messages` scoped to `realtime.topic()`, switching the client to `private: true` with a dedicated Realtime client, and disabling public Realtime access in the Supabase Dashboard.)
- **Text-only image safety:** Image uploads rely on pure-JS binary magic-byte inspection and segment stripping (JPG/PNG/WebP/GIF) rather than full pixel re-encoding so Vercel serverless cold starts stay fast without native `sharp`/WASM binaries.
- **Dependency audit (`npm audit --omit=dev`):** All dependencies are pinned to exact versions in `package.json`. As of `2026-12-20`, `npm audit --omit=dev` reports `4 vulnerabilities (3 moderate, 1 high)`: `postcss <=8.5.22` (high) nested inside `next@15.5.29` (fix requires breaking upgrade to `next@16.5.3`) and `postcss-selector-parser <6.1.5` (moderate) inside `@tailwindcss/typography@0.5.20` (fix requires downgrade to `0.5.4`); both are build-time CSS processors rather than runtime untrusted CSS parsers.

---

## Steps Completed

- [x] **Step 1** — Foundation and rich editor
- [x] **Step 2** — Backend, cloud autosave, anonymous notes and sidebar
- [x] **Step 3** — Sharing, QR codes, open on another device
- [x] **Step 4** — Live sync across devices
- [x] **Step 5** — Images in notes
- [x] **Step 6** — Google sign-in, cross-device sidebar, expiry
- [x] **Step 7** — Security hardening, attack testing and launch
