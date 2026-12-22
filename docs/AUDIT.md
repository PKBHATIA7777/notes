# Final Audit Report

**Date:** 2026-12-22
**Scope:** Every item from [`FIX_Plan.md`](../FIX_Plan.md) and the full "Done when" criteria for Steps 1–7 in [`PLAN.md`](../PLAN.md).

---

## 1. FIX_Plan.md Item Status

### Fix Step 1 — Security conformance (`PLAN.md §3`)

| Item | Status | Notes / Evidence |
|---|---|---|
| **1.1** Nonce-based CSP (`no 'unsafe-inline'` in `script-src`) | **partly** | Implemented in `src/middleware.ts`, `src/app/layout.tsx`, `src/components/ThemeScript.tsx`; removed hardcoded CSP from `next.config.js`; `attack.test.ts` asserts no `'unsafe-inline'` / `'unsafe-eval'` in prod `script-src`. Verified on local `next start` via `curl` (unique nonce per request, 24/24 `<script>` tags carrying matching nonce). Live browser console check (hydration/Turnstile/visual theme toggle) not yet run because Chrome remote debugging was unavailable. |
| **1.2** Fix duplicate `Link` and `Underline` extensions | **done** | Configured `StarterKit` with `link: false, underline: false` in `src/components/editor/extensions.ts`. Covered by `tests/step1-fixes.test.ts` (zero duplicate extension names + `javascript:` / `data:` rejected) and `tests/editor-xss.test.ts` (jsdom real `Editor`). |
| **1.3** Make Realtime access control real (or honest & safer) | **done** | Researched Supabase Realtime private Broadcast channels (`realtime.messages` RLS + custom JWT) — supported on free tier, but `.env.local` uses an `sb_publishable_` key without a server-side JWT signing secret/private key. Implemented the safer fallback: `revoked` broadcast is treated only as a hint and re-verified against `POST /realtime/ticket` (disconnects only on `404`), `realtime_epoch` rotation retained, tested in `tests/step1-fixes.test.ts`, and documented honestly in `README.md` Known Limitations. |
| **1.4** Remove public default `API_PREFIX` & set Vercel region | **done** | `src/lib/prefix.ts` fails closed in production if `API_PREFIX` is missing or equals `'xn7q'` (verified via unit test and `500` response on local `next start`). `vercel.json` sets `"regions": ["bom1"]`. Defense-in-depth reminder added to `README.md` and `.env.example`. *(Maintainer action: replace `xn7q` in `.env.local` and Vercel before deploying.)* |
| **1.5** Pin dependencies & align `eslint-config-next` | **done** | All dependencies/devDependencies pinned to exact versions in `package.json`. `eslint-config-next` aligned from `^16.4.6` to `15.5.29` (matching `next@15.5.29`) with `FlatCompat` in `eslint.config.mjs`. `npm audit --omit=dev` recorded in `README.md` (4 upstream findings requiring breaking changes: `postcss` inside `next@15.5.29`, `postcss-selector-parser` inside `@tailwindcss/typography@0.5.20`). |
| **1.6** Stop dropping fire-and-forget DB writes | **done** | GET handlers in `src/app/api/[prefix]/notes/[id]/route.ts` and `src/app/api/[prefix]/shared/route.ts` now use Next.js 15 stable `after()` (with awaited fallback outside request scope in tests). `src/lib/realtime.ts` now awaits `db.removeChannel(ch)`. |
| **1.7** Align image size limit with Vercel 4.5 MB limit | **done** | Verified Vercel's hard serverless request body limit is **4.5 MB**. Lowered `LIMITS.MAX_IMAGE_BYTES` to `4 MB` (`4 * 1024 * 1024`) in `src/config/limits.ts` and `4194304` in `supabase/migrations/0003_storage_bucket.sql`. All error messages derive dynamically from `LIMITS.MAX_IMAGE_BYTES`, and client rejects oversized GIFs/images with a friendly message before upload. |

### Fix Step 2 — Data integrity and sharing UX

