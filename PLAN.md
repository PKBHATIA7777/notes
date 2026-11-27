# PROJECT PLAN: Free Online Notepad (Hyper Notepad–style)

> **For the AI coding agent (Antigravity):** Read this whole file first. Then execute ONLY the step the user asks for ("execute Step N"). When the step is done, stop, summarize what you built, tell the user how to run and test it, and wait. Do not start the next step on your own.

---

## 0. What we are building

A free, fast, no-sign-in online notepad, modelled on hypernotepad.com, for ~50–100 friends in India (300–500 devices max). Everything runs on free tiers.

**Core promise:** open the site, start typing, get a link, open or edit the same note on any device (work laptop, personal laptop, phone, tablet) with live updates, with no account required. Google sign-in is optional and only adds sync and extras.

**Extras beyond Hyper Notepad (their Premium features are free here):** images in notes, tables, task lists.

### Reference behaviour (hypernotepad.com)
- Notes work with no account, are saved to the cloud, and appear in a sidebar list (titled by first line) that is remembered per browser.
- Rich text editor with headings, lists, links, bold/italic, inline code, code blocks with syntax highlighting.
- Optional Google sign-in syncs the notes list across devices.
- QR code sharing; notes can expire; notes can be deleted; light and dark mode.
- When unsure how something should behave, mirror Hyper Notepad's behaviour and mention the assumption in your step summary.

---

## 1. Fixed decisions (do not change without asking the user)

| Area | Decision |
|---|---|
| Frontend + API | Next.js (App Router, TypeScript) on Vercel, functions region Mumbai (`bom1`) |
| Editor | Tiptap (open-source extensions only), backed by **Yjs** |
| Database / storage / auth | Supabase free tier, project region **Mumbai (ap-south-1)** |
| Rate limiting | Upstash Redis (free tier) |
| Bot protection | Cloudflare Turnstile (invisible, only when needed) |
| Auth | Optional **Google sign-in only** (Supabase Auth) |
| Sharing | One simple model: after the owner clicks Share, **anyone with the link can view and edit**. Confirmation dialog first |
| Encryption | **No end-to-end encryption.** Server-side only (see §3). Privacy goal = user A can never reach user B's notes |
| Anonymous note expiry | Delete after **180 days of inactivity**. Signed-in notes never expire |
| Cost | Everything free. Never add a paid service or paid library |

**Verify before relying on them:** current versions of all libraries and current free-tier limits of Supabase, Vercel, Upstash and Cloudflare, using official docs. If a limit blocks a design, say so in the step summary and propose an alternative. Do not silently work around it.

---

## 2. Core concepts and business rules

- **Note**: one document with content (Yjs state), a title (first line), images, timestamps.
- **Note ID**: 128-bit cryptographically random, base64url. Never sequential, never guessable.
- **Owner**: whoever created the note.
  - Anonymous owner = a browser/device holding an **owner key** (256-bit random, generated client-side, kept in IndexedDB).
  - Signed-in owner = Google account (`owner_user_id`).
- **Private note** (default): only the owner can read or edit it.
- **Shared note**: after the owner confirms Share, a **share token** exists. Anyone holding the share link can view and edit, with live updates.
- **Unshare**: the owner turns sharing off. The old share token is **permanently dead**. Sharing again creates a new token.
- **Open on another device** (owner transfer): a private note can be opened on the owner's other devices through a QR code / link containing the owner key in the URL **fragment** (`#`), which browsers never send to servers. This gives owner access on the new device without making the note public. It is separate from Share.

### Permission matrix

| Action | Owner | Holder of share link (note is shared) | Everyone else |
|---|---|---|---|
| Read/edit a private note | Yes | n/a | No |
| Read/edit a shared note | Yes | Yes | No |
| Share / unshare / delete note | Yes | No | No |
| Add/remove images | Yes | Yes | No |
| Restore a previous version | Yes | No | No |

Because anyone with the link can edit, delete, unshare and expiry control stay **owner-only**, and the server keeps ~20 snapshots per note so the owner can restore after vandalism.

### Failure behaviour
Any request without valid access to a note must return an **identical generic 404** (same body, same status, similar timing) whether the note does not exist or exists but is not accessible. Never reveal which.

### Starting limits (put ALL in one config file, e.g. `src/config/limits.ts`)
- Max note content: 2 MB (Yjs state)
- Max image size: 5 MB each (after client-side compression, target <= 1 MB)
- Image storage: 20 MB per anonymous note; 200 MB total per signed-in account
- Versions kept per note: 20
- Rate limits: set sensible per-IP and per-note limits for create, save, read, upload, share

---

## 3. Security principles (apply in every step)

The server and database are trusted, so they must be hardened. Assume friends will try to attack it for fun.

