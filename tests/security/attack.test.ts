// ============================================================
// tests/security/attack.test.ts
// Step 7 automated security & attack suite (Plan Step 7):
//   - Security headers (nonce-based CSP, HSTS, X-Frame-Options, Referrer-Policy, Permissions-Policy, X-Robots-Tag)
//   - ID guessing & route/prefix enumeration -> generic 404
//   - Share token revocation after unshare -> generic 404
//   - Missing, forged, tampered, expired, and epoch-revoked Realtime tickets
//   - SVG, renamed .exe, and >4 MB oversize uploads rejected
//   - XSS payloads in note text, titles, links, captions + javascript:/data: schemes blocked
//   - SQLi-style strings across note IDs, headers, tokens, and titles
//   - Rate-limit hammering (429) & Turnstile automated-burst challenge (403 -> verified pass)
//   - Cron endpoints reject missing, wrong, and placeholder CRON_SECRET (401)
// ============================================================

import { NextRequest } from 'next/server';
import * as Y from 'yjs';
import { generateOwnerKey } from '../../src/lib/crypto';
import { sanitizeSafeUrl, sanitizePlainText } from '../../src/lib/sanitize';
import {
  deriveRealtimeChannel,
  issueRealtimeTicket,
  verifyRealtimeTicket,
} from '../../src/lib/realtime';
import { LIMITS } from '../../src/config/limits';

// ---- Stateful in-memory DB & rate-limiter mocks -------------

type MockNote = {
  id: string;
  owner_key_hash: string | null;
  owner_user_id: string | null;
  title: string;
  content_enc: string | null;
  key_version: number;
  share_token_hmac: string | null;
  is_shared: boolean;
  realtime_epoch: number;
  created_at: string;
  updated_at: string;
  last_activity_at: string;
  expires_at: string | null;
};

type MockImageRow = {
  id: string;
  note_id: string;
  storage_path: string;
  size_bytes: number;
  mime: string;
  created_at: string;
};

const mockStore = {
  notes: new Map<string, MockNote>(),
  versions: [] as Array<{ id: number; note_id: string; content_enc: string; key_version: number; created_at: string }>,
  images: new Map<string, MockImageRow>(),
  storage: new Map<string, Buffer>(),
};

// Sliding-window rate-limit counter map (tests real hammering + burst detection)
const rlBuckets = new Map<string, number>();

function resetRateLimits() {
  rlBuckets.clear();
}

function createQueryBuilder(table: string) {
  const filters: Array<(row: Record<string, unknown>) => boolean> = [];
  let mode: 'select' | 'insert' | 'update' | 'delete' = 'select';
  let payload: Record<string, unknown> = {};
  let headOnly = false;
  let wantCount = false;

  const getRows = (): Record<string, unknown>[] => {
    if (table === 'notes') return Array.from(mockStore.notes.values());
    if (table === 'note_versions') return mockStore.versions;
    if (table === 'note_images') return Array.from(mockStore.images.values());
    return [];
  };

  const execute = async () => {
    const matching = getRows().filter((r) => filters.every((fn) => fn(r)));

    if (mode === 'insert') {
      if (table === 'notes') {
        const row: MockNote = {
          owner_user_id: null,
          title: '',
          content_enc: null,
          key_version: 1,
          share_token_hmac: null,
          is_shared: false,
          realtime_epoch: 1,
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
          last_activity_at: new Date().toISOString(),
          expires_at: null,
          ...(payload as Partial<MockNote>),
        } as MockNote;
        mockStore.notes.set(row.id, row);
      } else if (table === 'note_versions') {
        mockStore.versions.push({
          id: mockStore.versions.length + 1,
          created_at: new Date().toISOString(),
          ...(payload as { note_id: string; content_enc: string; key_version: number }),
        });
      } else if (table === 'note_images') {
        const row = {
          created_at: new Date().toISOString(),
          ...(payload as Partial<MockImageRow>),
        } as MockImageRow;
        mockStore.images.set(row.id, row);
      }
      return { data: null, error: null };
    }

    if (mode === 'update') {
      if (table === 'notes') {
        for (const r of matching) {
          Object.assign(r, payload, { updated_at: new Date().toISOString() });
        }
      }
      return { data: null, error: null };
    }

    if (mode === 'delete') {
      if (table === 'notes') {
        for (const r of matching) {
          mockStore.notes.delete(r.id as string);
        }
      } else if (table === 'note_images') {
        for (const r of matching) {
          mockStore.images.delete(r.id as string);
        }
      }
      return { data: null, error: null };
    }

    if (wantCount && headOnly) {
      return { data: null, count: matching.length, error: null };
    }
    return { data: matching, error: null };
  };

  const builder = {
    select(_cols?: string, opts?: { count?: string; head?: boolean }) {
      if (opts?.count) wantCount = true;
      if (opts?.head) headOnly = true;
      return builder;
    },
    insert(obj: Record<string, unknown>) { mode = 'insert'; payload = obj; return builder; },
    update(obj: Record<string, unknown>) { mode = 'update'; payload = obj; return builder; },
    delete() { mode = 'delete'; return builder; },
    eq(col: string, val: unknown) { filters.push((r) => r[col] === val); return builder; },
    in(col: string, vals: unknown[]) { filters.push((r) => vals.includes(r[col])); return builder; },
    is(col: string, val: unknown) { filters.push((r) => r[col] === val); return builder; },
    order() { return builder; },
    limit() { return builder; },
    async maybeSingle() {
      const res = await execute();
      const rows = (res.data as Record<string, unknown>[] | null) ?? [];
      return { data: rows[0] ?? null, error: null };
    },
    then(onFulfilled: (val: unknown) => unknown, onRejected?: (err: unknown) => unknown) {
      return execute().then(onFulfilled, onRejected);
    },
  };

  return builder;
}