| Item | Status | Notes / Evidence |
|---|---|---|
| **2.1** Merge on save & restore safety | **done** | Added `mergeYjsStates()` and tombstoned `buildRestoredYjsState()` in `src/lib/note-utils.ts`. Both `PATCH /notes/[id]` and `PATCH /shared` decrypt, merge, re-check `MAX_NOTE_BYTES` (`413` without overwrite), reject corrupt Yjs (`400`), store merged state, and return it to clients (applied with origin `'load'`). Restore builds real Yjs tombstones so live peers and stale autosaves never resurrect deleted content; `onRemoteRestored` now handles both `owner` and `shared` clients. Tested in `tests/step2-data-sharing.test.ts`. |
| **2.2** Owner share link on any device & idempotent Share | **done** | Added `supabase/migrations/0004_share_token_enc.sql` (`share_token_enc BYTEA`, nullable, RLS unchanged with zero client policies). `POST .../share` is idempotent when `is_shared && share_token_enc` exists, stores AES-256-GCM encrypted token alongside `share_token_hmac`, keeps `key_version` aligned across saves/restores, and clears both columns on `DELETE`. Decrypted `shareToken` is returned only to owners (`role === 'owner'` in `GET /notes/[id]`, and `POST /notes/owner`). Legacy pre-`0004` message retained in `ShareDialog.tsx`. Tested in `tests/step2-data-sharing.test.ts`. *(Maintainer action: run `0004_share_token_enc.sql` in Supabase SQL Editor.)* |

### Fix Step 3 — Verification you can trust

| Item | Status | Notes / Evidence |
|---|---|---|
| **3.1** Real Supabase integration tests (`RUN_INTEGRATION=1`) | **deferred** | Suite implemented in `tests/integration/` (`npm run test:integration`, `.env.integration` gitignored, safety check blocks matching `.env.local`). Intentionally not executed against a live Supabase test project — maintainer declined maintaining a separate test project for a small personal app. |
| **3.2** Playwright E2E tests (two contexts) | **deferred** | Config (`playwright.config.ts`) and 9-flow spec (`tests/e2e/app.spec.ts`, `npm run test:e2e`) implemented. Intentionally not executed against a live app/browser binary — maintainer declined for maintenance reasons. |
| **3.3** Editor & XSS tests with jsdom | **done** | Added `tests/editor-xss.test.ts` (`@jest-environment jsdom`) exercising real Tiptap `Editor` (`<script>`, `onerror`, `<svg>`, `javascript:`/`data:` links), image captions, and `Sidebar` note titles. Runs inside `npm test` (3/3 passed). |
| **3.4** GitHub Actions CI & build/bundle check | **done** | Added `.github/workflows/ci.yml` (`npm ci`, `typecheck`, `lint`, `npm test`, `npm audit --omit=dev` report-only, `npm run build`). Production build verified locally (`/` First Load JS `223 kB`, shared `103 kB`, Middleware `34.4 kB`). |

### Fix Step 4 — Docs, launch checklist and final audit

| Item | Status | Notes / Evidence |
|---|---|---|
| **4.1** Update `README.md` (constants, pricing w/ date, CSP, Realtime, merge, share-token, limitations, checkboxes) | **done** | Fixed `LIMITS.ANON_NOTE_EXPIRY_DAYS`; re-checked Supabase/Vercel/Upstash/Turnstile free-tier limits on **2026-12-22** (notably Supabase egress `5 GB + 5 GB cached`, Vercel invocations `1M/mo`, Upstash `500K/mo`); documented nonce CSP, Realtime tradeoff, merge-on-save, `share_token_enc`, migration `0004`, and accurate checkboxes. |
| **4.2** Manual two-device launch test script | **done** | Added concise 8-step laptop + phone launch test script + `curl -I` check to `README.md`. |
| **4.3** Lighthouse mobile check on deployed site | **deferred** | No deployed URL is available to inspect from this environment. Placeholder table and exact `npx lighthouse` command added to `README.md`. |
| **4.4** Verify Vercel cron jobs, `CRON_SECRET`, and Supabase keep-alive | **partly** | Verified `vercel.json` schedules (`/api/cron/housekeeping` at `0 3 * * *`, `/api/cron/keepalive` at `0 15 * * *`) and `verifyCronSecret` guards in both route handlers (tested in `attack.test.ts` and `accounts-and-cron.test.ts`). Live Vercel dashboard visibility, production `CRON_SECRET` env var, and 7-day Supabase non-pause confirmation require maintainer verification after deploy. |
| **4.5** Final audit report (`docs/AUDIT.md`) | **done** | This document. |

