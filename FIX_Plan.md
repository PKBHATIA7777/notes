FIX STEP 1: Security conformance (PLAN.md §3)
1.1 Replace 'unsafe-inline' in script-src with a nonce-based CSP
Problem: next.config.js ships script-src 'self' 'unsafe-inline' ... in production. PLAN.md §3.5 requires a strict CSP, and README.md calls it strict. With 'unsafe-inline', an injected inline script would run, so the CSP gives almost no XSS protection.
Do: Move the CSP into src/middleware.ts, generate a per-request nonce, and use script-src 'self' 'nonce-<n>' 'strict-dynamic' https://challenges.cloudflare.com (no 'unsafe-inline', no 'unsafe-eval' in production). Pass the nonce to Next so its inline scripts and ThemeScript carry it. Keep all other headers. style-src 'unsafe-inline' may stay only if Tiptap/ProseMirror/Tailwind need it; add a comment saying why.
Keep: the other security headers currently in next.config.js (HSTS, nosniff, frame denial, referrer policy, permissions policy). Make sure the middleware does not run on static assets unnecessarily.
Update tests/security/attack.test.ts test 1 so it asserts production script-src contains no 'unsafe-inline' and no 'unsafe-eval'.
Verify in a real production build (npm run build && npm start): the page hydrates, the theme script works, Turnstile still loads, and the browser console shows no CSP violations.
1.2 Fix duplicate Link and Underline extensions
Problem: src/components/editor/extensions.ts uses StarterKit and then adds Underline and Link again. In Tiptap 3 (installed 3.35.1), StarterKit already includes link and underline, so they are registered twice, which risks duplicate-extension warnings and two competing link plugins (one without the sanitizeSafeUrl validation).
Do: Configure StarterKit with link: false and underline: false (keeping the explicit configured Link and Underline). Check the browser console for "Duplicate extension names" warnings and confirm none remain.
Test: add a test that builds the editor extension list and asserts there are no duplicate extension names, and that pasted/typed links with javascript: and data: schemes are rejected.
1.3 Make Realtime access control real (or make the tradeoff honest and safer)
Problem: PLAN.md Step 4 requires that only people with access can join a note's channel using a short-lived note-scoped ticket. Today verifyRealtimeTicket is never called outside tests. Channels are public Supabase Broadcast channels protected only by an unguessable name, and any peer can send a fake revoked event to kick everyone else off a note.
Do, in order:
Research current Supabase docs for private Broadcast channels with Realtime Authorization (RLS on realtime.messages) and for minting a short-lived custom JWT from the server. Check whether this works on the free tier with the project's current JWT signing setup.
If feasible: make /realtime/ticket return a short-lived JWT scoped to that single channel; add a minimal RLS policy on realtime.messages that allows join/send/receive only when the JWT's channel claim equals realtime.topic(); switch the client to private channels with that token. This is the ONE allowed exception to "zero client policies" and must be as narrow as possible. Document it in README.md.
If not feasible on the free tier: keep the current design, but (a) make the client treat a received revoked event only as a hint: re-request a ticket and leave the note only if the server returns 404; (b) keep the epoch rotation on unshare/delete; (c) update the README "Known Limitations" to state clearly that tickets are not enforced by Supabase.
Tests: a client without a valid token cannot join or send (if feasible); a forged revoked event does not disconnect a client whose ticket still works.
1.4 Remove the public default API prefix and set the region
Problem: src/lib/prefix.ts falls back to xn7q, which is public in the repo and .env.example. If API_PREFIX is ever unset in production, the "obscure" prefix is publicly known.
Do: In production, throw (fail closed) if API_PREFIX is missing or equals the example value. Keep the dev default. Add "regions": ["bom1"] to vercel.json (verify current syntax in Vercel docs) so the Mumbai function region from PLAN.md is in code, not only in README.
Reminder in README: the prefix is only a minor extra layer; the access checks are the real protection.
1.5 Pin dependencies and fix tooling mismatch
Problem: package.json uses ^ ranges (PLAN.md §3.10 says pin versions), and eslint-config-next is ^16 while next is ^15.
Do: Pin exact versions of every dependency (the lockfile stays). Align eslint-config-next with the installed next major. Run npm audit and record the result in README. Keep Dependabot. Do not make breaking upgrades without asking the user.
1.6 Stop dropping fire-and-forget database writes
Problem: src/app/api/[prefix]/notes/[id]/route.ts (GET) and shared/route.ts (GET) do void db.from('notes').update({ last_activity_at }). On serverless the platform may stop the function once the response is sent, so activity (and therefore expiry) may not be recorded reliably.
Do: Use Next's after() (verify it is stable in the installed Next 15 version) or await the update. Apply the same pattern anywhere else a non-awaited DB write exists (grep -rn "void db").
1.7 Align image size limit with the platform request limit
Problem: LIMITS.MAX_IMAGE_BYTES is 5 MB, but Vercel serverless functions have a request body limit that is believed to be about 4.5 MB (verify in current Vercel docs). Large GIFs, which cannot be compressed in the browser, would fail at the platform with an unfriendly error.
Do: Verify the current limit, then set MAX_IMAGE_BYTES and the bucket limit in supabase/migrations/0003_storage_bucket.sql (add a new migration if already applied) below it, and make the client show a friendly "image too large" message before uploading. Keep src/config/limits.ts the single source of truth.

Done when: production build runs with no CSP violations and no 'unsafe-inline' in script-src; no duplicate-extension warnings; the Realtime decision is implemented and documented; production fails closed without a custom API_PREFIX; dependencies are pinned; last-activity writes are reliable; oversized images get a clean message; all tests pass.

