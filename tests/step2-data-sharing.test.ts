// ============================================================
// tests/step2-data-sharing.test.ts
// Tests for FIX_Plan.md Step 2:
//   - 2.1 Merge-on-save (owner & shared routes, both orders, 413 oversize merge)
//   - 2.1 Restore combined with merge-on-save (tombstones prevent resurrection)
//   - 2.2 Encrypted share token storage, idempotent Share, cross-device owner
//         access via /o#key & GET /notes/[id], unshare clears both columns,
//         legacy pre-0004 note handling, and PLAN.md §2 permission matrix
// ============================================================

import { NextRequest } from 'next/server';
import * as Y from 'yjs';
import { generateOwnerKey, hmacShareToken } from '../src/lib/crypto';
import {
  mergeYjsStates,
  buildRestoredYjsState,
  decodeBytea,
  encodeBytea,
} from '../src/lib/note-utils';
import { LIMITS } from '../src/config/limits';

// ---- Stateful in-memory Supabase mock ----------------------

type MockNote = {
  id: string;
  owner_key_hash: string | null;
  owner_user_id: string | null;
  title: string;
  content_enc: string | null;
  key_version: number;
  share_token_hmac: string | null;
  share_token_enc: string | null;
  is_shared: boolean;
  realtime_epoch: number;
  created_at: string;
  updated_at: string;
  last_activity_at: string;
  expires_at: string | null;
};

type MockVersion = {
  id: number;
  note_id: string;
  content_enc: string;
  key_version: number;
  created_at: string;
};

type MockUserNote = {
  user_id: string;
  note_id: string;
  added_at: string;
};

const mockStore = {
  notes: new Map<string, MockNote>(),
  versions: [] as MockVersion[],
  userNotes: [] as MockUserNote[],
  nextVersionId: 1,
};

let currentMockUser: { id: string } | null = null;
const broadcastEvents: Array<{ event: string; payload: Record<string, unknown> }> = [];