---

## 2. PLAN.md "Done when" Re-check (Steps 1–7)

| Step | PLAN.md "Done when" Criterion | Status | Evidence / Gap |
|---|---|---|---|
| **Step 1** | Smooth editor with all formatting options on desktop & mobile; refresh keeps text; lint and build pass | **partly** | Formatting extensions, responsive layout, IndexedDB persistence, `lint`, `typecheck`, and `build` pass (zero duplicate extension warnings in code tests). Manual desktop/mobile browser check remains pending post-deploy. |
| **Step 2** | Write, refresh, close/reopen shows note in sidebar; DB has only encrypted content & hashed keys; wrong key returns generic 404; tests pass | **partly** | Encryption (`AES-256-GCM`), SHA-256 owner key hash, merge-on-save, uniform `404`, and unit tests pass (`83/83`). Live Supabase row inspection deferred by maintainer (manual check recommended after deploy). |
| **Step 3** | Open & edit on second browser/phone via share link or `/o#key` QR; unshare immediately kills old link; confirmation dialogs appear | **partly** | Server logic, idempotent share, encrypted `share_token_enc` for cross-device owner view, confirmation dialogs, and unit tests pass. Real laptop + phone test script ready in `README.md`. |
| **Step 4** | Two browsers see typing in ~1s both directions; offline/online merges; unshared note stops syncing for guests | **partly** | Merge-on-save, tombstoned restore, `revoked`-as-hint re-verification, `realtime_epoch` rotation, and unit tests pass. Live Supabase Realtime enforcement caveat documented (`sb_publishable_` without JWT signing secret). Real two-device sync check pending. |
| **Step 5** | Paste screenshot, see live on second device; direct hit on storage URL without signed URL fails | **partly** | Magic-byte checks, 4 MB cap, EXIF stripping, private bucket migration `0003`, signed URL TTL, orphan cleanup, and unit tests pass. Live two-device image test and direct public URL denial check pending post-deploy (manual check). |
| **Step 6** | Sign in on laptop A, see same notes on phone B; signed-in notes survive expiry; expired anon notes removed by cron | **partly** | Claim flow, synced sidebar, `expires_at = null` for signed-in notes, housekeeping/keepalive crons with `CRON_SECRET`, and unit tests pass. Real Google OAuth flow on two devices and live cron verification pending post-deploy. |
| **Step 7** | All security tests pass, app deployed on Vercel, friend can open/write/share/edit live/see images, repo ready for review | **partly** | `tests/security/attack.test.ts`, `tests/editor-xss.test.ts`, `tests/step1-fixes.test.ts`, `tests/step2-data-sharing.test.ts`, `typecheck`, `lint`, `build`, and CI workflow all pass. **Remaining manual launch tasks for maintainer:** run migrations `0003` (if previously applied) & `0004`, set custom `API_PREFIX`/`NEXT_PUBLIC_API_PREFIX` in `.env.local` & Vercel, deploy, confirm Vercel Cron + `CRON_SECRET` + Supabase keep-alive, run the 8-step two-device test script and Lighthouse mobile check, and verify browser console shows zero CSP violations. |

---

## 3. Latest Local Verification Snapshot

- `npm test`: **9/9 unit + jsdom suites passed (83/83 tests; 5 real-DB integration tests skipped unless `RUN_INTEGRATION=1`)**
- `npm run typecheck`: **passed (0 errors)**
- `npm run lint`: **passed (0 warnings, 0 errors)**
- `npm run build`: **succeeded** (`/` First Load JS: `223 kB`, shared: `103 kB`, Middleware: `34.4 kB`)
- `npm audit --omit=dev`: **4 upstream vulnerabilities (3 moderate, 1 high)** — `postcss` inside `next@15.5.29` (requires breaking upgrade to `next@16.5.3`) and `postcss-selector-parser` inside `@tailwindcss/typography@0.5.20` (requires downgrade to `0.5.4`).
