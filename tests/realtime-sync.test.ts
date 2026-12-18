// ============================================================
// tests/realtime-sync.test.ts
// Step 4 tests (Plan Step 4):
//   - Two simultaneous editors converge cleanly
//   - Offline edit on both sides then reconnect merges cleanly
//   - Client without valid credentials/ticket cannot join or get ticket
//   - Unshare & delete rotate epoch, fire revocation, and kill old tokens
//   - Version history list & restore are owner-only
// ============================================================

import { NextRequest } from 'next/server';
import * as Y from 'yjs';
import {
  encodeSyncStep1,
  encodeSyncUpdate,
  handleIncomingSyncMessage,
} from '../src/lib/yjs-sync-codec';
import {
  deriveRealtimeChannel,
  issueRealtimeTicket,
  verifyRealtimeTicket,
} from '../src/lib/realtime';
import { generateOwnerKey } from '../src/lib/crypto';

// ---- In-memory mock DB, rate-limiter, and httpSend spy ------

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

const mockStore = {
  notes: new Map<string, MockNote>(),
  versions: [] as Array<{ id: number; note_id: string; content_enc: string; key_version: number; created_at: string }>,
  broadcasts: [] as Array<{ channel: string; event: string; payload: unknown }>,
};

function createQueryBuilder(table: string) {
  const filters: Array<(row: Record<string, unknown>) => boolean> = [];
  let mode: 'select' | 'insert' | 'update' | 'delete' = 'select';
  let payload: Record<string, unknown> = {};
  let headOnly = false;
  let wantCount = false;
  let sortAsc = true;
  let hasSort = false;
  let maxLimit: number | null = null;

  const getRows = (): Record<string, unknown>[] => {
    if (table === 'notes') return Array.from(mockStore.notes.values());
    if (table === 'note_versions') return mockStore.versions;
    return [];
  };

  const execute = async () => {
    let matching = getRows().filter((r) => filters.every((fn) => fn(r)));

    if (hasSort) {
      matching = [...matching].sort((a, b) => {
        const ta = new Date(a.created_at as string).getTime();
        const tb = new Date(b.created_at as string).getTime();
        return sortAsc ? ta - tb : tb - ta;
      });
    }
    if (maxLimit !== null) {
      matching = matching.slice(0, maxLimit);
    }

    if (mode === 'insert') {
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
          mockStore.notes.delete(r.id as string);
        }
      } else if (table === 'note_versions') {
        const ids = new Set(matching.map((r) => r.id));
        mockStore.versions = mockStore.versions.filter((v) => !ids.has(v.id));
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
    order(_col: string, opts?: { ascending?: boolean }) {
      hasSort = true;
      sortAsc = opts?.ascending ?? true;
      return builder;
    },
    limit(n: number) {
      maxLimit = n;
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
    channel: (name: string) => ({
      httpSend: async (event: string, payload: unknown) => {
        mockStore.broadcasts.push({ channel: name, event, payload });
        return { success: true };
      },
    }),
    removeChannel: async () => 'ok',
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
    realtimeTicket: { requests: 30, windowSecs: 60 },
    versions: { requests: 30, windowSecs: 60 },
  },
}));

import { POST as notesPost } from '../src/app/api/[prefix]/notes/route';
import { PATCH as notePatch, DELETE as noteDelete } from '../src/app/api/[prefix]/notes/[id]/route';
import { POST as sharePost, DELETE as shareDelete } from '../src/app/api/[prefix]/notes/[id]/share/route';
import { POST as ticketPost } from '../src/app/api/[prefix]/realtime/ticket/route';
import { GET as versionsGet, POST as versionsPost } from '../src/app/api/[prefix]/notes/[id]/versions/route';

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
  mockStore.versions = [];
  mockStore.broadcasts = [];
});

// ---- Helpers to simulate two live Yjs peers ----------------

