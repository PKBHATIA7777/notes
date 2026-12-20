// ============================================================
// tests/sharing.test.ts
// Step 3 security & access-control tests (Plan Step 3):
//   - Visitor with a share link cannot delete or unshare
//   - Old token after unshare gets identical generic 404
//   - Re-sharing generates a new token; old token stays dead
//   - Private notes are unreachable without the owner key
//   - Abuse reporting works on shared notes and 404s when unshared
//   - BYTEA + AES-256-GCM roundtrip
// ============================================================

import { NextRequest } from 'next/server';
import * as Y from 'yjs';
import {
  generateOwnerKey,
  generateShareToken,
  hashOwnerKey,
  hmacShareToken,
  encryptContent,
  decryptContent,
} from '../src/lib/crypto';
import { encodeBytea, decodeBytea } from '../src/lib/note-utils';
import { canEditNote, canManageNote } from '../src/lib/access';

// ---- In-memory mock DB + rate-limiter ----------------------

type MockNote = {
  id: string;
  owner_key_hash: string | null;
  owner_user_id: string | null;
  title: string;
  content_enc: string | null;
  key_version: number;
  share_token_hmac: string | null;
  is_shared: boolean;
  created_at: string;
  updated_at: string;
  last_activity_at: string;
  expires_at: string | null;
};

const mockStore = {
  notes: new Map<string, MockNote>(),
  versions: [] as Array<{ id: number; note_id: string; content_enc: string; key_version: number; created_at: string }>,
  reports: [] as Array<{ id: number; note_id: string; reason: string; created_at: string }>,
};