1. **Database is closed to browsers.** Enable Row Level Security on every table with **no policies that allow anon/authenticated direct access**. The browser never talks to the database directly. All reads/writes go through Next.js API routes using the service role key, which exists **only** in server-side env vars.
2. **Every API route** does, in order: rate limit, input validation (Zod, reject unknown fields), access check (owner key / share token / session), then the action. User IDs are never accepted from the client; they come from the session.
3. **Secrets at rest are hashed:** owner keys and share tokens are stored as hashes/HMACs (never plaintext). Compare in constant time.
4. **Note content is encrypted at the application layer** (AES-256-GCM) with a key from a server env var, so a database-only leak does not expose notes. Support key rotation (store a key version with each record).
5. **XSS is the main risk of a rich-text app.** Store notes as structured data (Yjs/ProseMirror JSON), render only through the editor's strict schema, sanitize anything HTML-based (DOMPurify), and ship a strict Content Security Policy. Links in notes open with `rel="noopener noreferrer"`. Block `javascript:` and `data:` URLs.
6. **Share-link hygiene:** `Referrer-Policy: no-referrer`, `X-Robots-Tag: noindex` and `<meta name="robots" content="noindex">` on note pages, no analytics that log full URLs, never log tokens or keys.
7. **Images:** allow only JPG, PNG, WebP, GIF. **Never SVG.** Verify the real file type from file bytes (not the extension or the client-sent MIME), enforce size caps, strip EXIF/location data, store in a **private** bucket, serve through short-lived signed URLs issued only after an access check. Randomized file names.
8. **API route names:** use non-obvious route prefixes (configurable, e.g. via an env var) rather than `/api/notes`. Unknown routes return the same generic 404. This is a minor extra layer only; the checks above are what provide security.
9. **No stack traces or internal errors in responses.** Generic messages only.
10. **Dependencies:** pin versions, run `npm audit`, enable Dependabot.
11. **Never commit secrets.** Provide `.env.example`. `.env*` in `.gitignore`.

---

## 4. Data model (starting point; refine as needed)

- `notes`: `id` (random 128-bit, primary key), `owner_key_hash` (nullable), `owner_user_id` (nullable), `title`, `content_enc` (encrypted Yjs state), `key_version`, `share_token_hmac` (nullable, for lookup), `is_shared`, `created_at`, `updated_at`, `last_activity_at`, `expires_at` (nullable; null for signed-in owners).
- `note_versions`: `note_id`, `content_enc`, `created_at` (capped at 20 per note).
- `note_images`: `id`, `note_id`, `storage_path`, `size_bytes`, `mime`, `created_at`.
- `user_notes`: `user_id`, `note_id`, `owner_key_encrypted` or flag, `added_at` (for synced sidebar when signed in).
- `reports`: `note_id`, `reason`, `created_at` (abuse reports).

All tables: RLS on, no direct client policies.

---

## 5. Suggested project layout

```
/ (repo root)
  PLAN.md
  README.md              (setup, env vars, deploy steps; keep updated every step)
  .env.example
  supabase/migrations/   (SQL migrations, one file per change)
  src/
    app/                 (pages + API routes)
    components/
    config/limits.ts
    lib/                 (crypto, db, auth, ratelimit, validation, editor)
  tests/                 (security + logic tests)
```

---

# STEPS

Each step ends with **Done when** criteria. After finishing a step: update `README.md`, list what you changed, give exact commands to run/test, note any assumption or deviation, then **stop and wait for the user's review**.

---

## STEP 1: Foundation and the rich editor

**Goal:** A beautiful, fast, local-only editor deployed-ready, with the feel of Hyper Notepad.

Build:
- Next.js (TypeScript, App Router) + Tailwind, ESLint, Prettier. Install and verify current versions.
- Home page that **is** the editor: opening the site lets you type immediately, no loading screen, no sign-in prompt.
- Tiptap editor backed by a Yjs document (local only for now), with: headings (H1-H3), bold, italic, underline, strikethrough, **inline code mark**, **code block with syntax highlighting** (lowlight, light/dark themes), bullet/numbered lists, task list (checkboxes), blockquote, horizontal rule, links, highlight, tables, undo/redo.
- Toolbar (clean, mobile-friendly) plus keyboard shortcuts and a `/` slash menu to insert blocks (Notion-style).
- Light/dark mode with system default and a toggle.
- Fully responsive (phone, tablet, desktop). No horizontal scroll on small screens.
- Temporary local persistence in the browser (IndexedDB) so refresh does not lose text. This will be replaced by cloud saving in Step 2.
- Set up the basics: `.gitignore`, `.env.example`, security headers scaffold in `next.config`, `README.md`, git init with a sensible first commit.

**Done when:** `npm run dev` shows a smooth editor with every formatting option above working on desktop and mobile widths; refresh keeps the text; lint and build pass.