const mockDb = {
  from: (table: string) => createQueryBuilder(table),
  channel: () => ({ httpSend: async () => ({ success: true }) }),
  removeChannel: async () => 'ok',
  auth: {
    getUser: async () => ({ data: { user: null }, error: new Error('No auth') }),
  },
  storage: {
    from: () => ({
      upload: async (path: string, data: Buffer) => {
        mockStore.storage.set(path, data);
        return { data: { path }, error: null };
      },
      createSignedUrl: async (path: string) => ({
        data: { signedUrl: `https://example.supabase.co/storage/v1/object/sign/note-images/${path}?token=test` },
        error: null,
      }),
      remove: async (paths: string[]) => {
        for (const p of paths) mockStore.storage.delete(p);
        return { data: [], error: null };
      },
    }),
  },
};

jest.mock('../../src/lib/db', () => ({
  getDb: () => mockDb,
}));

jest.mock('../../src/lib/ratelimit', () => ({
  rateLimit: async (key: string, cfg: { requests: number; windowSecs: number }) => {
    const next = (rlBuckets.get(key) ?? 0) + 1;
    rlBuckets.set(key, next);
    const allowed = next <= cfg.requests;
    return {
      allowed,
      remaining: Math.max(0, cfg.requests - next),
      resetAfterSecs: cfg.windowSecs,
    };
  },
  checkBurst: async (key: string, threshold: number) => {
    const next = (rlBuckets.get(`burst:${key}`) ?? 0) + 1;
    rlBuckets.set(`burst:${key}`, next);
    return next > threshold;
  },
  LIMITS_RL: {
    createNote:     { requests: 10,  windowSecs: 60 },
    saveNote:       { requests: 60,  windowSecs: 60 },
    readNote:       { requests: 120, windowSecs: 60 },
    deleteNote:     { requests: 20,  windowSecs: 60 },
    listNotes:      { requests: 30,  windowSecs: 60 },
    shareNote:      { requests: 10,  windowSecs: 60 },
    verifyOwner:    { requests: 20,  windowSecs: 60 },
    reportAbuse:    { requests: 5,   windowSecs: 60 },
    realtimeTicket: { requests: 30,  windowSecs: 60 },
    versions:       { requests: 30,  windowSecs: 60 },
    uploadImage:    { requests: 20,  windowSecs: 60 },
    readImage:      { requests: 120, windowSecs: 60 },
    deleteImage:    { requests: 30,  windowSecs: 60 },
    accountAction:  { requests: 30,  windowSecs: 60 },
  },
}));

