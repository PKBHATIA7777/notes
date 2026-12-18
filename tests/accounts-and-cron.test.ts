// ============================================================
// tests/accounts-and-cron.test.ts
// Step 6 tests (Plan Step 6):
//   - Claiming anonymous notes attaches them to user & clears expiry
//   - Claiming refuses to steal another user's notes; other users' notes invisible
//   - Signed-in cross-device load/save works without ownerKey
//   - Saving shared notes to account list respects unshare
//   - Account deletion removes owned notes, storage files, and Auth user
//   - Expiry housekeeping deletes ONLY eligible expired anonymous notes + images
//   - Cron endpoints reject missing/wrong/placeholder CRON_SECRET
// ============================================================

import { NextRequest } from 'next/server';
import * as Y from 'yjs';
import { generateOwnerKey } from '../src/lib/crypto';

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

type MockUserNote = {
  user_id: string;
  note_id: string;
  added_at: string;
};

const mockStore = {
  notes: new Map<string, MockNote>(),
  versions: [] as Array<{ id: number; note_id: string; content_enc: string; key_version: number; created_at: string }>,
  images: new Map<string, MockImageRow>(),
  userNotes: [] as MockUserNote[],
  storage: new Map<string, Buffer>(),
  deletedAuthUsers: [] as string[],
};