---

## STEP 2: Backend, cloud autosave, anonymous notes and sidebar

**Goal:** Notes are saved to the cloud with no sign-in, and each browser has a sidebar of its notes.

Build:
- Supabase project setup instructions in README (the user will create the project and give you env vars). Write SQL migrations for the §4 tables with RLS enabled and no client policies.
- Server-side crypto module: AES-256-GCM encryption of content, key versioning, hashing helpers, constant-time compare.
- API routes (non-obvious prefix from an env var, see §3.8): create note, load note, save note (Yjs state), delete note, list-by-keys (see below). Each route follows §3.2. Generic 404 for no access.
- **Anonymous ownership:** client generates a 256-bit owner key, stores it in IndexedDB, sends it in a header; server stores only its hash.
- Autosave: debounced, with a small "Saving... / Saved" indicator, retry on failure, safe on tab close. Opening the site creates a note on the first keystroke (do not create empty notes).
- Compaction: store the Yjs state as one encrypted blob, merging incremental updates, respecting the size cap.
- **Sidebar:** each browser keeps a local list (note id, owner key, title, updated time) in IndexedDB. The sidebar shows it newest-first with title from the first line, lets you create a new note, switch notes, and delete a note (with confirmation). Works with no sign-in.
- Rate limiting with Upstash on every route (per IP and per note). Validation with Zod everywhere.
- Daily-safe design for expiry: record `last_activity_at` and `expires_at` (180 days for anonymous notes). The cleanup job itself comes in Step 6.
- Tests: access-control logic tests (owner vs non-owner, unknown id, malformed input, oversize payload).

**Done when:** you can write a note, refresh, close the browser, reopen the site and still see it in the sidebar with the content intact; the database contains only encrypted content and hashed keys; a request with a wrong key returns the same generic 404 as a missing note; tests pass.

---

## STEP 3: Sharing, QR codes and opening notes on other devices

**Goal:** Move and share notes between devices with no sign-in.

Build:
- **Share button** in the note menu. On click show: *"Are you sure you want to share this note? Anyone with the link will be able to view and edit it."* On confirm, the server creates the share token (high-entropy, stored as HMAC), marks the note shared and returns the link `/s/<token>`.
- Share dialog: copy link button, **QR code** (generated client-side), and an **Unshare** button that permanently kills the old link (confirm first).
- **Shared note page** `/s/<token>`: loads the note for any visitor (view and edit), shows a small "Shared note" banner, adds the note to that device's sidebar (stored with its share token, not an owner key). `noindex`, no-referrer.
- **Open on another device** (owner transfer): menu item that shows a QR code/link `/o#<ownerKey>`. The page reads the key from the URL fragment, stores it in IndexedDB, verifies it with the server and opens the note as owner. The key must never appear in a server request URL, server logs or analytics.
- Owner-only actions (share, unshare, delete, restore) enforced on the server.
- Report-abuse link on shared pages (writes to `reports`).
- Tests: a visitor with a share link cannot delete or unshare; an old token after unshare gets the generic 404; private notes are unreachable without the owner key.

**Done when:** a note created on one browser can be opened and edited on a second browser (or phone) via the share link or the private "open on another device" QR; unsharing immediately kills the old link; the confirmation dialogs appear.

---

## STEP 4: Live sync across devices

**Goal:** Everyone with access to a note sees edits live, with conflict-free merging and offline catch-up.

Build:
- Yjs real-time sync for each note using the Tiptap Collaboration extensions (`Collaboration`, `CollaborationCursor` or equivalent open-source ones) with a custom provider. Show collaborator cursors/colors in a lightweight way.
- **Transport decision (do this first, briefly, inside this step):** vercel serverless functions cannot hold WebSockets. Evaluate current Supabase Realtime (Broadcast) as the transport. Requirements: only people with access to a note can join its channel; channel names/tokens are unguessable; the server issues a short-lived, note-scoped ticket after an access check; persistence still goes through the authenticated API (server validates size and rate). Document your choice and why in the README. If Supabase Realtime cannot meet these requirements on the free tier, propose a free alternative (for example a small self-hosted websocket service on a free host) and explain the tradeoffs in your step summary.
- Sync flow: client loads the stored state, connects, exchanges updates, and saves incrementally. A device that was offline merges cleanly on reconnect (Yjs handles this).
- Server keeps up to 20 **version snapshots** per note (taken at sensible intervals, e.g. after a quiet period) and an owner-only **version history** panel to preview and restore.
- Connection-status indicator ("Live", "Reconnecting", "Offline, changes will sync").
- Make sure unshare and delete immediately disconnect other clients and invalidate their tickets.
- Tests: two simultaneous editors converge; offline edit then reconnect merges; a client without a valid ticket cannot join or send updates.