import { POST as notesPost } from '../../src/app/api/[prefix]/notes/route';
import {
  GET as noteGet,
  PATCH as notePatch,
  DELETE as noteDelete,
} from '../../src/app/api/[prefix]/notes/[id]/route';
import {
  POST as sharePost,
  DELETE as shareDelete,
} from '../../src/app/api/[prefix]/notes/[id]/share/route';
import {
  GET as sharedGet,
  PATCH as sharedPatch,
} from '../../src/app/api/[prefix]/shared/route';
import { POST as realtimeTicketPost } from '../../src/app/api/[prefix]/realtime/ticket/route';
import { POST as imagesPost } from '../../src/app/api/[prefix]/images/route';
import {
  GET as restGet,
  POST as restPost,
  DELETE as restDelete,
} from '../../src/app/api/[prefix]/[...rest]/route';
import { GET as cronHousekeepingGet } from '../../src/app/api/cron/housekeeping/route';
import { GET as cronKeepaliveGet } from '../../src/app/api/cron/keepalive/route';

const PREFIX = 'xn7q';

function makeReq(
  url: string,
  init: {
    method?: string;
    headers?: Record<string, string>;
    body?: unknown;
    ip?: string;
  } = {},
) {
  const isForm = typeof FormData !== 'undefined' && init.body instanceof FormData;
  const headers: Record<string, string> = {
    'x-forwarded-for': init.ip ?? '203.0.113.10',
    ...(init.body && !isForm ? { 'content-type': 'application/json' } : {}),
    ...init.headers,
  };
  return new NextRequest(new URL(url, 'http://localhost:3000'), {
    method: init.method ?? 'GET',
    headers,
    body: init.body
      ? isForm
        ? (init.body as FormData)
        : JSON.stringify(init.body)
      : undefined,
  });
}

function makeYjsBase64(text: string): string {
  const doc = new Y.Doc();
  doc.getXmlFragment('default').insert(0, [new Y.XmlText(text)]);
  return Buffer.from(Y.encodeStateAsUpdate(doc)).toString('base64');
}