function syncMutual(docA: Y.Doc, docB: Y.Doc) {
  const s1A = encodeSyncStep1(docA);
  const replyB = handleIncomingSyncMessage(docB, s1A, 'sync');
  if (replyB) {
    const replyA = handleIncomingSyncMessage(docA, replyB, 'sync');
    if (replyA) handleIncomingSyncMessage(docB, replyA, 'sync');
  }

  const s1B = encodeSyncStep1(docB);
  const replyA2 = handleIncomingSyncMessage(docA, s1B, 'sync');
  if (replyA2) {
    const replyB2 = handleIncomingSyncMessage(docB, replyA2, 'sync');
    if (replyB2) handleIncomingSyncMessage(docA, replyB2, 'sync');
  }
}

function appendText(doc: Y.Doc, text: string) {
  const arr = doc.getArray<string>('lines');
  arr.push([text]);
}

// ============================================================
// 1. Live Yjs convergence & offline catch-up
// ============================================================

describe('Yjs live sync & offline merge', () => {
  it('two simultaneous editors converge to the same state', () => {
    const docA = new Y.Doc();
    const docB = new Y.Doc();
    let online = true;

    docA.on('update', (update, origin) => {
      if (origin === 'remote' || !online) return;
      const msg = encodeSyncUpdate(update);
      handleIncomingSyncMessage(docB, msg, 'remote');
    });
    docB.on('update', (update, origin) => {
      if (origin === 'remote' || !online) return;
      const msg = encodeSyncUpdate(update);
      handleIncomingSyncMessage(docA, msg, 'remote');
    });

    // Simultaneous edits from both editors
    appendText(docA, 'From Alice');
    appendText(docB, 'From Bob');
    appendText(docA, 'Line 2 Alice');
    appendText(docB, 'Line 2 Bob');

    const linesA = docA.getArray<string>('lines').toArray();
    const linesB = docB.getArray<string>('lines').toArray();

    expect(linesA).toEqual(linesB);
    expect(linesA).toHaveLength(4);
    expect(linesA).toContain('From Alice');
    expect(linesA).toContain('From Bob');
    online = false;
  });

  it('offline edits on both devices merge cleanly on reconnect', () => {
    const docA = new Y.Doc();
    const docB = new Y.Doc();

    // Initial shared state
    appendText(docA, 'Initial line');
    syncMutual(docA, docB);
    expect(docB.getArray<string>('lines').toArray()).toEqual(['Initial line']);

    // Both go offline and edit independently
    appendText(docA, 'Edited offline on laptop');
    appendText(docB, 'Edited offline on phone');

    expect(docA.getArray<string>('lines').toArray()).not.toEqual(
      docB.getArray<string>('lines').toArray(),
    );

    // Reconnect: mutual SyncStep1/SyncStep2 merges both cleanly
    syncMutual(docA, docB);

    const finalA = docA.getArray<string>('lines').toArray();
    const finalB = docB.getArray<string>('lines').toArray();

    expect(finalA).toEqual(finalB);
    expect(finalA).toContain('Initial line');
    expect(finalA).toContain('Edited offline on laptop');
    expect(finalA).toContain('Edited offline on phone');
  });
});

// ============================================================
// 2. Tickets, unguessable channels, revocation, and versions
// ============================================================