function createQueryBuilder(table: string) {
  const filters: Array<(row: Record<string, unknown>) => boolean> = [];
  let mode: 'select' | 'insert' | 'upsert' | 'update' | 'delete' = 'select';
  let payload: Record<string, unknown> = {};
  let headOnly = false;
  let wantCount = false;

  const getRows = (): Record<string, unknown>[] => {
    if (table === 'notes') return Array.from(mockStore.notes.values());
    if (table === 'note_versions') return mockStore.versions;
    if (table === 'note_images') return Array.from(mockStore.images.values());
    if (table === 'user_notes') return mockStore.userNotes;
    return [];
  };

  const execute = async () => {
    const matching = getRows().filter((r) => filters.every((fn) => fn(r)));

    if (mode === 'insert' || mode === 'upsert') {
      if (table === 'notes') {
        const row = {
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
          ...payload,
        } as MockNote;
        mockStore.notes.set(row.id, row);
      } else if (table === 'user_notes') {
        const entry = {
          added_at: new Date().toISOString(),
          ...(payload as { user_id: string; note_id: string }),
        };
        const exists = mockStore.userNotes.some(
          (u) => u.user_id === entry.user_id && u.note_id === entry.note_id,
        );
        if (!exists) mockStore.userNotes.push(entry);
      } else if (table === 'note_versions') {
        mockStore.versions.push({
          id: mockStore.versions.length + 1,
          created_at: new Date().toISOString(),
          ...(payload as { note_id: string; content_enc: string; key_version: number }),
        });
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
          const noteId = r.id as string;
          mockStore.notes.delete(noteId);
          for (const [imgId, img] of mockStore.images.entries()) {
            if (img.note_id === noteId) mockStore.images.delete(imgId);
          }
          mockStore.versions = mockStore.versions.filter((v) => v.note_id !== noteId);
          mockStore.userNotes = mockStore.userNotes.filter((u) => u.note_id !== noteId);
        }
      } else if (table === 'note_images') {
        for (const r of matching) {
          mockStore.images.delete(r.id as string);
        }
      } else if (table === 'user_notes') {
        const toRemove = new Set(matching.map((r) => `${r.user_id}:${r.note_id}`));
        mockStore.userNotes = mockStore.userNotes.filter(
          (u) => !toRemove.has(`${u.user_id}:${u.note_id}`),
        );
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
    upsert(obj: Record<string, unknown>) { mode = 'upsert'; payload = obj; return builder; },
    update(obj: Record<string, unknown>) { mode = 'update'; payload = obj; return builder; },
    delete() { mode = 'delete'; return builder; },
    eq(col: string, val: unknown) { filters.push((r) => r[col] === val); return builder; },
    in(col: string, vals: unknown[]) { filters.push((r) => vals.includes(r[col])); return builder; },
    is(col: string, val: unknown) { filters.push((r) => r[col] === val); return builder; },
    not(col: string, op: string, val: unknown) {
      if (op === 'is' && val === null) {
        filters.push((r) => r[col] !== null && r[col] !== undefined);
      }
      return builder;
    },
    lte(col: string, val: string) {
      filters.push((r) => typeof r[col] === 'string' && (r[col] as string) <= val);
      return builder;
    },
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

const TOKEN_USERS: Record<string, { id: string; email: string }> = {
  'token-user-a': { id: '11111111-1111-4111-8111-111111111111', email: 'a@example.com' },
  'token-user-b': { id: '22222222-2222-4222-8222-222222222222', email: 'b@example.com' },
};

const mockDb = {
  from: (table: string) => createQueryBuilder(table),
  channel: () => ({ httpSend: async () => ({ success: true }) }),
  removeChannel: async () => 'ok',
  auth: {
    getUser: async (token: string) => {
      const u = TOKEN_USERS[token];
      if (!u) return { data: { user: null }, error: new Error('Invalid token') };
      return { data: { user: u }, error: null };
    },
    admin: {
      deleteUser: async (uid: string) => {
        mockStore.deletedAuthUsers.push(uid);
        return { data: {}, error: null };
      },
    },
  },
  storage: {
    from: () => ({
      remove: async (paths: string[]) => {
        for (const p of paths) mockStore.storage.delete(p);
        return { data: [], error: null };
      },
    }),
  },
};

jest.mock('../src/lib/db', () => ({
  getDb: () => mockDb,
}));

jest.mock('../src/lib/ratelimit', () => ({
  rateLimit: async () => ({ allowed: true, remaining: 99, resetAfterSecs: 60 }),
  LIMITS_RL: {
    createNote: { requests: 10, windowSecs: 60 },
    saveNote: { requests: 60, windowSecs: 60 },
    readNote: { requests: 120, windowSecs: 60 },
    deleteNote: { requests: 20, windowSecs: 60 },
    listNotes: { requests: 30, windowSecs: 60 },
    shareNote: { requests: 10, windowSecs: 60 },
    verifyOwner: { requests: 20, windowSecs: 60 },
    reportAbuse: { requests: 5, windowSecs: 60 },
    realtimeTicket: { requests: 30, windowSecs: 60 },
    versions: { requests: 30, windowSecs: 60 },
    uploadImage: { requests: 20, windowSecs: 60 },
    readImage: { requests: 120, windowSecs: 60 },
    deleteImage: { requests: 30, windowSecs: 60 },
    accountAction: { requests: 30, windowSecs: 60 },
  },
}));

import { POST as notesPost } from '../src/app/api/[prefix]/notes/route';
import { GET as noteGet, DELETE as noteDelete } from '../src/app/api/[prefix]/notes/[id]/route';
import { POST as sharePost, DELETE as shareDelete } from '../src/app/api/[prefix]/notes/[id]/share/route';
import { POST as claimPost } from '../src/app/api/[prefix]/account/claim/route';
import { GET as accountNotesGet } from '../src/app/api/[prefix]/account/notes/route';
import { POST as saveSharedPost } from '../src/app/api/[prefix]/account/saved-shared/route';
import { DELETE as accountDelete } from '../src/app/api/[prefix]/account/route';
import { GET as cronHousekeepingGet } from '../src/app/api/cron/housekeeping/route';
import { GET as cronKeepaliveGet } from '../src/app/api/cron/keepalive/route';

const PREFIX = 'xn7q';
const CRON_SECRET = 'super-secret-cron-token-for-tests-12345';

function makeReq(url: string, init: { method?: string; headers?: Record<string, string>; body?: unknown } = {}) {
  return new NextRequest(new URL(url, 'http://localhost:3000'), {
    method: init.method ?? 'GET',
    headers: {
      'content-type': 'application/json',
      ...(init.headers ?? {}),
    },
    ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
  });
}

beforeAll(() => {
  process.env.API_PREFIX = PREFIX;
  process.env.CONTENT_ENCRYPTION_KEY = 'a'.repeat(64);
  process.env.CONTENT_KEY_VERSION = '1';
  process.env.SHARE_TOKEN_HMAC_SECRET = 'c'.repeat(64);
  process.env.CRON_SECRET = CRON_SECRET;
});

beforeEach(() => {
  process.env.CRON_SECRET = CRON_SECRET;
  mockStore.notes.clear();
  mockStore.versions = [];
  mockStore.images.clear();
  mockStore.userNotes = [];
  mockStore.storage.clear();
  mockStore.deletedAuthUsers = [];
});

async function createAnonNote(text = 'Hello') {
  const ownerKey = generateOwnerKey();
  const doc = new Y.Doc();
  const p = new Y.XmlElement('paragraph');
  p.insert(0, [new Y.XmlText(text)]);
  doc.getXmlFragment('default').insert(0, [p]);

  const res = await notesPost(
    makeReq(`http://localhost:3000/api/${PREFIX}/notes`, {
      method: 'POST',
      body: { ownerKey, yjsState: Buffer.from(Y.encodeStateAsUpdate(doc)).toString('base64') },
    }),
    { params: Promise.resolve({ prefix: PREFIX }) },
  );
  const { id } = await res.json();
  return { id: id as string, ownerKey };
}

// ============================================================
// 1. Claiming notes & account isolation
// ============================================================

describe('Google account claiming & cross-device sync', () => {
  it('claims anonymous notes, clears expires_at, and keeps other users notes invisible', async () => {
    const noteA = await createAnonNote('User A note');
    const noteB = await createAnonNote('User B note');

    // Before claim: noteA has an expiry date
    expect(mockStore.notes.get(noteA.id)?.expires_at).not.toBeNull();

    // Unauthenticated claim fails with 401
    const unauthClaim = await claimPost(
      makeReq(`http://localhost:3000/api/${PREFIX}/account/claim`, {
        method: 'POST',
        body: { items: [{ id: noteA.id, ownerKey: noteA.ownerKey }] },
      }),
      { params: Promise.resolve({ prefix: PREFIX }) },
    );
    expect(unauthClaim.status).toBe(401);

    // User A claims noteA (and tries invalid key for noteB, which must be ignored)
    const claimRes = await claimPost(
      makeReq(`http://localhost:3000/api/${PREFIX}/account/claim`, {
        method: 'POST',
        headers: { authorization: 'Bearer token-user-a' },
        body: {
          items: [
            { id: noteA.id, ownerKey: noteA.ownerKey },
            { id: noteB.id, ownerKey: generateOwnerKey() },
          ],
        },
      }),
      { params: Promise.resolve({ prefix: PREFIX }) },
    );
    expect(claimRes.status).toBe(200);
    const claimBody = await claimRes.json();
    expect(claimBody.claimedIds).toEqual([noteA.id]);

    // noteA now belongs to User A and no longer expires
    expect(mockStore.notes.get(noteA.id)?.owner_user_id).toBe(TOKEN_USERS['token-user-a'].id);
    expect(mockStore.notes.get(noteA.id)?.expires_at).toBeNull();

    // User A can load noteA on Phone B WITHOUT ownerKey
    const phoneBLoad = await noteGet(
      makeReq(`http://localhost:3000/api/${PREFIX}/notes/${noteA.id}`, {
        headers: { authorization: 'Bearer token-user-a' },
      }),
      { params: Promise.resolve({ prefix: PREFIX, id: noteA.id }) },
    );
    expect(phoneBLoad.status).toBe(200);

    // User B lists their account notes → noteA is invisible
    const userBList = await accountNotesGet(
      makeReq(`http://localhost:3000/api/${PREFIX}/account/notes`, {
        headers: { authorization: 'Bearer token-user-b' },
      }),
      { params: Promise.resolve({ prefix: PREFIX }) },
    );
    expect(userBList.status).toBe(200);
    const userBBody = await userBList.json();
    expect(userBBody.notes).toEqual([]);

    // User B cannot steal noteA even if they obtain noteA's old ownerKey
    const stealAttempt = await claimPost(
      makeReq(`http://localhost:3000/api/${PREFIX}/account/claim`, {
        method: 'POST',
        headers: { authorization: 'Bearer token-user-b' },
        body: { items: [{ id: noteA.id, ownerKey: noteA.ownerKey }] },
      }),
      { params: Promise.resolve({ prefix: PREFIX }) },
    );
    expect((await stealAttempt.json()).claimedIds).toEqual([]);
    expect(mockStore.notes.get(noteA.id)?.owner_user_id).toBe(TOKEN_USERS['token-user-a'].id);
  });

  it('saving a shared note to account list works and disappears when unshared', async () => {
    const noteA = await createAnonNote('Shared doc');
    await claimPost(
      makeReq(`http://localhost:3000/api/${PREFIX}/account/claim`, {
        method: 'POST',
        headers: { authorization: 'Bearer token-user-a' },
        body: { items: [{ id: noteA.id, ownerKey: noteA.ownerKey }] },
      }),
      { params: Promise.resolve({ prefix: PREFIX }) },
    );

    const shareRes = await sharePost(
      makeReq(`http://localhost:3000/api/${PREFIX}/notes/${noteA.id}/share`, {
        method: 'POST',
        headers: { authorization: 'Bearer token-user-a' },
      }),
      { params: Promise.resolve({ prefix: PREFIX, id: noteA.id }) },
    );
    const { shareToken } = await shareRes.json();

    // User B saves the shared note to their account
    const saveRes = await saveSharedPost(
      makeReq(`http://localhost:3000/api/${PREFIX}/account/saved-shared`, {
        method: 'POST',
        headers: {
          authorization: 'Bearer token-user-b',
          'x-share-token': shareToken,
        },
        body: { noteId: noteA.id },
      }),
      { params: Promise.resolve({ prefix: PREFIX }) },
    );
    expect(saveRes.status).toBe(200);

    // Appears in User B's synced sidebar & can be opened as 'shared' role
    const bNotes1 = await (
      await accountNotesGet(
        makeReq(`http://localhost:3000/api/${PREFIX}/account/notes`, {
          headers: { authorization: 'Bearer token-user-b' },
        }),
        { params: Promise.resolve({ prefix: PREFIX }) },
      )
    ).json();
    expect(bNotes1.savedSharedNotes).toHaveLength(1);

    const bOpen = await noteGet(
      makeReq(`http://localhost:3000/api/${PREFIX}/notes/${noteA.id}`, {
        headers: { authorization: 'Bearer token-user-b' },
      }),
      { params: Promise.resolve({ prefix: PREFIX, id: noteA.id }) },
    );
    expect(bOpen.status).toBe(200);
    expect((await bOpen.json()).role).toBe('shared');

    // User B CANNOT delete User A's note
    const bDel = await noteDelete(
      makeReq(`http://localhost:3000/api/${PREFIX}/notes/${noteA.id}`, {
        method: 'DELETE',
        headers: { authorization: 'Bearer token-user-b' },
      }),
      { params: Promise.resolve({ prefix: PREFIX, id: noteA.id }) },
    );
    expect(bDel.status).toBe(404);

    // Owner A unshares → immediately hidden from User B and returns 404
    await shareDelete(
      makeReq(`http://localhost:3000/api/${PREFIX}/notes/${noteA.id}/share`, {
        method: 'DELETE',
        headers: { authorization: 'Bearer token-user-a' },
      }),
      { params: Promise.resolve({ prefix: PREFIX, id: noteA.id }) },
    );

    const bNotes2 = await (
      await accountNotesGet(
        makeReq(`http://localhost:3000/api/${PREFIX}/account/notes`, {
          headers: { authorization: 'Bearer token-user-b' },
        }),
        { params: Promise.resolve({ prefix: PREFIX }) },
      )
    ).json();
    expect(bNotes2.savedSharedNotes).toHaveLength(0);

    const bOpenAfterUnshare = await noteGet(
      makeReq(`http://localhost:3000/api/${PREFIX}/notes/${noteA.id}`, {
        headers: { authorization: 'Bearer token-user-b' },
      }),
      { params: Promise.resolve({ prefix: PREFIX, id: noteA.id }) },
    );
    expect(bOpenAfterUnshare.status).toBe(404);
  });

  it('account deletion removes owned notes, stored images, and auth user', async () => {
    const noteA = await createAnonNote('Will be deleted');
    await claimPost(
      makeReq(`http://localhost:3000/api/${PREFIX}/account/claim`, {
        method: 'POST',
        headers: { authorization: 'Bearer token-user-a' },
        body: { items: [{ id: noteA.id, ownerKey: noteA.ownerKey }] },
      }),
      { params: Promise.resolve({ prefix: PREFIX }) },
    );

    mockStore.images.set('img-1', {
      id: 'img-1',
      note_id: noteA.id,
      storage_path: `${noteA.id}/file.jpg`,
      size_bytes: 100,
      mime: 'image/jpeg',
      created_at: new Date().toISOString(),
    });
    mockStore.storage.set(`${noteA.id}/file.jpg`, Buffer.from('jpg'));

    const delRes = await accountDelete(
      makeReq(`http://localhost:3000/api/${PREFIX}/account`, {
        method: 'DELETE',
        headers: { authorization: 'Bearer token-user-a' },
      }),
      { params: Promise.resolve({ prefix: PREFIX }) },
    );
    expect(delRes.status).toBe(200);
    expect(mockStore.notes.has(noteA.id)).toBe(false);
    expect(mockStore.storage.size).toBe(0);
    expect(mockStore.deletedAuthUsers).toEqual([TOKEN_USERS['token-user-a'].id]);
  });
});

// ============================================================
// 2. Cron authentication & expiry housekeeping
// ============================================================

describe('cron secret protection & expiry housekeeping', () => {
  it('cron endpoints reject requests without or with wrong/placeholder secret', async () => {
    const noAuth = await cronHousekeepingGet(makeReq('http://localhost:3000/api/cron/housekeeping'));
    const wrongAuth = await cronHousekeepingGet(
      makeReq('http://localhost:3000/api/cron/housekeeping', {
        headers: { authorization: 'Bearer wrong-secret' },
      }),
    );
    const keepaliveNoAuth = await cronKeepaliveGet(makeReq('http://localhost:3000/api/cron/keepalive'));

    expect(noAuth.status).toBe(401);
    expect(wrongAuth.status).toBe(401);
    expect(keepaliveNoAuth.status).toBe(401);

    // Placeholder CRON_SECRET must also be rejected
    process.env.CRON_SECRET = 'replace-with-random-secret';
    const placeholderAuth = await cronHousekeepingGet(
      makeReq('http://localhost:3000/api/cron/housekeeping', {
        headers: { authorization: 'Bearer replace-with-random-secret' },
      }),
    );
    expect(placeholderAuth.status).toBe(401);
  });

  it('housekeeping deletes ONLY expired anonymous notes and their images/versions, keeping signed-in & active notes', async () => {
    const expiredAnon = await createAnonNote('Expired anon');
    const activeAnon = await createAnonNote('Active anon');
    const signedIn = await createAnonNote('Signed in permanent');

    // Claim signedIn note
    await claimPost(
      makeReq(`http://localhost:3000/api/${PREFIX}/account/claim`, {
        method: 'POST',
        headers: { authorization: 'Bearer token-user-a' },
        body: { items: [{ id: signedIn.id, ownerKey: signedIn.ownerKey }] },
      }),
      { params: Promise.resolve({ prefix: PREFIX }) },
    );

    const pastIso = new Date(Date.now() - 86_400_000).toISOString();
    mockStore.notes.get(expiredAnon.id)!.expires_at = pastIso;

    // Seed an image + version on the expired anon note
    mockStore.images.set('img-exp', {
      id: 'img-exp',
      note_id: expiredAnon.id,
      storage_path: `${expiredAnon.id}/old.jpg`,
      size_bytes: 500,
      mime: 'image/jpeg',
      created_at: pastIso,
    });
    mockStore.storage.set(`${expiredAnon.id}/old.jpg`, Buffer.from('img'));
    mockStore.versions.push({
      id: 1,
      note_id: expiredAnon.id,
      content_enc: '\\x00',
      key_version: 1,
      created_at: pastIso,
    });

    // Run housekeeping cron with valid secret
    const res = await cronHousekeepingGet(
      makeReq('http://localhost:3000/api/cron/housekeeping', {
        headers: { authorization: `Bearer ${CRON_SECRET}` },
      }),
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.deletedExpiredNotes).toBe(1);

    // Expired anon note + its storage image + version are gone
    expect(mockStore.notes.has(expiredAnon.id)).toBe(false);
    expect(mockStore.storage.has(`${expiredAnon.id}/old.jpg`)).toBe(false);
    expect(mockStore.versions).toHaveLength(0);

    // Active anonymous note and signed-in note survived
    expect(mockStore.notes.has(activeAnon.id)).toBe(true);
    expect(mockStore.notes.has(signedIn.id)).toBe(true);

    // Keepalive succeeds with valid secret
    const kaRes = await cronKeepaliveGet(
      makeReq('http://localhost:3000/api/cron/keepalive', {
        headers: { authorization: `Bearer ${CRON_SECRET}` },
      }),
    );
    expect(kaRes.status).toBe(200);
    expect(await kaRes.json()).toEqual({ ok: true });
  });
});