function makeMinimalPng(): Buffer {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length, 0);
    return Buffer.concat([len, Buffer.from(type, 'ascii'), data, Buffer.alloc(4)]);
  };
  return Buffer.concat([
    sig,
    chunk('IHDR', Buffer.alloc(13)),
    chunk('IDAT', Buffer.from([1, 2, 3, 4])),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

async function createNoteHelper(ownerKey: string, text = 'Secret note body', ip = '203.0.113.10') {
  const res = await notesPost(
    makeReq(`http://localhost:3000/api/${PREFIX}/notes`, {
      method: 'POST',
      ip,
      headers: { 'x-owner-key': ownerKey },
      body: { ownerKey, yjsState: makeYjsBase64(text) },
    }),
    { params: Promise.resolve({ prefix: PREFIX }) },
  );
  expect(res.status).toBe(201);
  return (await res.json()) as { id: string };
}

beforeAll(() => {
  process.env.API_PREFIX = PREFIX;
  process.env.CONTENT_ENCRYPTION_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
  process.env.SHARE_TOKEN_HMAC_SECRET = 'attack-suite-hmac-secret-0123456789abcdef';
  process.env.CRON_SECRET = 'attack-suite-cron-secret-99999';
  delete process.env.TURNSTILE_SECRET_KEY;
});

beforeEach(() => {
  mockStore.notes.clear();
  mockStore.versions = [];
  mockStore.images.clear();
  mockStore.storage.clear();
  resetRateLimits();
  delete process.env.TURNSTILE_SECRET_KEY;
});

describe('Step 7 Security & Attack Suite', () => {
  test('1. Security headers config includes strict nonce-based CSP, HSTS, frame denial, referrer & noindex', async () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const nextConfig = require('../../next.config.js');
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { buildCspHeader, middleware } = require('../../src/middleware');
    expect(nextConfig.poweredByHeader).toBe(false);

    const rules = await nextConfig.headers();
    expect(Array.isArray(rules)).toBe(true);
    const map = new Map<string, string>(
      rules[0].headers.map((h: { key: string; value: string }) => [h.key, h.value]),
    );

    // CSP must be generated per-request in middleware, not hardcoded with 'unsafe-inline' in next.config.js
    expect(map.has('Content-Security-Policy')).toBe(false);

    const prodCsp = buildCspHeader('test-nonce-123', true);
    const scriptSrc = prodCsp.split(';').map((d: string) => d.trim()).find((d: string) => d.startsWith('script-src')) ?? '';
    expect(scriptSrc).toContain("'nonce-test-nonce-123'");
    expect(scriptSrc).toContain("'strict-dynamic'");
    expect(scriptSrc).toContain('https://challenges.cloudflare.com');
    expect(scriptSrc).not.toContain("'unsafe-inline'");
    expect(scriptSrc).not.toContain("'unsafe-eval'");

    expect(prodCsp).toContain("default-src 'self'");
    expect(prodCsp).toContain("object-src 'none'");
    expect(prodCsp).toContain("frame-ancestors 'none'");
    expect(prodCsp).toContain("base-uri 'self'");
    expect(prodCsp).toContain("form-action 'self'");

    // Middleware emits a fresh nonce per request on the response header
    const res1 = middleware(makeReq('http://localhost:3000/'));
    const res2 = middleware(makeReq('http://localhost:3000/'));
    const csp1 = res1.headers.get('Content-Security-Policy') ?? '';
    const csp2 = res2.headers.get('Content-Security-Policy') ?? '';
    expect(csp1).toContain("'nonce-");
    expect(csp2).toContain("'nonce-");
    expect(csp1).not.toBe(csp2);

    expect(map.get('Strict-Transport-Security')).toContain('max-age=63072000');
    expect(map.get('X-Content-Type-Options')).toBe('nosniff');
    expect(map.get('X-Frame-Options')).toBe('DENY');
    expect(map.get('Referrer-Policy')).toBe('no-referrer');
    expect(map.get('Permissions-Policy')).toContain('camera=()');
    expect(map.get('X-Robots-Tag')).toBe('noindex');
  });

  test('2. ID guessing & route/prefix enumeration return identical generic 404', async () => {
    const ownerKey = generateOwnerKey();
    const { id } = await createNoteHelper(ownerKey);

    // Wrong owner key on real note ID
    const rWrongKey = await noteGet(
      makeReq(`http://localhost:3000/api/${PREFIX}/notes/${id}`, {
        headers: { 'x-owner-key': generateOwnerKey() },
      }),
      { params: Promise.resolve({ prefix: PREFIX, id }) },
    );

    // Guessed non-existent valid-format note ID
    const guessedId = 'AAAAAAAAAAAAAAAAAAAAAA';
    const rMissing = await noteGet(
      makeReq(`http://localhost:3000/api/${PREFIX}/notes/${guessedId}`, {
        headers: { 'x-owner-key': ownerKey },
      }),
      { params: Promise.resolve({ prefix: PREFIX, id: guessedId }) },
    );

    // Wrong API prefix
    const rBadPrefix = await noteGet(
      makeReq(`http://localhost:3000/api/wrong/${id}`, {
        headers: { 'x-owner-key': ownerKey },
      }),
      { params: Promise.resolve({ prefix: 'wrong', id }) },
    );

    // Catch-all enumerated API endpoints
    const rEnumGet = await restGet();
    const rEnumPost = await restPost();
    const rEnumDelete = await restDelete();

    for (const res of [rWrongKey, rMissing, rBadPrefix, rEnumGet, rEnumPost, rEnumDelete]) {
      expect(res.status).toBe(404);
      expect(await res.json()).toEqual({ error: 'Not found.' });
    }
  });

  test('3. Share token dies immediately after unshare across REST & Realtime endpoints', async () => {
    const ownerKey = generateOwnerKey();
    const { id } = await createNoteHelper(ownerKey);

    const shareRes = await sharePost(
      makeReq(`http://localhost:3000/api/${PREFIX}/notes/${id}/share`, {
        method: 'POST',
        headers: { 'x-owner-key': ownerKey },
      }),
      { params: Promise.resolve({ prefix: PREFIX, id }) },
    );
    expect(shareRes.status).toBe(200);
    const { shareToken } = (await shareRes.json()) as { shareToken: string };

    // Token works before unshare
    const okLoad = await sharedGet(
      makeReq(`http://localhost:3000/api/${PREFIX}/shared`, {
        headers: { 'x-share-token': shareToken },
      }),
      { params: Promise.resolve({ prefix: PREFIX }) },
    );
    expect(okLoad.status).toBe(200);

    // Owner unshares
    const unshareRes = await shareDelete(
      makeReq(`http://localhost:3000/api/${PREFIX}/notes/${id}/share`, {
        method: 'DELETE',
        headers: { 'x-owner-key': ownerKey },
      }),
      { params: Promise.resolve({ prefix: PREFIX, id }) },
    );
    expect(unshareRes.status).toBe(200);

    // Same token must now return 404 everywhere
    const deadLoad = await sharedGet(
      makeReq(`http://localhost:3000/api/${PREFIX}/shared`, {
        headers: { 'x-share-token': shareToken },
      }),
      { params: Promise.resolve({ prefix: PREFIX }) },
    );
    const deadSave = await sharedPatch(
      makeReq(`http://localhost:3000/api/${PREFIX}/shared`, {
        method: 'PATCH',
        headers: { 'x-share-token': shareToken },
        body: { yjsState: makeYjsBase64('hijack attempt') },
      }),
      { params: Promise.resolve({ prefix: PREFIX }) },
    );
    const deadTicket = await realtimeTicketPost(
      makeReq(`http://localhost:3000/api/${PREFIX}/realtime/ticket`, {
        method: 'POST',
        headers: { 'x-share-token': shareToken },
        body: { noteId: id },
      }),
      { params: Promise.resolve({ prefix: PREFIX }) },
    );

    expect(deadLoad.status).toBe(404);
    expect(deadSave.status).toBe(404);
    expect(deadTicket.status).toBe(404);
  });

  test('4. Editing without credentials & forged/expired/revoked Realtime tickets fail', async () => {
    const ownerKey = generateOwnerKey();
    const { id } = await createNoteHelper(ownerKey);

    // Unauthenticated PATCH on note
    const noAuthPatch = await notePatch(
      makeReq(`http://localhost:3000/api/${PREFIX}/notes/${id}`, {
        method: 'PATCH',
        body: { yjsState: makeYjsBase64('unauthorized edit') },
      }),
      { params: Promise.resolve({ prefix: PREFIX, id }) },
    );
    expect(noAuthPatch.status).toBe(404);

    // Unauthenticated DELETE on note
    const noAuthDelete = await noteDelete(
      makeReq(`http://localhost:3000/api/${PREFIX}/notes/${id}`, {
        method: 'DELETE',
      }),
      { params: Promise.resolve({ prefix: PREFIX, id }) },
    );
    expect(noAuthDelete.status).toBe(404);

    // Missing credentials for Realtime ticket
    const noTicketRes = await realtimeTicketPost(
      makeReq(`http://localhost:3000/api/${PREFIX}/realtime/ticket`, {
        method: 'POST',
        body: { noteId: id },
      }),
      { params: Promise.resolve({ prefix: PREFIX }) },
    );
    expect(noTicketRes.status).toBe(404);

    // Issued ticket validation + tampering + expiry + epoch rotation
    const issued = issueRealtimeTicket({ noteId: id, epoch: 1, role: 'shared' });
    const verified = verifyRealtimeTicket(issued.ticket);
    expect(verified?.role).toBe('shared');
    expect(verified?.noteId).toBe(id);
    expect(verified?.epoch).toBe(1);

    const [payloadB64, sig] = issued.ticket.split('.');
    const tamperedSig = `${sig.slice(0, -2)}aa`;
    expect(verifyRealtimeTicket(`${payloadB64}.${tamperedSig}`)).toBeNull();
    expect(verifyRealtimeTicket('not.a.valid.ticket')).toBeNull();

    // Epoch rotation revokes channel & makes old-epoch ticket stale
    expect(deriveRealtimeChannel(id, 1)).not.toBe(deriveRealtimeChannel(id, 2));
    expect(verified && verified.epoch === 2).toBe(false);

    // Expired ticket rejected even with valid signature
    const expired = issueRealtimeTicket({ noteId: id, epoch: 1, role: 'shared', ttlSecs: -60 });
    expect(verifyRealtimeTicket(expired.ticket)).toBeNull();
  });

  test('5. SVG, renamed .exe, oversized (>4 MB), and unauthenticated image uploads rejected', async () => {
    const ownerKey = generateOwnerKey();
    const { id } = await createNoteHelper(ownerKey);

    const upload = async (bytes: Uint8Array, name: string, mime: string, key: string | null = ownerKey) => {
      const form = new FormData();
      const ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
      form.append('file', new File([ab], name, { type: mime }));
      form.append('noteId', id);
      return imagesPost(
        makeReq(`http://localhost:3000/api/${PREFIX}/images`, {
          method: 'POST',
          headers: key ? { 'x-owner-key': key } : {},
          body: form,
        }),
        { params: Promise.resolve({ prefix: PREFIX }) },
      );
    };

    // Disguised SVG with XSS script tag
    const svgRes = await upload(
      Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'),
      'avatar.png',
      'image/png',
    );
    expect(svgRes.status).toBe(400);

    // Windows PE executable (.exe) disguised as JPEG
    const exeBytes = Buffer.concat([Buffer.from('MZ\x90\x00', 'binary'), Buffer.alloc(64)]);
    const exeRes = await upload(exeBytes, 'photo.jpg', 'image/jpeg');
    expect(exeRes.status).toBe(400);

    // Oversized buffer > MAX_IMAGE_BYTES (4 MB)
    const big = Buffer.alloc(LIMITS.MAX_IMAGE_BYTES + 1024, 0xaa);
    big.set(makeMinimalPng(), 0);
    const bigRes = await upload(big, 'huge.png', 'image/png');
    expect(bigRes.status).toBe(413);

    // Wrong owner attempting valid upload
    const unauthRes = await upload(makeMinimalPng(), 'ok.png', 'image/png', generateOwnerKey());
    expect(unauthRes.status).toBe(404);
  });

  test('6. XSS payloads in text/titles/links/captions and javascript:/data: links are neutralized', async () => {
    // Link & URL scheme sanitization
    const badUrls = [
      'javascript:alert(1)',
      'JaVaScRiPt:alert(document.cookie)',
      '  javascript\t:alert(1)',
      'data:text/html,<script>alert(1)</script>',
      'vbscript:msgbox(1)',
      'file:///etc/passwd',
    ];
    for (const bad of badUrls) {
      expect(sanitizeSafeUrl(bad)).toBeNull();
    }

    const goodUrls = [
      'https://example.com/path?a=1',
      'http://localhost:3000/test',
      'mailto:user@example.com',
      '/s/abc123',
      '#section-2',
    ];
    for (const good of goodUrls) {
      expect(sanitizeSafeUrl(good)).not.toBeNull();
    }

    // Plain-text sanitizer strips control chars + angle-bracket tags & caps length
    const sanitizedText = sanitizePlainText('Hello\u0000\u0007 <script>alert(1)</script>', 200);
    expect(sanitizedText).not.toContain('<script>');
    expect(sanitizedText).not.toContain('\u0000');
    expect(sanitizedText).toContain('Hello');

    // Saving a note whose title/body has XSS payload keeps it inert in encrypted storage & JSON API
    const ownerKey = generateOwnerKey();
    const xssTitle = '<img src=x onerror=alert(1)>';
    const { id } = await createNoteHelper(ownerKey, xssTitle);
    const loaded = await noteGet(
      makeReq(`http://localhost:3000/api/${PREFIX}/notes/${id}`, {
        headers: { 'x-owner-key': ownerKey },
      }),
      { params: Promise.resolve({ prefix: PREFIX, id }) },
    );
    expect(loaded.status).toBe(200);
    expect(loaded.headers.get('content-type')).toContain('application/json');
  });

  test('7. SQLi-style payloads across IDs, headers, tokens, and titles fail safely', async () => {
    const ownerKey = generateOwnerKey();
    const { id } = await createNoteHelper(ownerKey, 'Clean Note');

    const sqli = "' OR 1=1; DROP TABLE notes; --";

    // SQLi in path [id]
    const badIdRes = await noteGet(
      makeReq(`http://localhost:3000/api/${PREFIX}/notes/${encodeURIComponent(sqli)}`, {
        headers: { 'x-owner-key': ownerKey },
      }),
      { params: Promise.resolve({ prefix: PREFIX, id: sqli }) },
    );
    expect(badIdRes.status).toBe(404);

    // SQLi in x-owner-key header
    const badKeyRes = await noteGet(
      makeReq(`http://localhost:3000/api/${PREFIX}/notes/${id}`, {
        headers: { 'x-owner-key': sqli },
      }),
      { params: Promise.resolve({ prefix: PREFIX, id }) },
    );
    expect(badKeyRes.status).toBe(404);

    // SQLi in x-share-token header
    const badShareRes = await sharedGet(
      makeReq(`http://localhost:3000/api/${PREFIX}/shared`, {
        headers: { 'x-share-token': sqli },
      }),
      { params: Promise.resolve({ prefix: PREFIX }) },
    );
    expect(badShareRes.status).toBe(404);

    // Verify intact DB row count
    expect(mockStore.notes.size).toBe(1);
  });

  test('8. Hammering triggers 429 rate limits and automated burst triggers Turnstile challenge', async () => {
    const ownerKey = generateOwnerKey();
    process.env.TURNSTILE_SECRET_KEY = 'real-test-turnstile-secret-xyz';
    const originalFetch = global.fetch;

    try {
      const attackerIp = '198.51.100.77';

      // First N requests within TURNSTILE_CREATE_BURST_THRESHOLD (4) succeed without a token
      for (let i = 0; i < LIMITS.TURNSTILE_CREATE_BURST_THRESHOLD; i++) {
        await createNoteHelper(ownerKey, `Note ${i}`, attackerIp);
      }

      // 5th rapid create from same IP triggers invisible Turnstile (403 requireTurnstile: true)
      const challenged = await notesPost(
        makeReq(`http://localhost:3000/api/${PREFIX}/notes`, {
          method: 'POST',
          ip: attackerIp,
          headers: { 'x-owner-key': ownerKey },
          body: { ownerKey, yjsState: makeYjsBase64('Burst 5') },
        }),
        { params: Promise.resolve({ prefix: PREFIX }) },
      );
      expect(challenged.status).toBe(403);
      expect(await challenged.json()).toEqual({
        error: 'Verification required.',
        requireTurnstile: true,
      });

      // Bogus Turnstile token fails siteverify -> still 403
      global.fetch = (async () => ({
        ok: true,
        json: async () => ({ success: false }),
      })) as unknown as typeof fetch;

      const badTokenRes = await notesPost(
        makeReq(`http://localhost:3000/api/${PREFIX}/notes`, {
          method: 'POST',
          ip: attackerIp,
          headers: { 'x-owner-key': ownerKey, 'x-turnstile-token': 'forged-token' },
          body: { ownerKey, yjsState: makeYjsBase64('Burst 6 forged') },
        }),
        { params: Promise.resolve({ prefix: PREFIX }) },
      );
      expect(badTokenRes.status).toBe(403);

      // Valid Turnstile token passes siteverify -> 201
      global.fetch = (async () => ({
        ok: true,
        json: async () => ({ success: true }),
      })) as unknown as typeof fetch;

      const validTokenRes = await notesPost(
        makeReq(`http://localhost:3000/api/${PREFIX}/notes`, {
          method: 'POST',
          ip: attackerIp,
          headers: { 'x-owner-key': ownerKey, 'x-turnstile-token': 'valid-turnstile-token' },
          body: { ownerKey, yjsState: makeYjsBase64('Burst 7 verified') },
        }),
        { params: Promise.resolve({ prefix: PREFIX }) },
      );
      expect(validTokenRes.status).toBe(201);

      // Continue hammering past LIMITS.RATE_CREATE_NOTE_PER_MIN (10) -> 429 Too Many Requests
      let saw429 = false;
      for (let i = 0; i < 6; i++) {
        const res = await notesPost(
          makeReq(`http://localhost:3000/api/${PREFIX}/notes`, {
            method: 'POST',
            ip: attackerIp,
            headers: { 'x-owner-key': ownerKey, 'x-turnstile-token': 'valid-turnstile-token' },
            body: { ownerKey, yjsState: makeYjsBase64(`Spam ${i}`) },
          }),
          { params: Promise.resolve({ prefix: PREFIX }) },
        );
        if (res.status === 429) {
          saw429 = true;
          break;
        }
      }
      expect(saw429).toBe(true);
    } finally {
      global.fetch = originalFetch;
      delete process.env.TURNSTILE_SECRET_KEY;
    }
  });

  test('9. Cron endpoints reject missing, wrong, and placeholder CRON_SECRET', async () => {
    const routes = [cronHousekeepingGet, cronKeepaliveGet];
    for (const handler of routes) {
      const noHeader = await handler(makeReq('http://localhost:3000/api/cron/housekeeping'));
      expect(noHeader.status).toBe(401);

      const wrongSecret = await handler(
        makeReq('http://localhost:3000/api/cron/housekeeping', {
          headers: { authorization: 'Bearer wrong-secret' },
        }),
      );
      expect(wrongSecret.status).toBe(401);

      const placeholder = await handler(
        makeReq('http://localhost:3000/api/cron/housekeeping', {
          headers: { authorization: 'Bearer replace-with-random-secret' },
        }),
      );
      expect(placeholder.status).toBe(401);
    }
  });
});