describe('realtime ticket security & revocation', () => {
  async function createNoteWithContent() {
    const ownerKey = generateOwnerKey();
    const doc = new Y.Doc();
    const xml = doc.getXmlFragment('default');
    const p = new Y.XmlElement('paragraph');
    p.insert(0, [new Y.XmlText('Hello world v1')]);
    xml.insert(0, [p]);
    const yjsB64 = Buffer.from(Y.encodeStateAsUpdate(doc)).toString('base64');

    const res = await notesPost(
      makeReq(`http://localhost:3000/api/${PREFIX}/notes`, {
        method: 'POST',
        body: { ownerKey, yjsState: yjsB64 },
      }),
      { params: Promise.resolve({ prefix: PREFIX }) },
    );
    const { id } = await res.json();
    return { id: id as string, ownerKey, yjsB64 };
  }

  it('client without a valid credential cannot obtain a realtime ticket (generic 404)', async () => {
    const { id } = await createNoteWithContent();

    const noCred = await ticketPost(
      makeReq(`http://localhost:3000/api/${PREFIX}/realtime/ticket`, {
        method: 'POST',
        body: { noteId: id },
      }),
      { params: Promise.resolve({ prefix: PREFIX }) },
    );
    const wrongOwner = await ticketPost(
      makeReq(`http://localhost:3000/api/${PREFIX}/realtime/ticket`, {
        method: 'POST',
        headers: { 'x-owner-key': generateOwnerKey() },
        body: { noteId: id },
      }),
      { params: Promise.resolve({ prefix: PREFIX }) },
    );

    expect(noCred.status).toBe(404);
    expect(wrongOwner.status).toBe(404);
    expect(await noCred.json()).toEqual({ error: 'Not found.' });
    expect(await wrongOwner.json()).toEqual({ error: 'Not found.' });
  });

  it('issued ticket validates, tampered/expired tickets are rejected, and channel names are unguessable', () => {
    const noteId = 'A'.repeat(22);
    const ch = deriveRealtimeChannel(noteId, 1);
    expect(ch).toMatch(/^rt-[0-9a-f]{64}$/);
    expect(ch).not.toContain(noteId);

    const { ticket } = issueRealtimeTicket({ noteId, epoch: 1, role: 'owner', ttlSecs: 300 });
    const parsed = verifyRealtimeTicket(ticket);
    expect(parsed?.noteId).toBe(noteId);
    expect(parsed?.epoch).toBe(1);

    // Tampered signature
    const tampered = ticket.slice(0, -2) + (ticket.endsWith('aa') ? 'bb' : 'aa');
    expect(verifyRealtimeTicket(tampered)).toBeNull();

    // Expired ticket
    const { ticket: expired } = issueRealtimeTicket({ noteId, epoch: 1, role: 'shared', ttlSecs: -5 });
    expect(verifyRealtimeTicket(expired)).toBeNull();
  });

  it('unshare immediately broadcasts revocation, rotates channel epoch, and kills guest ticket requests', async () => {
    const { id, ownerKey } = await createNoteWithContent();

    const shareRes = await sharePost(
      makeReq(`http://localhost:3000/api/${PREFIX}/notes/${id}/share`, {
        method: 'POST',
        headers: { 'x-owner-key': ownerKey },
      }),
      { params: Promise.resolve({ prefix: PREFIX, id }) },
    );
    const { shareToken } = await shareRes.json();

    // Guest gets ticket on epoch 1
    const guestTicketRes = await ticketPost(
      makeReq(`http://localhost:3000/api/${PREFIX}/realtime/ticket`, {
        method: 'POST',
        headers: { 'x-share-token': shareToken },
        body: { noteId: id },
      }),
      { params: Promise.resolve({ prefix: PREFIX }) },
    );
    expect(guestTicketRes.status).toBe(200);
    const guestTicket = await guestTicketRes.json();
    expect(guestTicket.epoch).toBe(1);

    // Owner unshares
    const unshareRes = await shareDelete(
      makeReq(`http://localhost:3000/api/${PREFIX}/notes/${id}/share`, {
        method: 'DELETE',
        headers: { 'x-owner-key': ownerKey },
      }),
      { params: Promise.resolve({ prefix: PREFIX, id }) },
    );
    expect(unshareRes.status).toBe(200);

    // Server broadcasted 'revoked' on the old channel
    expect(mockStore.broadcasts).toEqual([
      {
        channel: guestTicket.channelName,
        event: 'revoked',
        payload: { reason: 'unshared' },
      },
    ]);

    // Guest can no longer get a ticket
    const guestRetry = await ticketPost(
      makeReq(`http://localhost:3000/api/${PREFIX}/realtime/ticket`, {
        method: 'POST',
        headers: { 'x-share-token': shareToken },
        body: { noteId: id },
      }),
      { params: Promise.resolve({ prefix: PREFIX }) },
    );
    expect(guestRetry.status).toBe(404);

    // Owner gets a NEW channel on epoch 2
    const ownerTicketRes = await ticketPost(
      makeReq(`http://localhost:3000/api/${PREFIX}/realtime/ticket`, {
        method: 'POST',
        headers: { 'x-owner-key': ownerKey },
        body: { noteId: id },
      }),
      { params: Promise.resolve({ prefix: PREFIX }) },
    );
    expect(ownerTicketRes.status).toBe(200);
    const ownerTicket = await ownerTicketRes.json();
    expect(ownerTicket.epoch).toBe(2);
    expect(ownerTicket.channelName).not.toBe(guestTicket.channelName);
  });

  it('delete immediately broadcasts deletion revocation and invalidates tickets', async () => {
    const { id, ownerKey } = await createNoteWithContent();
    const channel1 = deriveRealtimeChannel(id, 1);

    const delRes = await noteDelete(
      makeReq(`http://localhost:3000/api/${PREFIX}/notes/${id}`, {
        method: 'DELETE',
        headers: { 'x-owner-key': ownerKey },
      }),
      { params: Promise.resolve({ prefix: PREFIX, id }) },
    );
    expect(delRes.status).toBe(200);
    expect(mockStore.broadcasts).toContainEqual({
      channel: channel1,
      event: 'revoked',
      payload: { reason: 'deleted' },
    });

    const ticketAfterDelete = await ticketPost(
      makeReq(`http://localhost:3000/api/${PREFIX}/realtime/ticket`, {
        method: 'POST',
        headers: { 'x-owner-key': ownerKey },
        body: { noteId: id },
      }),
      { params: Promise.resolve({ prefix: PREFIX }) },
    );
    expect(ticketAfterDelete.status).toBe(404);
  });

  it('version history & restore are owner-only; share visitors get 404', async () => {
    const { id, ownerKey } = await createNoteWithContent();

    const shareRes = await sharePost(
      makeReq(`http://localhost:3000/api/${PREFIX}/notes/${id}/share`, {
        method: 'POST',
        headers: { 'x-owner-key': ownerKey },
      }),
      { params: Promise.resolve({ prefix: PREFIX, id }) },
    );
    const { shareToken } = await shareRes.json();

    // Save v2 so v1 is snapshotted
    const doc2 = new Y.Doc();
    const p2 = new Y.XmlElement('paragraph');
    p2.insert(0, [new Y.XmlText('Updated v2')]);
    doc2.getXmlFragment('default').insert(0, [p2]);
    await notePatch(
      makeReq(`http://localhost:3000/api/${PREFIX}/notes/${id}`, {
        method: 'PATCH',
        headers: { 'x-owner-key': ownerKey },
        body: { yjsState: Buffer.from(Y.encodeStateAsUpdate(doc2)).toString('base64') },
      }),
      { params: Promise.resolve({ prefix: PREFIX, id }) },
    );

    // Share-link visitor cannot list or restore versions
    const visitorList = await versionsGet(
      makeReq(`http://localhost:3000/api/${PREFIX}/notes/${id}/versions`, {
        headers: { 'x-share-token': shareToken },
      }),
      { params: Promise.resolve({ prefix: PREFIX, id }) },
    );
    const visitorRestore = await versionsPost(
      makeReq(`http://localhost:3000/api/${PREFIX}/notes/${id}/versions`, {
        method: 'POST',
        headers: { 'x-share-token': shareToken },
        body: { versionId: 1 },
      }),
      { params: Promise.resolve({ prefix: PREFIX, id }) },
    );
    expect(visitorList.status).toBe(404);
    expect(visitorRestore.status).toBe(404);

    // Owner lists versions and restores v1
    const ownerList = await versionsGet(
      makeReq(`http://localhost:3000/api/${PREFIX}/notes/${id}/versions`, {
        headers: { 'x-owner-key': ownerKey },
      }),
      { params: Promise.resolve({ prefix: PREFIX, id }) },
    );
    expect(ownerList.status).toBe(200);
    const { versions } = await ownerList.json();
    expect(versions).toHaveLength(1);
    expect(versions[0].previewText).toContain('Hello world v1');

    const restoreRes = await versionsPost(
      makeReq(`http://localhost:3000/api/${PREFIX}/notes/${id}/versions`, {
        method: 'POST',
        headers: { 'x-owner-key': ownerKey },
        body: { versionId: versions[0].id },
      }),
      { params: Promise.resolve({ prefix: PREFIX, id }) },
    );
    expect(restoreRes.status).toBe(200);
    const restoredBody = await restoreRes.json();
    expect(restoredBody.title).toContain('Hello world v1');
  });
});