FIX STEP 2: Data integrity and sharing UX (PLAN.md §2 and Steps 2-4)
2.1 Merge on save instead of last-write-wins
Problem: PATCH /notes/[id] and PATCH /shared overwrite stored content with whatever full Yjs state the client sends. If two devices edit while one is briefly disconnected, a later save from the device that is missing the other's edits can drop them from the server. PLAN.md Step 2 says compaction should merge updates.
Do: In both save routes, decrypt the stored state, apply it and the incoming state into one Y.Doc, encode the merged result, re-check MAX_NOTE_BYTES, then encrypt and store that. Return the merged state (base64) so the client can apply it with origin 'load' and converge. Extract the merge into a small tested helper (for example in src/lib/note-utils.ts).
Careful with restore: the owner "restore version" flow replaces content on purpose. Verify that after a restore, live clients and later autosaves do not bring back deleted content, and that the restored text really sticks on every device. Add tests for restore combined with merge-on-save, fix the flow if it fails.
Tests: two clients save divergent states in either order and the stored state contains both edits; oversize merged state returns 413; restore works end to end.
2.2 Let the owner see the share link on any device, and make Share idempotent
Problem: The server stores only an HMAC of the share token, and the plaintext token is kept only in the creating browser. On another device (or after clearing site data) ShareDialog cannot show the link, and clicking Share again silently replaces the token and kills the existing link without rotating the Realtime epoch. This works against the core goal of using a note across devices.
Do:
Add migration 0004_share_token_enc.sql: share_token_enc BYTEA on notes, nullable, RLS stays on with no client policies.
When sharing, store the token encrypted with AES-256-GCM using the existing content key and key version (reuse encryptContent/decryptContent), alongside the existing share_token_hmac used for lookups.
Make POST .../share idempotent: if the note is already shared and share_token_enc exists, return the same token instead of generating a new one.
Return the decrypted token only to an authenticated owner (owner key or session), for example in the owner's note load response or a dedicated owner-only endpoint. Never return it to share-link holders beyond what they already hold.
Unshare must clear share_token_hmac, share_token_enc and bump realtime_epoch (as now).
ShareDialog: always show the link and QR code for an owner when the note is shared. Remove the "link was created on another device" dead end. For notes shared before this migration (no share_token_enc), keep the current message with the unshare-and-share-again option.
Tests: owner on a second device (via /o#key) sees the same link; a non-owner and a share-link holder cannot read the token through any owner endpoint; sharing twice returns the same token; unshare clears everything and the old link returns the generic 404; the permission matrix in PLAN.md §2 still holds.

Done when: divergent edits from two devices never lose text on the server; the share link is visible and consistent from every device that owns the note; all tests pass.

FIX STEP 3: Verification you can trust

The existing tests mock the database and rate limiter, so they prove the logic but not the real deployment. Add real verification (all free tools).

3.1 Integration tests against a real Supabase test project
Add tests/integration/* that run only when RUN_INTEGRATION=1 and use a separate Supabase test project configured through .env.integration (never the production project; add it to .gitignore and .env.example as a commented section). Clean up every row and file they create.
Cover: with the anon key, direct select and insert on every table return no rows or are denied (RLS really closed); the note-images bucket is private (a direct public URL fails, a signed URL works and expires); create, save, load round trip stores only encrypted bytes and a hashed owner key (inspect the raw row); share, unshare and the generic 404 on the real database; the cron endpoints reject requests without the secret; migrations 0001-0004 apply cleanly on an empty database in order.
3.2 End-to-end tests with Playwright (two browser contexts)
Add Playwright (free) with an npm run test:e2e script. Flows: type and refresh (note persists); create, share, open the link in a second context, edit live and see changes in both directions within about 2 seconds; offline then online merge; paste an image and see it on the second context; unshare kicks the guest and the old link 404s; /o#key transfer to a fresh context opens the note as owner; clearing site data loses the sidebar but /o#key recovers it; no console errors or CSP violations on any page; mobile viewport (about 390 px wide) has no horizontal scroll.
3.3 Editor and XSS tests with a DOM
Add jsdom-based tests that paste malicious HTML (<script>, onerror attributes, javascript: and data: links, SVG) into the editor and assert the resulting document and rendered HTML contain nothing executable. Include image captions and note titles in the sidebar.
3.4 CI
Add .github/workflows/ci.yml (GitHub Actions free tier): install, typecheck, lint, unit tests, npm audit --omit=dev (report only), and a production build. Integration and E2E tests may run manually or on demand because they need secrets.
Confirm npm run build passes (it needs network for Google Fonts; if the environment cannot reach it, say so rather than skipping). Report bundle sizes.

Done when: npm test, the integration suite, and the E2E suite all pass; CI is green; the RLS and private-bucket checks have been confirmed against a real Supabase project.

FIX STEP 4: Docs, launch checklist and final audit
Correct README.md: use the real constant name ANON_NOTE_EXPIRY_DAYS; re-check every free-tier number against current official pricing pages and cite the date checked; describe the final CSP, the Realtime decision from Fix Step 1.3, merge-on-save, and the share-token storage; update "Known Limitations"; only tick steps that are truly done.
Add a short manual launch test script for the user: from two real devices (laptop and phone) create, share, edit live, paste an image, unshare, transfer via QR, sign in with Google on both and see the same sidebar, then check curl -I security headers on the deployed URL.
Run a Lighthouse mobile check on the deployed site and record the scores in the README. Fix any easy regressions (layout shift, blocking scripts).
Confirm cron jobs appear in the Vercel dashboard and the secret is set. Confirm the Supabase keep-alive prevents pausing.
Produce a final audit report in docs/AUDIT.md: every item from this file with status (done, partly, deferred with a reason), plus a re-run of the full PLAN.md "Done when" criteria for Steps 1-7.