function createQueryBuilder(table: string) {
  const filters: Array<(row: Record<string, unknown>) => boolean> = [];
  let mode: 'select' | 'insert' | 'update' | 'delete' = 'select';
  let payload: Record<string, unknown> = {};
  let headOnly = false;
  let wantCount = false;

  const getRows = (): Record<string, unknown>[] => {
    if (table === 'notes') return Array.from(mockStore.notes.values());
    if (table === 'note_versions') return mockStore.versions;
    if (table === 'user_notes') return mockStore.userNotes;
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
          share_token_enc: null,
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
          id: mockStore.nextVersionId++,
          created_at: new Date().toISOString(),
          ...(payload as { note_id: string; content_enc: string; key_version: number }),
        });
      } else if (table === 'user_notes') {
        mockStore.userNotes.push({
          added_at: new Date().toISOString(),
          ...(payload as { user_id: string; note_id: string }),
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
        for (const r of matching) mockStore.notes.delete(r.id as string);
      } else if (table === 'note_versions') {
        mockStore.versions = mockStore.versions.filter((v) => !matching.includes(v));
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
  channel: () => ({
    httpSend: async (event: string, payload: Record<string, unknown>) => {
      broadcastEvents.push({ event, payload });
      return { success: true };
    },
  }),
  removeChannel: async () => 'ok',
  auth: {
    getUser: async (token?: string) => {
      if (currentMockUser && token === 'valid-session-jwt') {
        return { data: { user: currentMockUser }, error: null };
      }
      return { data: { user: null }, error: new Error('No auth') };
    },
  },
};

jest.mock('../src/lib/db', () => ({ getDb: () => mockDb }));
jest.mock('../src/lib/ratelimit', () => ({
  rateLimit: async () => ({ allowed: true, remaining: 99, resetAfterSecs: 60 }),
  checkBurst: async () => false,
  LIMITS_RL: {
    createNote: { requests: 10, windowSecs: 60 },
    saveNote: { requests: 60, windowSecs: 60 },
    readNote: { requests: 120, windowSecs: 60 },
    deleteNote: { requests: 20, windowSecs: 60 },
    listNotes: { requests: 30, windowSecs: 60 },
    shareNote: { requests: 10, windowSecs: 60 },
    verifyOwner: { requests: 20, windowSecs: 60 },
    versions: { requests: 30, windowSecs: 60 },
  },
}));

import { POST as notesPost } from '../src/app/api/[prefix]/notes/route';
import {
  GET as noteGet,
  PATCH as notePatch,
} from '../src/app/api/[prefix]/notes/[id]/route';
import { POST as ownerVerifyPost } from '../src/app/api/[prefix]/notes/owner/route';
import {
  POST as sharePost,
  DELETE as shareDelete,
} from '../src/app/api/[prefix]/notes/[id]/share/route';
import {
  GET as sharedGet,
  PATCH as sharedPatch,
} from '../src/app/api/[prefix]/shared/route';
import {
  POST as versionsRestorePost,
} from '../src/app/api/[prefix]/notes/[id]/versions/route';
import { encryptContent } from '../src/lib/crypto';

const PREFIX = 'xn7q';

function makeReq(
  url: string,
  init: { method?: string; headers?: Record<string, string>; body?: unknown } = {},
) {
  return new NextRequest(new URL(url, 'http://localhost:3000'), {
    method: init.method ?? 'GET',
    headers: {
      'x-forwarded-for': '203.0.113.20',
      ...(init.body ? { 'content-type': 'application/json' } : {}),
      ...init.headers,
    },
    body: init.body ? JSON.stringify(init.body) : undefined,
  });
}

function makeParagraphDoc(text: string): Y.Doc {
  const doc = new Y.Doc();
  const frag = doc.getXmlFragment('default');
  const p = new Y.XmlElement('paragraph');
  p.insert(0, [new Y.XmlText(text)]);
  frag.insert(0, [p]);
  return doc;
}

function readText(bytes: Uint8Array): string {
  const doc = new Y.Doc();
  try {
    Y.applyUpdate(doc, bytes);
    return doc.getXmlFragment('default').toString();
  } finally {
    doc.destroy();
  }
}

function appendParagraph(doc: Y.Doc, text: string) {
  const frag = doc.getXmlFragment('default');
  const p = new Y.XmlElement('paragraph');
  p.insert(0, [new Y.XmlText(text)]);
  frag.insert(frag.length, [p]);
}

async function createNote(ownerKey: string, baseDoc: Y.Doc): Promise<string> {
  const b64 = Buffer.from(Y.encodeStateAsUpdate(baseDoc)).toString('base64');
  const res = await notesPost(
    makeReq(`http://localhost:3000/api/${PREFIX}/notes`, {
      method: 'POST',
      headers: { 'x-owner-key': ownerKey },
      body: { ownerKey, yjsState: b64 },
    }),
    { params: Promise.resolve({ prefix: PREFIX }) },
  );
  expect(res.status).toBe(201);
  return ((await res.json()) as { id: string }).id;
}

beforeAll(() => {
  process.env.API_PREFIX = PREFIX;
  process.env.CONTENT_ENCRYPTION_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
  process.env.CONTENT_KEY_VERSION = '1';
  process.env.SHARE_TOKEN_HMAC_SECRET = 'step2-suite-hmac-secret-0123456789abcdef';
});

beforeEach(() => {
  mockStore.notes.clear();
  mockStore.versions = [];
  mockStore.userNotes = [];
  mockStore.nextVersionId = 1;
  currentMockUser = null;
  broadcastEvents.length = 0;
});

describe('Step 2.1 — Merge on save and authoritative restore', () => {
  test('mergeYjsStates combines divergent edits symmetrically', () => {
    const base = makeParagraphDoc('Base');
    const baseBytes = Y.encodeStateAsUpdate(base);

    const a = new Y.Doc();
    const b = new Y.Doc();
    Y.applyUpdate(a, baseBytes);
    Y.applyUpdate(b, baseBytes);
    appendParagraph(a, 'From A');
    appendParagraph(b, 'From B');

    const ab = readText(mergeYjsStates(Y.encodeStateAsUpdate(a), Y.encodeStateAsUpdate(b)));
    const ba = readText(mergeYjsStates(Y.encodeStateAsUpdate(b), Y.encodeStateAsUpdate(a)));

    for (const out of [ab, ba]) {
      expect(out).toContain('Base');
      expect(out).toContain('From A');
      expect(out).toContain('From B');
    }

    base.destroy();
    a.destroy();
    b.destroy();
  });

  test('PATCH /notes/[id] merges divergent saves in either order and returns merged state', async () => {
    const ownerKey = generateOwnerKey();
    const base = makeParagraphDoc('Start');
    const id = await createNote(ownerKey, base);
    const baseBytes = Y.encodeStateAsUpdate(base);

    const dev1 = new Y.Doc();
    const dev2 = new Y.Doc();
    Y.applyUpdate(dev1, baseBytes);
    Y.applyUpdate(dev2, baseBytes);
    appendParagraph(dev1, 'Device1Edit');
    appendParagraph(dev2, 'Device2Edit');

    const save1 = await notePatch(
      makeReq(`http://localhost:3000/api/${PREFIX}/notes/${id}`, {
        method: 'PATCH',
        headers: { 'x-owner-key': ownerKey },
        body: { yjsState: Buffer.from(Y.encodeStateAsUpdate(dev1)).toString('base64') },
      }),
      { params: Promise.resolve({ prefix: PREFIX, id }) },
    );
    expect(save1.status).toBe(200);

    // Device 2 saves its divergent state without having received Device 1's edit
    const save2 = await notePatch(
      makeReq(`http://localhost:3000/api/${PREFIX}/notes/${id}`, {
        method: 'PATCH',
        headers: { 'x-owner-key': ownerKey },
        body: { yjsState: Buffer.from(Y.encodeStateAsUpdate(dev2)).toString('base64') },
      }),
      { params: Promise.resolve({ prefix: PREFIX, id }) },
    );
    expect(save2.status).toBe(200);
    const save2Body = (await save2.json()) as { ok: boolean; yjsState: string };
    expect(save2Body.ok).toBe(true);

    const mergedText = readText(Buffer.from(save2Body.yjsState, 'base64'));
    expect(mergedText).toContain('Start');
    expect(mergedText).toContain('Device1Edit');
    expect(mergedText).toContain('Device2Edit');

    // Loading back from server confirms both edits persisted
    const loaded = await noteGet(
      makeReq(`http://localhost:3000/api/${PREFIX}/notes/${id}`, {
        headers: { 'x-owner-key': ownerKey },
      }),
      { params: Promise.resolve({ prefix: PREFIX, id }) },
    );
    const loadedText = readText(Buffer.from(((await loaded.json()) as { yjsState: string }).yjsState, 'base64'));
    expect(loadedText).toContain('Device1Edit');
    expect(loadedText).toContain('Device2Edit');

    // Applying returned merged state with origin 'load' converges Device 2
    Y.applyUpdate(dev2, Buffer.from(save2Body.yjsState, 'base64'), 'load');
    expect(dev2.getXmlFragment('default').toString()).toContain('Device1Edit');

    base.destroy();
    dev1.destroy();
    dev2.destroy();
  });

  test('PATCH /notes/[id] and PATCH /shared merge concurrent owner and guest edits', async () => {
    const ownerKey = generateOwnerKey();
    const base = makeParagraphDoc('SharedBase');
    const id = await createNote(ownerKey, base);
    const baseBytes = Y.encodeStateAsUpdate(base);

    const shareRes = await sharePost(
      makeReq(`http://localhost:3000/api/${PREFIX}/notes/${id}/share`, {
        method: 'POST',
        headers: { 'x-owner-key': ownerKey },
      }),
      { params: Promise.resolve({ prefix: PREFIX, id }) },
    );
    const { shareToken } = (await shareRes.json()) as { shareToken: string };

    const ownerDoc = new Y.Doc();
    const guestDoc = new Y.Doc();
    Y.applyUpdate(ownerDoc, baseBytes);
    Y.applyUpdate(guestDoc, baseBytes);
    appendParagraph(ownerDoc, 'OwnerLine');
    appendParagraph(guestDoc, 'GuestLine');

    // Guest saves first, then owner saves stale divergent doc
    const gSave = await sharedPatch(
      makeReq(`http://localhost:3000/api/${PREFIX}/shared`, {
        method: 'PATCH',
        headers: { 'x-share-token': shareToken },
        body: { yjsState: Buffer.from(Y.encodeStateAsUpdate(guestDoc)).toString('base64') },
      }),
      { params: Promise.resolve({ prefix: PREFIX }) },
    );
    expect(gSave.status).toBe(200);

    const oSave = await notePatch(
      makeReq(`http://localhost:3000/api/${PREFIX}/notes/${id}`, {
        method: 'PATCH',
        headers: { 'x-owner-key': ownerKey },
        body: { yjsState: Buffer.from(Y.encodeStateAsUpdate(ownerDoc)).toString('base64') },
      }),
      { params: Promise.resolve({ prefix: PREFIX, id }) },
    );
    expect(oSave.status).toBe(200);
    const oMerged = readText(Buffer.from(((await oSave.json()) as { yjsState: string }).yjsState, 'base64'));
    expect(oMerged).toContain('SharedBase');
    expect(oMerged).toContain('OwnerLine');
    expect(oMerged).toContain('GuestLine');

    // Now reverse: guest sends another divergent edit and still keeps OwnerLine
    appendParagraph(guestDoc, 'GuestLine2');
    const gSave2 = await sharedPatch(
      makeReq(`http://localhost:3000/api/${PREFIX}/shared`, {
        method: 'PATCH',
        headers: { 'x-share-token': shareToken },
        body: { yjsState: Buffer.from(Y.encodeStateAsUpdate(guestDoc)).toString('base64') },
      }),
      { params: Promise.resolve({ prefix: PREFIX }) },
    );
    expect(gSave2.status).toBe(200);
    const gMerged = readText(Buffer.from(((await gSave2.json()) as { yjsState: string }).yjsState, 'base64'));
    expect(gMerged).toContain('OwnerLine');
    expect(gMerged).toContain('GuestLine');
    expect(gMerged).toContain('GuestLine2');

    base.destroy();
    ownerDoc.destroy();
    guestDoc.destroy();
  });

  test('oversize merged state returns 413 without overwriting stored note', async () => {
    const ownerKey = generateOwnerKey();
    const half = Math.floor(LIMITS.MAX_NOTE_BYTES * 0.6);
    const base = makeParagraphDoc('A'.repeat(half));
    const id = await createNote(ownerKey, base);

    const other = makeParagraphDoc('B'.repeat(half));
    const otherBytes = Y.encodeStateAsUpdate(other);
    expect(otherBytes.length).toBeLessThan(LIMITS.MAX_NOTE_BYTES);

    const res = await notePatch(
      makeReq(`http://localhost:3000/api/${PREFIX}/notes/${id}`, {
        method: 'PATCH',
        headers: { 'x-owner-key': ownerKey },
        body: { yjsState: Buffer.from(otherBytes).toString('base64') },
      }),
      { params: Promise.resolve({ prefix: PREFIX, id }) },
    );
    expect(res.status).toBe(413);

    // Original content remains intact
    const loaded = await noteGet(
      makeReq(`http://localhost:3000/api/${PREFIX}/notes/${id}`, {
        headers: { 'x-owner-key': ownerKey },
      }),
      { params: Promise.resolve({ prefix: PREFIX, id }) },
    );
    const text = readText(Buffer.from(((await loaded.json()) as { yjsState: string }).yjsState, 'base64'));
    expect(text).not.toContain('BBBB');
    expect(text).toContain('AAAA');

    base.destroy();
    other.destroy();
  });

  test('corrupt Yjs update returns 400 on save', async () => {
    const ownerKey = generateOwnerKey();
    const base = makeParagraphDoc('Valid');
    const id = await createNote(ownerKey, base);

    const res = await notePatch(
      makeReq(`http://localhost:3000/api/${PREFIX}/notes/${id}`, {
        method: 'PATCH',
        headers: { 'x-owner-key': ownerKey },
        body: { yjsState: Buffer.from([255, 255, 255, 1, 2, 3]).toString('base64') },
      }),
      { params: Promise.resolve({ prefix: PREFIX, id }) },
    );
    expect(res.status).toBe(400);
    base.destroy();
  });

  test('restore creates Yjs tombstones so deleted content never returns on live peers or autosave', async () => {
    const ownerKey = generateOwnerKey();
    const v1Doc = new Y.Doc();
    const p = new Y.XmlElement('paragraph');
    const t = new Y.XmlText();
    t.applyDelta([{ insert: 'KeepBold', attributes: { bold: true } }]);
    p.insert(0, [t]);
    v1Doc.getXmlFragment('default').insert(0, [p]);
    const v1Bytes = Y.encodeStateAsUpdate(v1Doc);

    const id = await createNote(ownerKey, v1Doc);

    // Save V1 as snapshot in note_versions
    const v1EncHex = encodeBytea(await encryptContent(v1Bytes, 1));
    mockStore.versions.push({
      id: 1,
      note_id: id,
      content_enc: v1EncHex,
      key_version: 1,
      created_at: new Date(Date.now() - 120_000).toISOString(),
    });

    // Share so a live guest edits the note to V2
    const shareRes = await sharePost(
      makeReq(`http://localhost:3000/api/${PREFIX}/notes/${id}/share`, {
        method: 'POST',
        headers: { 'x-owner-key': ownerKey },
      }),
      { params: Promise.resolve({ prefix: PREFIX, id }) },
    );
    const { shareToken } = (await shareRes.json()) as { shareToken: string };

    const staleGuestDoc = new Y.Doc();
    Y.applyUpdate(staleGuestDoc, v1Bytes);
    appendParagraph(staleGuestDoc, 'DeletedVandalText');
    const v2Bytes = Y.encodeStateAsUpdate(staleGuestDoc);

    const v2Save = await sharedPatch(
      makeReq(`http://localhost:3000/api/${PREFIX}/shared`, {
        method: 'PATCH',
        headers: { 'x-share-token': shareToken },
        body: { yjsState: Buffer.from(v2Bytes).toString('base64') },
      }),
      { params: Promise.resolve({ prefix: PREFIX }) },
    );
    expect(v2Save.status).toBe(200);

    // Owner restores V1
    const restoreRes = await versionsRestorePost(
      makeReq(`http://localhost:3000/api/${PREFIX}/notes/${id}/versions`, {
        method: 'POST',
        headers: { 'x-owner-key': ownerKey },
        body: { versionId: 1 },
      }),
      { params: Promise.resolve({ prefix: PREFIX, id }) },
    );
    expect(restoreRes.status).toBe(200);
    const restoreBody = (await restoreRes.json()) as { ok: boolean; yjsState: string; title: string };
    const restoredBytes = Buffer.from(restoreBody.yjsState, 'base64');

    const restoredText = readText(restoredBytes);
    expect(restoredText).toContain('KeepBold');
    expect(restoredText).toContain('<bold>');
    expect(restoredText).not.toContain('DeletedVandalText');
    expect(broadcastEvents.some((e) => e.event === 'restored')).toBe(true);

    // Stale guest autosaves V2 BEFORE receiving 'restored' — merge-on-save MUST NOT resurrect deleted text
    const staleAutosave = await sharedPatch(
      makeReq(`http://localhost:3000/api/${PREFIX}/shared`, {
        method: 'PATCH',
        headers: { 'x-share-token': shareToken },
        body: { yjsState: Buffer.from(v2Bytes).toString('base64') },
      }),
      { params: Promise.resolve({ prefix: PREFIX }) },
    );
    expect(staleAutosave.status).toBe(200);
    const afterAutosave = readText(
      Buffer.from(((await staleAutosave.json()) as { yjsState: string }).yjsState, 'base64'),
    );
    expect(afterAutosave).toContain('KeepBold');
    expect(afterAutosave).not.toContain('DeletedVandalText');

    // Live peer applying restored state drops the deleted text
    const livePeer = new Y.Doc();
    Y.applyUpdate(livePeer, v2Bytes);
    expect(livePeer.getXmlFragment('default').toString()).toContain('DeletedVandalText');
    Y.applyUpdate(livePeer, restoredBytes, 'load');
    expect(livePeer.getXmlFragment('default').toString()).toContain('KeepBold');
    expect(livePeer.getXmlFragment('default').toString()).not.toContain('DeletedVandalText');

    // Direct helper sanity check
    const rebuilt = readText(buildRestoredYjsState(v2Bytes, v1Bytes));
    expect(rebuilt).toContain('KeepBold');
    expect(rebuilt).not.toContain('DeletedVandalText');

    v1Doc.destroy();
    staleGuestDoc.destroy();
    livePeer.destroy();
  });
});

describe('Step 2.2 — Encrypted share token & idempotent Share', () => {
  test('share stores encrypted token, is idempotent, and owner sees same link on second device', async () => {
    const ownerKey = generateOwnerKey();
    const doc = makeParagraphDoc('Cross device share');
    const id = await createNote(ownerKey, doc);

    // First share
    const s1 = await sharePost(
      makeReq(`http://localhost:3000/api/${PREFIX}/notes/${id}/share`, {
        method: 'POST',
        headers: { 'x-owner-key': ownerKey },
      }),
      { params: Promise.resolve({ prefix: PREFIX, id }) },
    );
    expect(s1.status).toBe(200);
    const { shareToken: tok1 } = (await s1.json()) as { shareToken: string };

    // Inspect raw stored row: HMAC and encrypted bytes exist; plaintext token is NOT stored
    const row = mockStore.notes.get(id)!;
    expect(row.share_token_hmac).toBe(hmacShareToken(tok1));
    expect(row.share_token_enc).toBeTruthy();
    expect(row.share_token_enc).not.toContain(tok1);
    expect(decodeBytea(row.share_token_enc!).toString('utf8')).not.toBe(tok1);
    const epochAfterFirst = row.realtime_epoch;

    // Second share is idempotent: same token, same realtime_epoch
    const s2 = await sharePost(
      makeReq(`http://localhost:3000/api/${PREFIX}/notes/${id}/share`, {
        method: 'POST',
        headers: { 'x-owner-key': ownerKey },
      }),
      { params: Promise.resolve({ prefix: PREFIX, id }) },
    );
    expect(s2.status).toBe(200);
    const { shareToken: tok2 } = (await s2.json()) as { shareToken: string };
    expect(tok2).toBe(tok1);
    expect(mockStore.notes.get(id)!.realtime_epoch).toBe(epochAfterFirst);

    // Owner on second device via /o#<ownerKey> (POST /notes/owner) sees exact same token
    const transferRes = await ownerVerifyPost(
      makeReq(`http://localhost:3000/api/${PREFIX}/notes/owner`, {
        method: 'POST',
        headers: { 'x-owner-key': ownerKey },
      }),
      { params: Promise.resolve({ prefix: PREFIX }) },
    );
    expect(transferRes.status).toBe(200);
    const transferBody = (await transferRes.json()) as { shareToken?: string; isShared: boolean };
    expect(transferBody.isShared).toBe(true);
    expect(transferBody.shareToken).toBe(tok1);

    // Owner loading via GET /notes/[id] sees exact same token
    const ownerLoadRes = await noteGet(
      makeReq(`http://localhost:3000/api/${PREFIX}/notes/${id}`, {
        headers: { 'x-owner-key': ownerKey },
      }),
      { params: Promise.resolve({ prefix: PREFIX, id }) },
    );
    expect(ownerLoadRes.status).toBe(200);
    expect(((await ownerLoadRes.json()) as { shareToken?: string }).shareToken).toBe(tok1);

    doc.destroy();
  });

  test('non-owners and share-link holders cannot read share token through owner endpoints', async () => {
    const ownerKey = generateOwnerKey();
    const doc = makeParagraphDoc('Private share');
    const id = await createNote(ownerKey, doc);

    const shareRes = await sharePost(
      makeReq(`http://localhost:3000/api/${PREFIX}/notes/${id}/share`, {
        method: 'POST',
        headers: { 'x-owner-key': ownerKey },
      }),
      { params: Promise.resolve({ prefix: PREFIX, id }) },
    );
    const { shareToken } = (await shareRes.json()) as { shareToken: string };

    // Wrong owner key -> 404 everywhere
    const wrongKey = generateOwnerKey();
    const rWrongLoad = await noteGet(
      makeReq(`http://localhost:3000/api/${PREFIX}/notes/${id}`, {
        headers: { 'x-owner-key': wrongKey },
      }),
      { params: Promise.resolve({ prefix: PREFIX, id }) },
    );
    const rWrongVerify = await ownerVerifyPost(
      makeReq(`http://localhost:3000/api/${PREFIX}/notes/owner`, {
        method: 'POST',
        headers: { 'x-owner-key': wrongKey },
      }),
      { params: Promise.resolve({ prefix: PREFIX }) },
    );
    const rWrongShare = await sharePost(
      makeReq(`http://localhost:3000/api/${PREFIX}/notes/${id}/share`, {
        method: 'POST',
        headers: { 'x-owner-key': wrongKey },
      }),
      { params: Promise.resolve({ prefix: PREFIX, id }) },
    );
    for (const r of [rWrongLoad, rWrongVerify, rWrongShare]) {
      expect(r.status).toBe(404);
    }

    // Share-token holder calling GET /notes/[id] -> 404
    const rShareOnOwnerGet = await noteGet(
      makeReq(`http://localhost:3000/api/${PREFIX}/notes/${id}`, {
        headers: { 'x-share-token': shareToken },
      }),
      { params: Promise.resolve({ prefix: PREFIX, id }) },
    );
    expect(rShareOnOwnerGet.status).toBe(404);

    // Signed-in user who saved shared note in user_notes gets role='shared' and NO shareToken
    currentMockUser = { id: 'viewer-user-id' };
    mockStore.userNotes.push({
      user_id: 'viewer-user-id',
      note_id: id,
      added_at: new Date().toISOString(),
    });
    const viewerLoad = await noteGet(
      makeReq(`http://localhost:3000/api/${PREFIX}/notes/${id}`, {
        headers: { authorization: 'Bearer valid-session-jwt' },
      }),
      { params: Promise.resolve({ prefix: PREFIX, id }) },
    );
    expect(viewerLoad.status).toBe(200);
    const viewerBody = (await viewerLoad.json()) as { role: string; shareToken?: string };
    expect(viewerBody.role).toBe('shared');
    expect(viewerBody.shareToken).toBeUndefined();

    // Viewer cannot call share/unshare either -> 404
    const viewerShare = await sharePost(
      makeReq(`http://localhost:3000/api/${PREFIX}/notes/${id}/share`, {
        method: 'POST',
        headers: { authorization: 'Bearer valid-session-jwt' },
      }),
      { params: Promise.resolve({ prefix: PREFIX, id }) },
    );
    expect(viewerShare.status).toBe(404);

    // GET /shared never exposes shareToken
    const sharedBody = (await (
      await sharedGet(
        makeReq(`http://localhost:3000/api/${PREFIX}/shared`, {
          headers: { 'x-share-token': shareToken },
        }),
        { params: Promise.resolve({ prefix: PREFIX }) },
      )
    ).json()) as Record<string, unknown>;
    expect(sharedBody.shareToken).toBeUndefined();

    doc.destroy();
  });

  test('unshare clears share_token_hmac and share_token_enc, rotates epoch, and kills old link', async () => {
    const ownerKey = generateOwnerKey();
    const doc = makeParagraphDoc('To be unshared');
    const id = await createNote(ownerKey, doc);

    const s1 = await sharePost(
      makeReq(`http://localhost:3000/api/${PREFIX}/notes/${id}/share`, {
        method: 'POST',
        headers: { 'x-owner-key': ownerKey },
      }),
      { params: Promise.resolve({ prefix: PREFIX, id }) },
    );
    const { shareToken: oldToken } = (await s1.json()) as { shareToken: string };
    const oldEpoch = mockStore.notes.get(id)!.realtime_epoch;

    const unshareRes = await shareDelete(
      makeReq(`http://localhost:3000/api/${PREFIX}/notes/${id}/share`, {
        method: 'DELETE',
        headers: { 'x-owner-key': ownerKey },
      }),
      { params: Promise.resolve({ prefix: PREFIX, id }) },
    );
    expect(unshareRes.status).toBe(200);

    const row = mockStore.notes.get(id)!;
    expect(row.is_shared).toBe(false);
    expect(row.share_token_hmac).toBeNull();
    expect(row.share_token_enc).toBeNull();
    expect(row.realtime_epoch).toBe(oldEpoch + 1);

    // Old link returns generic 404
    const deadRes = await sharedGet(
      makeReq(`http://localhost:3000/api/${PREFIX}/shared`, {
        headers: { 'x-share-token': oldToken },
      }),
      { params: Promise.resolve({ prefix: PREFIX }) },
    );
    expect(deadRes.status).toBe(404);
    expect(await deadRes.json()).toEqual({ error: 'Not found.' });

    // Re-sharing creates a brand new token
    const s2 = await sharePost(
      makeReq(`http://localhost:3000/api/${PREFIX}/notes/${id}/share`, {
        method: 'POST',
        headers: { 'x-owner-key': ownerKey },
      }),
      { params: Promise.resolve({ prefix: PREFIX, id }) },
    );
    const { shareToken: newToken } = (await s2.json()) as { shareToken: string };
    expect(newToken).not.toBe(oldToken);

    doc.destroy();
  });

  test('legacy shared note (no share_token_enc) omits token on load and rotates epoch if re-shared', async () => {
    const ownerKey = generateOwnerKey();
    const doc = makeParagraphDoc('Legacy shared');
    const id = await createNote(ownerKey, doc);

    // Simulate pre-0004 shared note with HMAC only
    const row = mockStore.notes.get(id)!;
    const legacyToken = 'legacy_token_0123456789abcdef0123456789ab';
    row.is_shared = true;
    row.share_token_hmac = hmacShareToken(legacyToken);
    row.share_token_enc = null;
    const oldEpoch = row.realtime_epoch;

    const ownerLoad = await noteGet(
      makeReq(`http://localhost:3000/api/${PREFIX}/notes/${id}`, {
        headers: { 'x-owner-key': ownerKey },
      }),
      { params: Promise.resolve({ prefix: PREFIX, id }) },
    );
    const ownerBody = (await ownerLoad.json()) as { isShared: boolean; shareToken?: string };
    expect(ownerBody.isShared).toBe(true);
    expect(ownerBody.shareToken).toBeUndefined();

    // Calling POST .../share generates a new encrypted token and rotates epoch
    const reshareRes = await sharePost(
      makeReq(`http://localhost:3000/api/${PREFIX}/notes/${id}/share`, {
        method: 'POST',
        headers: { 'x-owner-key': ownerKey },
      }),
      { params: Promise.resolve({ prefix: PREFIX, id }) },
    );
    const { shareToken: newToken } = (await reshareRes.json()) as { shareToken: string };
    expect(newToken).not.toBe(legacyToken);
    expect(mockStore.notes.get(id)!.share_token_enc).toBeTruthy();
    expect(mockStore.notes.get(id)!.realtime_epoch).toBe(oldEpoch + 1);

    doc.destroy();
  });
});
