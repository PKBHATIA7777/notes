# Notepad — Free Online Notepad

> A fast, privacy-focused online notepad modeled on [hypernotepad.com](https://hypernotepad.com) with rich formatting, real-time cross-device sync, images, tables, task lists, optional Google sign-in, and zero dark patterns — all free.

---

## Architecture Overview

| Layer | Technology | Role |
|---|---|---|
| Frontend + API | Next.js 15.5.29 (App Router, TypeScript, Tailwind CSS) | UI + authenticated/rate-limited serverless API routes (Vercel `bom1` in `vercel.json`) |
| Rich Editor & Sync | Tiptap 3.35.1 + Yjs 13.6.33 + IndexedDB | Local-first CRDT editing, instant reload persistence, merge-on-save & offline catch-up |
| Database, Storage, Auth & Realtime | Supabase (`ap-south-1` Mumbai) | Encrypted PostgreSQL notes/versions, private `note-images` bucket, Broadcast channels, optional Google OAuth |
| Rate Limiting & Burst Shield | Upstash Redis | Sliding-window per-IP & per-note rate limits + automated burst counters |
| Bot Protection | Cloudflare Turnstile (Invisible) | Lazy-loaded only on abnormal create/upload bursts; invisible to normal users |
| Scheduled Maintenance | Vercel Cron (`vercel.json`) | Daily expired anonymous note cleanup + Supabase keep-alive |

### Data Flow
1. **Local-first typing:** Opening `/` renders the editor immediately via `EditorSkeleton` + dynamic client chunk (`ssr: false`). Every keystroke updates a local Yjs `Y.Doc` and debounces to IndexedDB (`src/lib/local-db.ts`).
2. **Cloud persistence & merge-on-save:** On first keystroke, the client generates a 256-bit `ownerKey` in the browser and calls `POST /api/<prefix>/notes`. The server encrypts the Yjs state with **AES-256-GCM** (`CONTENT_ENCRYPTION_KEY`) and stores only the **SHA-256 hash** of `ownerKey`. On every save (`PATCH /notes/[id]` and `PATCH /shared`), the server decrypts the stored state, merges it with the incoming update inside a single `Y.Doc` (`mergeYjsStates`), re-checks `LIMITS.MAX_NOTE_BYTES`, re-encrypts, and returns the merged state so clients converge without losing divergent offline edits.
3. **Version restore:** Restoring a snapshot (`POST /notes/[id]/versions`) builds a Yjs-native tombstoned replacement (`buildRestoredYjsState`) relative to the current note state, so deleted post-snapshot content never resurrects under merge-on-save or on live peers. Both owner and shared live clients reload the authoritative state on `'restored'`.
4. **Sharing & live collaboration:** Sharing (`POST /notes/[id]/share`) is idempotent: it generates a 192-bit token stored both as an **HMAC-SHA256** digest (`share_token_hmac`, used for lookups) and as an **AES-256-GCM** encrypted backup (`share_token_enc`, returned **only** to authenticated owners so they can view the share link and QR code on any device). Visitors connect to `/s/<token>`, send the token only in `x-share-token` headers (never in API URLs), and sync CRDT updates + collaborator carets over an unguessable epoch-rotated HMAC Broadcast channel. Unsharing clears both `share_token_hmac` and `share_token_enc` and bumps `realtime_epoch`.

---

## Security Model

- **Zero public database access:** All 5 Supabase tables (`notes`, `note_versions`, `note_images`, `user_notes`, `reports`) and the private `note-images` storage bucket have Row Level Security (RLS) enabled with **zero client policies**. Only Next.js API routes using `SUPABASE_SERVICE_ROLE_KEY` touch the DB or storage.
- **No secret keys in DB plaintext or API URLs:** `ownerKey` (256-bit) is stored hashed (`SHA-256`); `shareToken` (192-bit) is stored keyed (`HMAC-SHA256`) for lookup plus AES-256-GCM encrypted (`share_token_enc`) for owner-only cross-device retrieval; credentials travel in `x-owner-key`, `x-share-token`, and `Authorization: Bearer <jwt>` headers (never in REST URLs). Device transfer uses URL fragments (`/o#<ownerKey>`), which are never sent to servers, and scrubs `window.history` immediately.
- **Anti-enumeration (`404` uniformity):** Missing note IDs, wrong owner keys, revoked share tokens, wrong API prefixes, and unknown sub-routes (`[...rest]`) all return the identical `404 { error: 'Not found.' }`.
- **Encryption at rest:** Note payloads, version snapshots, and `share_token_enc` are encrypted server-side with **AES-256-GCM** + `key_version` tag (`CONTENT_KEY_VERSION`). Key version rotations re-encrypt `share_token_enc` alongside `content_enc`.
- **XSS & dangerous link prevention:** `StarterKit` disables built-in `link` and `underline` so the single configured `Link` extension enforces `sanitizeSafeUrl()` (`src/lib/sanitize.ts`), blocking `javascript:`, `data:`, `vbscript:`, and `file:` schemes. `tests/editor-xss.test.ts` verifies pasted `<script>`, `onerror`, `<svg>`, dangerous links, image captions, and sidebar note titles in a real jsdom DOM.
- **Image upload hardening:** Magic-byte validation (`src/lib/image-security.ts`) permits only JPEG, PNG, WebP, and GIF (blocking SVG XSS scripts and renamed executables), caps uploads at **4 MB** (`LIMITS.MAX_IMAGE_BYTES`, safely below Vercel's 4.5 MB serverless request body limit; `20 MB` per anonymous note / `200 MB` per signed-in account), strips EXIF/GPS/XMP/comment metadata in pure JS, and serves images via private 5-minute signed URLs.
- **Transport & browser headers (`src/middleware.ts` & `next.config.js`):** Per-request **nonce-based** strict `Content-Security-Policy`:
  - Production `script-src`: `'self' 'nonce-<n>' 'strict-dynamic' https://challenges.cloudflare.com` (no `'unsafe-inline'`, no `'unsafe-eval'`).
  - `style-src 'self' 'unsafe-inline'` is kept because Tiptap/ProseMirror, Tailwind utilities, collaborator caret colors, and Turnstile apply inline styles.
  - Other directives: `default-src 'self'`, `img-src 'self' blob: data: https://*.supabase.co`, `font-src 'self' data:`, `connect-src 'self' https://*.supabase.co wss://*.supabase.co https://challenges.cloudflare.com`, `frame-src https://challenges.cloudflare.com`, `object-src 'none'`, `base-uri 'self'`, `form-action 'self'`, `frame-ancestors 'none'`.
  - Non-CSP headers (`next.config.js`): HSTS (`max-age=63072000; includeSubDomains; preload`), `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, `Permissions-Policy: camera=(), microphone=(), geolocation=(), interest-cohort=()`, `X-Robots-Tag: noindex`, `poweredByHeader: false`, and production `console.log` stripping.
- **API prefix defense-in-depth:** `src/lib/prefix.ts` fails closed in production if `API_PREFIX` is missing or still set to the public example value (`xn7q`). The prefix is only a minor extra layer — the owner-key, share-token, and session access checks inside every route are the real protection.
- **Automated abuse & cron protection:** Upstash sliding-window rate limits run on every API route (`src/lib/ratelimit.ts`). Abnormal per-IP bursts on note creation (`>4/min`) or image upload (`>6/min`) trigger invisible Cloudflare Turnstile (`403 { requireTurnstile: true }`). Cron jobs require constant-time `CRON_SECRET` Bearer auth (`src/lib/cron.ts`). `last_activity_at` updates use Next.js 15's stable `after()` so serverless functions do not drop them.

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
npm test              # Run all 9 Jest unit + jsdom XSS suites (83 tests; skips real-DB integration tests unless RUN_INTEGRATION=1)
npm run typecheck     # Strict TypeScript verification
npm run lint          # ESLint (Next.js 15 FlatCompat + React Hooks rules)
npm run build         # Production Next.js build
npm run format        # Prettier + Tailwind class sorting

# Optional / on-demand (not run in CI):
npm run test:integration  # Runs tests/integration/* against a separate Supabase test project (.env.integration)
npm run test:e2e          # Runs Playwright two-context E2E suite (requires `npx playwright install chromium` + running app)
```

GitHub Actions CI (`.github/workflows/ci.yml`) runs `npm ci`, `typecheck`, `lint`, `npm test`, `npm audit --omit=dev` (report only), and `npm run build` on pushes and PRs.

---

## Environment Variables Reference

| Variable | Required | Purpose |
|---|---|---|
| `NEXT_PUBLIC_SUPABASE_URL` | Yes | Supabase project URL (`https://<ref>.supabase.co`) |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Yes | Supabase public/publishable key (used for Realtime Broadcast & OAuth client) |
| `SUPABASE_SERVICE_ROLE_KEY` | Yes (Server) | Supabase `service_role` secret key for API routes (never expose to client) |
| `CONTENT_ENCRYPTION_KEY` | Yes (Server) | 64-char hex (32-byte) AES-256-GCM encryption key (`openssl rand -hex 32`) |
| `CONTENT_KEY_VERSION` | Yes (Server) | Integer key version for seamless rotation (starts at `1`) |
| `UPSTASH_REDIS_REST_URL` | Yes (Server) | Upstash Redis REST endpoint for rate limiting & burst detection |
| `UPSTASH_REDIS_REST_TOKEN` | Yes (Server) | Upstash Redis REST token |
| `API_PREFIX` | Yes (Server) | Non-obvious API path prefix segment (production throws if missing or `xn7q`; dev default `xn7q`). Minor extra layer only — real security comes from route access checks. |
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
   - In **SQL Editor**, run all 4 migrations in order:
     1. [`supabase/migrations/0001_initial_schema.sql`](supabase/migrations/0001_initial_schema.sql)
     2. [`supabase/migrations/0002_realtime_epoch.sql`](supabase/migrations/0002_realtime_epoch.sql)
     3. [`supabase/migrations/0003_storage_bucket.sql`](supabase/migrations/0003_storage_bucket.sql) *(re-run if previously applied to lower bucket `file_size_limit` from 5 MB to 4 MB)*
     4. [`supabase/migrations/0004_share_token_enc.sql`](supabase/migrations/0004_share_token_enc.sql)
   - Copy `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, and `SUPABASE_SERVICE_ROLE_KEY` from **Project Settings -> API**.
2. **Upstash Redis**
   - Create a free Redis database in the region closest to Mumbai (`ap-south-1`).
   - Copy `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN`.
3. **Cryptographic Secrets & API Prefix**
   - Generate distinct random hex secrets with `openssl rand -hex 32` for `CONTENT_ENCRYPTION_KEY`, `SHARE_TOKEN_HMAC_SECRET`, `CRON_SECRET`, and *(optional)* `REALTIME_TICKET_SECRET`.
   - Generate a custom random `API_PREFIX` (e.g., `openssl rand -hex 4`, must **not** be `xn7q`) and set the exact same value in `NEXT_PUBLIC_API_PREFIX`.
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
   - Import the repository in Vercel (`vercel.json` already pins `"regions": ["bom1"]`).
   - Add all Environment Variables above (setting `NEXT_PUBLIC_SITE_URL=https://<your-vercel-domain>`).
   - Deploy. Verify in **Project Settings -> Cron Jobs** that `/api/cron/housekeeping` (`0 3 * * *` UTC) and `/api/cron/keepalive` (`0 15 * * *` UTC) appear and that `CRON_SECRET` is configured.
   - After 7+ days, confirm in **Supabase Dashboard** that the daily keep-alive cron kept the project active (not paused).

---

## Manual Two-Device Launch Test Script

Run this once on your deployed production URL using a real **laptop** and **phone**:

1. **Create & persist (laptop):** Open `https://<your-domain>`, type a note, wait for `Saved ✓`, refresh the page, and confirm the text and sidebar entry persist.
2. **Share & live edit (laptop + phone):** Click **Share → Share note**, copy or scan the QR code on the phone, and type on both devices. Confirm changes appear both ways in ~1–2 seconds.
3. **Paste an image (laptop → phone):** Paste or pick a screenshot/PNG on the laptop and confirm it appears on the phone (also try a >4 MB GIF and confirm a friendly `"Image is too large"` error shows before upload).
4. **Unshare (laptop → phone):** Click **Shared → Unshare → Confirm unshare** on the laptop. Confirm the phone is disconnected and refreshing the old `/s/<token>` URL shows the generic `404`.
5. **Owner transfer via QR (laptop → phone):** Click **Other device** on the laptop, scan the QR (`/o#<ownerKey>`) on the phone, confirm the note opens with **Share**, **History**, and **Other device** controls, and confirm opening **Share** on a shared note shows the **same** link and QR code.
6. **Google Sign-In sync (laptop + phone):** Open Settings → Sign in with Google on both devices. Confirm both devices show the same synced sidebar notes.
7. **Security headers check (terminal):**
   ```bash
   curl -I https://<your-domain>/
   ```
   Confirm `content-security-policy` contains `'nonce-...'` and `'strict-dynamic'` (with no `'unsafe-inline'` or `'unsafe-eval'` in `script-src`), plus `strict-transport-security`, `x-content-type-options: nosniff`, `x-frame-options: DENY`, `referrer-policy: no-referrer`, `permissions-policy`, and `x-robots-tag: noindex`.
8. **Run Lighthouse mobile (optional):**
   ```bash
   npx lighthouse https://<your-domain>/ --preset=desktop --view # or mobile (default):
   npx lighthouse https://<your-domain>/ --only-categories=performance,accessibility,best-practices,seo
   ```

### Lighthouse Mobile Scores (deployed site)

| Performance | Accessibility | Best Practices | SEO | Checked On |
|---|---|---|---|---|
| *Pending post-deploy check* | *Pending* | *Pending* | *Pending* | *Not yet deployed* |

---

## Free-Tier Limits to Monitor

*Re-checked against official pricing/documentation pages on **2026-12-22**.*

| Service | Current Free-Tier Limits | Notes |
|---|---|---|
| **Supabase (Free)** | **500 MB** database, **1 GB** file storage (50 MB max/file), **5 GB** standard egress + **5 GB** cached egress / month, **50,000** MAUs, **200** peak concurrent Realtime connections, **2M** Realtime messages / month | Up to 2 active projects; auto-pauses after 7 days of inactivity (daily keep-alive cron prevents pausing) |
| **Vercel (Hobby)** | **100 GB** Fast Data Transfer / month, **10 GB** Fast Origin Transfer / month, **1,000,000** CDN requests / month, **1,000,000** function invocations / month, **4** CPU-hours, **360** GB-hours, **300 s** max duration | Up to 100 cron jobs (once/day max on legacy `crons`); personal/non-commercial use; **4.5 MB** hard serverless request body limit |
| **Upstash Redis (Free)** | **500,000** commands / month, **250 MB** storage, **10 GB** bandwidth / month, **1** database | Max 10,000 commands/sec (replaces the older 10K/day cap) |
| **Cloudflare Turnstile (Free)** | **Unlimited** challenge solves, **20** widgets / account, **10** hostnames / widget, **7-day** analytics retention | Cloudflare branding cannot be removed on Free tier |

---

## Known Limitations

- **Anonymous local keys:** If an anonymous user clears browser site data (`IndexedDB`) before signing in with Google or copying their `/o#<ownerKey>` transfer link, server-side recovery is impossible by design (`ownerKey` is hashed on the server).
- **Anonymous inactivity expiry:** Unsigned-in notes expire after `180` days of inactivity (`LIMITS.ANON_NOTE_EXPIRY_DAYS`) and are permanently purged by the daily housekeeping cron. Signed-in notes do not expire.
- **Realtime ticket enforcement:** Although `/realtime/ticket` issues short-lived, note-scoped HMAC tickets, **Supabase does not currently enforce those tickets** on the WebSocket connection because this project uses public Broadcast channels and an `sb_publishable_` key setup without a server-side Supabase JWT signing secret or `realtime.messages` RLS policy configured. Channels rely on unguessable epoch-rotated 256-bit HMAC channel names (`realtime_epoch` rotates on unshare/delete). To prevent spoofed disconnects, clients treat incoming `'revoked'` broadcasts only as a hint: they re-request a ticket from `/realtime/ticket` and leave the note only if the server returns `404`. All durable writes remain strictly authenticated through Next.js API routes. (Enabling full private-channel authorization later requires configuring a project JWT signing key server-side, adding an RLS policy on `realtime.messages` scoped to `realtime.topic()`, switching the client to `private: true` with a dedicated Realtime client, and disabling public Realtime access in the Supabase Dashboard.)
- **Legacy pre-`0004` share links:** Notes shared before migration `0004_share_token_enc.sql` have no encrypted backup token, so owners on a second device see a prompt to unshare and share again once.
- **Text-only image safety:** Image uploads rely on pure-JS binary magic-byte inspection and segment stripping (JPG/PNG/WebP/GIF) rather than full pixel re-encoding so Vercel serverless cold starts stay fast without native `sharp`/WASM binaries.
- **Dependency audit (`npm audit --omit=dev`):** All dependencies are pinned to exact versions in `package.json`. As of `2026-12-20`, `npm audit --omit=dev` reports `4 vulnerabilities (3 moderate, 1 high)`: `postcss <=8.5.22` (high) nested inside `next@15.5.29` (fix requires breaking upgrade to `next@16.5.3`) and `postcss-selector-parser <6.1.5` (moderate) inside `@tailwindcss/typography@0.5.20` (fix requires downgrade to `0.5.4`); both are build-time CSS processors rather than runtime untrusted CSS parsers.
- **Deferred live verification:** The opt-in real-Supabase integration suite (`tests/integration/*`) and Playwright E2E suite (`tests/e2e/*`) are scaffolded but intentionally deferred by the maintainer (see [`docs/AUDIT.md`](docs/AUDIT.md)).

---

## Status Overview

See [`docs/AUDIT.md`](docs/AUDIT.md) for the full item-by-item audit of `FIX_Plan.md` and `PLAN.md` "Done when" checks.

- [x] **Step 1** — Foundation and rich editor (code & unit tests)
- [x] **Step 2** — Backend, cloud autosave, anonymous notes and sidebar (code & unit tests)
- [x] **Step 3** — Sharing, QR codes, open on another device (code & unit tests)
- [x] **Step 4** — Live sync across devices (code & unit tests; Realtime ticket enforcement caveat documented above)
- [x] **Step 5** — Images in notes (code & unit tests; 4 MB limit aligned below Vercel's 4.5 MB cap)
- [x] **Step 6** — Google sign-in, cross-device sidebar, expiry (code & unit tests)
- [ ] **Step 7** — Security hardening, attack testing and launch *(code hardening, nonce CSP, jsdom XSS tests, and CI complete; live deployment, two-device test script, Lighthouse mobile check, and Vercel/Supabase dashboard checks pending)*