**Done when:** two different browsers/devices on the same note see each other's typing within about a second, in both directions; going offline and back online merges changes; an unshared note stops syncing for guests.

---

## STEP 5: Images in notes

**Goal:** Notion-style images, free.

Build:
- Insert images by paste, drag-and-drop, file picker and the slash menu. Resize and align images in the editor, with captions optional.
- **Client-side compression** before upload (max dimension and quality targets from config) to save free storage.
- Server upload endpoint: access check (owner, or share-token holder for shared notes), rate limit, size cap, allowlist JPG/PNG/WebP/GIF, **magic-byte type verification**, strip EXIF, randomized path, quota enforcement per note/account. Private Supabase Storage bucket.
- Images are served via short-lived **signed URLs** issued by the server only after an access check; the editor refreshes expired URLs transparently. No public image URLs.
- Upload placeholders with progress, lazy loading, friendly error messages for oversize or wrong types.
- Deleting an image or a note deletes the stored files. A cleanup routine removes orphaned images.
- Tests: SVG rejected; renamed `.exe` rejected; image from a private note not retrievable by a non-owner; quota enforced.

**Done when:** you can paste a screenshot into a note, see it live on a second device, and a direct hit on the storage URL without a valid signed URL fails.

---

## STEP 6: Optional Google sign-in, cross-device sidebar, expiry and housekeeping

**Goal:** Optional accounts that add sync and permanence, plus automated upkeep.

Build:
- Google sign-in via Supabase Auth (the user will provide the OAuth credentials; document the setup in README). Sign-in is always optional and never blocks the editor.
- **Claim notes:** on sign-in, the notes held by that browser (owner keys) are attached to the account; those notes no longer expire.
- **Synced sidebar:** a signed-in user sees all their notes on every device. Notes opened via share links can also be saved to the account list.
- Higher quota for signed-in users (config).
- **Cron jobs (Vercel Cron):** (a) delete expired anonymous notes (180 days inactive) and their images and versions; (b) a lightweight daily keep-alive so the Supabase free project is not paused for inactivity; (c) cleanup of orphaned images. Cron endpoints must be protected by a secret.
- Sign-out and account deletion (deletes the user's notes and images).
- Settings menu: theme, sign in/out, link to privacy page.
- Basic Privacy page and Terms page (short, plain language).
- Tests: claiming notes works and keeps other users' notes invisible; expiry removes only eligible notes; cron endpoints reject requests without the secret.

**Done when:** a user signs in on laptop A, sees the same notes on phone B after signing in there, signed-in notes survive expiry, and expired anonymous notes are removed by the cron job.

---

## STEP 7: Security hardening, attack testing and launch

**Goal:** Prove the app holds up when friends try to break it, then deploy.

Build and verify:
- Security headers: strict **CSP**, `X-Content-Type-Options`, `X-Frame-Options`/`frame-ancestors`, `Referrer-Policy`, `Permissions-Policy`, HSTS.
- **Cloudflare Turnstile** (invisible) on note creation/upload when traffic looks automated; confirm normal users never see a challenge.
- Review all rate limits, payload size limits and error responses. Confirm nothing logs tokens, owner keys or note content.
- Write an **automated attack test suite** (`tests/security`) that tries: reading another user's private note by ID guessing, using a share token after unshare, editing without a ticket, uploading SVG/executable/oversize files, XSS payloads in note text, titles, links and image captions, `javascript:` links, SQL-injection-style strings, enumerating IDs/routes, hammering endpoints to trigger rate limits, and calling cron endpoints without the secret. All must fail safely with generic responses.
- Run `npm audit`, remove unused dependencies, enable Dependabot.
- Performance pass: fast first paint, no layout shift, good Lighthouse scores on mobile, skeleton loaders instead of blank screens.
- Deployment: Vercel (region `bom1`), env vars documented, Supabase in Mumbai, Upstash, Turnstile, Google OAuth redirect URLs. Provide a step-by-step **deployment checklist** in README and a short **free-tier limits** note (what to monitor).
- Final `README.md`: architecture overview, security model, env vars, how to run tests, known limitations.
- Prepare the repo for review: clean commit history, no secrets, all tests passing.

**Done when:** all security tests pass, the app is deployed on Vercel, a fresh friend can open the link, write, share, edit live on a second device and see images, and the repo is ready for the user to share for final review.

---

## Working agreement for the agent

- Execute only the requested step. No scope creep, no starting the next step.
- If something in this plan is impossible or a free-tier limit blocks it, stop and explain with options rather than guessing.
- Keep code clean, typed and commented where the logic is security-sensitive.
- Keep `README.md` current at the end of each step so the user can run and review the project.
- Ask the user only for things you truly cannot do yourself (creating accounts, API keys, Google OAuth credentials). List them clearly at the start of the step that needs them.