function createQueryBuilder(table: string) {
  const filters: Array<(row: Record<string, unknown>) => boolean> = [];
  let mode: 'select' | 'insert' | 'update' | 'delete' = 'select';
  let payload: Record<string, unknown> = {};
  let headOnly = false;
  let wantCount = false;

  const getRows = (): Record<string, unknown>[] => {
    if (table === 'notes') return Array.from(mockStore.notes.values());
    if (table === 'note_versions') return mockStore.versions;
    if (table === 'reports') return mockStore.reports;
    return [];
  };

  const execute = async () => {
    const matching = getRows().filter((r) => filters.every((fn) => fn(r)));

    if (mode === 'insert') {
      if (table === 'notes') {
        const row = {
          owner_user_id: null,
          title: '',
          content_enc: null,
          key_version: 1,
          share_token_hmac: null,
          is_shared: false,
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
          last_activity_at: new Date().toISOString(),
          expires_at: null,
          ...payload,
        } as MockNote;
        mockStore.notes.set(row.id, row);
      } else if (table === 'note_versions') {
        mockStore.versions.push({
          id: mockStore.versions.length + 1,
          created_at: new Date().toISOString(),
          ...(payload as { note_id: string; content_enc: string; key_version: number }),
        });
      } else if (table === 'reports') {
        mockStore.reports.push({
          id: mockStore.reports.length + 1,
          created_at: new Date().toISOString(),
          ...(payload as { note_id: string; reason: string }),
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
          mockStore.notes.delete(r.id as string);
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
    insert(obj: Record<string, unknown>) {
      mode = 'insert';
      payload = obj;
      return builder;
    },
    update(obj: Record<string, unknown>) {
      mode = 'update';
      payload = obj;
      return builder;
    },
    delete() {
      mode = 'delete';
      return builder;
    },
    eq(col: string, val: unknown) {
      filters.push((r) => r[col] === val);
      return builder;
    },
    in(col: string, vals: unknown[]) {
      filters.push((r) => vals.includes(r[col]));
      return builder;
    },
    order() {
      return builder;
    },
    limit() {
      return builder;
    },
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

jest.mock('../src/lib/db', () => ({
  getDb: () => ({
    from: (table: string) => createQueryBuilder(table),
  }),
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
  },
}));

// Import route handlers AFTER mocks are registered
import { POST as notesPost } from '../src/app/api/[prefix]/notes/route';
import {
  GET as noteGet,
  PATCH as notePatch,
  DELETE as noteDelete,
} from '../src/app/api/[prefix]/notes/[id]/route';
import {
  POST as sharePost,
  DELETE as shareDelete,
} from '../src/app/api/[prefix]/notes/[id]/share/route';
import { POST as ownerVerifyPost } from '../src/app/api/[prefix]/notes/owner/route';
import { GET as sharedGet, PATCH as sharedPatch } from '../src/app/api/[prefix]/shared/route';
import { POST as reportPost } from '../src/app/api/[prefix]/shared/report/route';

const PREFIX = 'xn7q';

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
});

beforeEach(() => {
  mockStore.notes.clear();
  mockStore.versions.length = 0;
  mockStore.reports.length = 0;
});

// ============================================================
// Tests
// ============================================================

describe('permission matrix helpers', () => {
  it('allows owner and shared visitor to edit, but only owner to manage', () => {
    expect(canEditNote('owner')).toBe(true);
    expect(canEditNote('shared')).toBe(true);
    expect(canEditNote('none')).toBe(false);

    expect(canManageNote('owner')).toBe(true);
    expect(canManageNote('shared')).toBe(false);
    expect(canManageNote('none')).toBe(false);
  });
});

describe('BYTEA + encryption roundtrip', () => {
  it('encodes/decodes encrypted content through Postgres hex format', async () => {
    const plain = new Uint8Array([1, 2, 3, 42, 99]);
    const enc = await encryptContent(plain, 1);
    const hex = encodeBytea(enc);
    expect(hex.startsWith('\\x')).toBe(true);
    const dec = await decryptContent(decodeBytea(hex), 1);
    expect(dec).toEqual(plain);
  });
});

describe('sharing & access control routes', () => {
  async function createTestNote() {
    const ownerKey = generateOwnerKey();
    const doc = new Y.Doc();
    const p = new Y.XmlElement('paragraph');
    p.insert(0, [new Y.XmlText('Initial')]);
    doc.getXmlFragment('default').insert(0, [p]);
    const initialYjs = Buffer.from(Y.encodeStateAsUpdate(doc)).toString('base64');
    doc.destroy();
    const res = await notesPost(
      makeReq(`http://localhost:3000/api/${PREFIX}/notes`, {
        method: 'POST',
        body: { ownerKey, yjsState: initialYjs },
      }),
      { params: Promise.resolve({ prefix: PREFIX }) },
    );
    expect(res.status).toBe(201);
    const { id } = await res.json();
    return { id: id as string, ownerKey, initialYjs };
  }

  it('private notes are unreachable without the valid owner key (identical 404)', async () => {
    const { id } = await createTestNote();
    const wrongKey = generateOwnerKey();
    const fakeId = 'A'.repeat(22);

    const noKeyRes = await noteGet(
      makeReq(`http://localhost:3000/api/${PREFIX}/notes/${id}`),
      { params: Promise.resolve({ prefix: PREFIX, id }) },
    );
    const wrongKeyRes = await noteGet(
      makeReq(`http://localhost:3000/api/${PREFIX}/notes/${id}`, {
        headers: { 'x-owner-key': wrongKey },
      }),
      { params: Promise.resolve({ prefix: PREFIX, id }) },
    );
    const missingIdRes = await noteGet(
      makeReq(`http://localhost:3000/api/${PREFIX}/notes/${fakeId}`, {
        headers: { 'x-owner-key': wrongKey },
      }),
      { params: Promise.resolve({ prefix: PREFIX, id: fakeId }) },
    );

    expect(noKeyRes.status).toBe(404);
    expect(wrongKeyRes.status).toBe(404);
    expect(missingIdRes.status).toBe(404);

    expect(await noKeyRes.json()).toEqual({ error: 'Not found.' });
    expect(await wrongKeyRes.json()).toEqual({ error: 'Not found.' });
    expect(await missingIdRes.json()).toEqual({ error: 'Not found.' });
  });

  it('DB never stores plaintext owner key or plaintext share token', async () => {
    const { id, ownerKey } = await createTestNote();
    const shareRes = await sharePost(
      makeReq(`http://localhost:3000/api/${PREFIX}/notes/${id}/share`, {
        method: 'POST',
        headers: { 'x-owner-key': ownerKey },
      }),
      { params: Promise.resolve({ prefix: PREFIX, id }) },
    );
    const { shareToken } = await shareRes.json();
    const row = mockStore.notes.get(id)!;

    expect(row.owner_key_hash).toBe(hashOwnerKey(ownerKey));
    expect(row.owner_key_hash).not.toBe(ownerKey);
    expect(row.share_token_hmac).toBe(hmacShareToken(shareToken));
    expect(row.share_token_hmac).not.toBe(shareToken);
  });

  it('a visitor with a share link can view and edit, but CANNOT delete or unshare', async () => {
    const { id, ownerKey } = await createTestNote();

    // Owner enables sharing
    const shareRes = await sharePost(
      makeReq(`http://localhost:3000/api/${PREFIX}/notes/${id}/share`, {
        method: 'POST',
        headers: { 'x-owner-key': ownerKey },
      }),
      { params: Promise.resolve({ prefix: PREFIX, id }) },
    );
    expect(shareRes.status).toBe(200);
    const { shareToken } = await shareRes.json();

    // Visitor loads shared note
    const loadRes = await sharedGet(
      makeReq(`http://localhost:3000/api/${PREFIX}/shared`, {
        headers: { 'x-share-token': shareToken },
      }),
      { params: Promise.resolve({ prefix: PREFIX }) },
    );
    expect(loadRes.status).toBe(200);

    // Visitor edits shared note
    const editDoc = new Y.Doc();
    const editP = new Y.XmlElement('paragraph');
    editP.insert(0, [new Y.XmlText('Visitor edit')]);
    editDoc.getXmlFragment('default').insert(0, [editP]);
    const updatedB64 = Buffer.from(Y.encodeStateAsUpdate(editDoc)).toString('base64');
    editDoc.destroy();
    const patchRes = await sharedPatch(
      makeReq(`http://localhost:3000/api/${PREFIX}/shared`, {
        method: 'PATCH',
        headers: { 'x-share-token': shareToken },
        body: { yjsState: updatedB64 },
      }),
      { params: Promise.resolve({ prefix: PREFIX }) },
    );
    expect(patchRes.status).toBe(200);
    // Version snapshot was kept before overwrite
    expect(mockStore.versions.length).toBe(1);

    // Visitor attempts to DELETE the note using shareToken in x-owner-key or x-share-token
    const delWithShareHeader = await noteDelete(
      makeReq(`http://localhost:3000/api/${PREFIX}/notes/${id}`, {
        method: 'DELETE',
        headers: { 'x-share-token': shareToken },
      }),
      { params: Promise.resolve({ prefix: PREFIX, id }) },
    );
    const delWithTokenAsOwnerKey = await noteDelete(
      makeReq(`http://localhost:3000/api/${PREFIX}/notes/${id}`, {
        method: 'DELETE',
        headers: { 'x-owner-key': shareToken },
      }),
      { params: Promise.resolve({ prefix: PREFIX, id }) },
    );
    expect(delWithShareHeader.status).toBe(404);
    expect(delWithTokenAsOwnerKey.status).toBe(404);

    // Visitor attempts to UNSHARE the note
    const unshareAsVisitor = await shareDelete(
      makeReq(`http://localhost:3000/api/${PREFIX}/notes/${id}/share`, {
        method: 'DELETE',
        headers: { 'x-share-token': shareToken },
      }),
      { params: Promise.resolve({ prefix: PREFIX, id }) },
    );
    expect(unshareAsVisitor.status).toBe(404);

    // Note still exists and is still shared
    expect(mockStore.notes.get(id)?.is_shared).toBe(true);
  });

  it('unsharing permanently kills the old token (returns generic 404); re-sharing creates a new one', async () => {
    const { id, ownerKey } = await createTestNote();

    // Share 1
    const share1 = await sharePost(
      makeReq(`http://localhost:3000/api/${PREFIX}/notes/${id}/share`, {
        method: 'POST',
        headers: { 'x-owner-key': ownerKey },
      }),
      { params: Promise.resolve({ prefix: PREFIX, id }) },
    );
    const { shareToken: token1 } = await share1.json();

    // Owner unshares
    const unshareRes = await shareDelete(
      makeReq(`http://localhost:3000/api/${PREFIX}/notes/${id}/share`, {
        method: 'DELETE',
        headers: { 'x-owner-key': ownerKey },
      }),
      { params: Promise.resolve({ prefix: PREFIX, id }) },
    );
    expect(unshareRes.status).toBe(200);

    // Old token gets generic 404 on both GET and PATCH
    const deadGet = await sharedGet(
      makeReq(`http://localhost:3000/api/${PREFIX}/shared`, {
        headers: { 'x-share-token': token1 },
      }),
      { params: Promise.resolve({ prefix: PREFIX }) },
    );
    const deadPatch = await sharedPatch(
      makeReq(`http://localhost:3000/api/${PREFIX}/shared`, {
        method: 'PATCH',
        headers: { 'x-share-token': token1 },
        body: { yjsState: 'AAAA' },
      }),
      { params: Promise.resolve({ prefix: PREFIX }) },
    );
    const neverExistedToken = generateShareToken();
    const neverExistedGet = await sharedGet(
      makeReq(`http://localhost:3000/api/${PREFIX}/shared`, {
        headers: { 'x-share-token': neverExistedToken },
      }),
      { params: Promise.resolve({ prefix: PREFIX }) },
    );

    expect(deadGet.status).toBe(404);
    expect(deadPatch.status).toBe(404);
    expect(neverExistedGet.status).toBe(404);
    expect(await deadGet.json()).toEqual(await neverExistedGet.json());

    // Share 2 produces a brand-new token; token1 remains dead
    const share2 = await sharePost(
      makeReq(`http://localhost:3000/api/${PREFIX}/notes/${id}/share`, {
        method: 'POST',
        headers: { 'x-owner-key': ownerKey },
      }),
      { params: Promise.resolve({ prefix: PREFIX, id }) },
    );
    const { shareToken: token2 } = await share2.json();
    expect(token2).not.toBe(token1);

    const token1StillDead = await sharedGet(
      makeReq(`http://localhost:3000/api/${PREFIX}/shared`, {
        headers: { 'x-share-token': token1 },
      }),
      { params: Promise.resolve({ prefix: PREFIX }) },
    );
    const token2Works = await sharedGet(
      makeReq(`http://localhost:3000/api/${PREFIX}/shared`, {
        headers: { 'x-share-token': token2 },
      }),
      { params: Promise.resolve({ prefix: PREFIX }) },
    );
    expect(token1StillDead.status).toBe(404);
    expect(token2Works.status).toBe(200);
  });

  it('owner verification (/o#<ownerKey>) succeeds with valid key and 404s on wrong key', async () => {
    const { id, ownerKey } = await createTestNote();

    const okRes = await ownerVerifyPost(
      makeReq(`http://localhost:3000/api/${PREFIX}/notes/owner`, {
        method: 'POST',
        headers: { 'x-owner-key': ownerKey },
      }),
      { params: Promise.resolve({ prefix: PREFIX }) },
    );
    expect(okRes.status).toBe(200);
    const okBody = await okRes.json();
    expect(okBody.id).toBe(id);

    const badRes = await ownerVerifyPost(
      makeReq(`http://localhost:3000/api/${PREFIX}/notes/owner`, {
        method: 'POST',
        headers: { 'x-owner-key': generateOwnerKey() },
      }),
      { params: Promise.resolve({ prefix: PREFIX }) },
    );
    expect(badRes.status).toBe(404);
  });

  it('abuse reporting succeeds for shared notes and 404s when unshared', async () => {
    const { id, ownerKey } = await createTestNote();
    const shareRes = await sharePost(
      makeReq(`http://localhost:3000/api/${PREFIX}/notes/${id}/share`, {
        method: 'POST',
        headers: { 'x-owner-key': ownerKey },
      }),
      { params: Promise.resolve({ prefix: PREFIX, id }) },
    );
    const { shareToken } = await shareRes.json();

    const reportOk = await reportPost(
      makeReq(`http://localhost:3000/api/${PREFIX}/shared/report`, {
        method: 'POST',
        headers: { 'x-share-token': shareToken },
        body: { reason: 'Spam link inside note' },
      }),
      { params: Promise.resolve({ prefix: PREFIX }) },
    );
    expect(reportOk.status).toBe(200);
    expect(mockStore.reports).toHaveLength(1);
    expect(mockStore.reports[0].note_id).toBe(id);

    // Unshare and verify reporting with old token returns 404
    await shareDelete(
      makeReq(`http://localhost:3000/api/${PREFIX}/notes/${id}/share`, {
        method: 'DELETE',
        headers: { 'x-owner-key': ownerKey },
      }),
      { params: Promise.resolve({ prefix: PREFIX, id }) },
    );
    const reportDead = await reportPost(
      makeReq(`http://localhost:3000/api/${PREFIX}/shared/report`, {
        method: 'POST',
        headers: { 'x-share-token': shareToken },
        body: { reason: 'Still trying' },
      }),
      { params: Promise.resolve({ prefix: PREFIX }) },
    );
    expect(reportDead.status).toBe(404);
  });

  it('owner can load and save encrypted Yjs state via PATCH -> GET', async () => {
    const { id, ownerKey } = await createTestNote();
    const updateDoc = new Y.Doc();
    const p = new Y.XmlElement('paragraph');
    p.insert(0, [new Y.XmlText('Saved body')]);
    updateDoc.getXmlFragment('default').insert(0, [p]);
    const newState = Y.encodeStateAsUpdate(updateDoc);
    updateDoc.destroy();
    const patchRes = await notePatch(
      makeReq(`http://localhost:3000/api/${PREFIX}/notes/${id}`, {
        method: 'PATCH',
        headers: { 'x-owner-key': ownerKey },
        body: { yjsState: Buffer.from(newState).toString('base64'), title: 'My Note' },
      }),
      { params: Promise.resolve({ prefix: PREFIX, id }) },
    );
    expect(patchRes.status).toBe(200);

    const getRes = await noteGet(
      makeReq(`http://localhost:3000/api/${PREFIX}/notes/${id}`, {
        headers: { 'x-owner-key': ownerKey },
      }),
      { params: Promise.resolve({ prefix: PREFIX, id }) },
    );
    expect(getRes.status).toBe(200);
    const body = await getRes.json();
    expect(body.title).toBe('My Note');
    const loadedDoc = new Y.Doc();
    Y.applyUpdate(loadedDoc, Buffer.from(body.yjsState, 'base64'));
    expect(loadedDoc.getXmlFragment('default').toString()).toContain('Saved body');
    expect(loadedDoc.getXmlFragment('default').toString()).toContain('Initial');
    loadedDoc.destroy();
  });
});
