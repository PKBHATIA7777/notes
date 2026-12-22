// ============================================================
// tests/integration/supabase.integration.test.ts
// Real Supabase integration tests (Fix Step 3.1).
//
// Runs ONLY when RUN_INTEGRATION=1 and reads credentials from
// .env.integration (separate Supabase test project — NEVER prod).
// Cleans up every row and Storage file it creates.
// ============================================================

import { execFileSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { NextRequest } from 'next/server';
import * as Y from 'yjs';
import { generateOwnerKey, hashOwnerKey, hmacShareToken } from '../../src/lib/crypto';
import { LIMITS } from '../../src/config/limits';
import { getIntegrationEnv, type IntegrationEnv } from './env';

const RUN = process.env.RUN_INTEGRATION === '1';

// Mock Upstash rate limiter so integration tests focus on real Supabase DB/Storage/RLS
jest.mock('../../src/lib/ratelimit', () => ({
  rateLimit: async () => ({ allowed: true, remaining: 999, resetAfterSecs: 60 }),
  checkBurst: async () => false,
  LIMITS_RL: {
    createNote: { requests: 100, windowSecs: 60 },
    saveNote: { requests: 100, windowSecs: 60 },
    readNote: { requests: 100, windowSecs: 60 },
    deleteNote: { requests: 100, windowSecs: 60 },
    listNotes: { requests: 100, windowSecs: 60 },
    shareNote: { requests: 100, windowSecs: 60 },
    verifyOwner: { requests: 100, windowSecs: 60 },
    reportAbuse: { requests: 100, windowSecs: 60 },
    realtimeTicket: { requests: 100, windowSecs: 60 },
    versions: { requests: 100, windowSecs: 60 },
    uploadImage: { requests: 100, windowSecs: 60 },
    readImage: { requests: 100, windowSecs: 60 },
    deleteImage: { requests: 100, windowSecs: 60 },
    accountAction: { requests: 100, windowSecs: 60 },
  },
}));

const describeIntegration = RUN ? describe : describe.skip;

function makeYjsBase64(text: string): string {
  const doc = new Y.Doc();
  const p = new Y.XmlElement('paragraph');
  p.insert(0, [new Y.XmlText(text)]);
  doc.getXmlFragment('default').insert(0, [p]);
  const b64 = Buffer.from(Y.encodeStateAsUpdate(doc)).toString('base64');
  doc.destroy();
  return b64;
}

function readYjsText(b64: string): string {
  const doc = new Y.Doc();
  Y.applyUpdate(doc, Buffer.from(b64, 'base64'));
  const text = doc.getXmlFragment('default').toString();
  doc.destroy();
  return text;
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

function makeReq(
  url: string,
  init: { method?: string; headers?: Record<string, string>; body?: unknown } = {},
) {
  return new NextRequest(new URL(url, 'http://localhost:3000'), {
    method: init.method ?? 'GET',
    headers: {
      'x-forwarded-for': '203.0.113.50',
      ...(init.body ? { 'content-type': 'application/json' } : {}),
      ...init.headers,
    },
    body: init.body ? JSON.stringify(init.body) : undefined,
  });
}

describeIntegration('Real Supabase integration suite (RUN_INTEGRATION=1)', () => {
  let env: IntegrationEnv;
  let adminDb: SupabaseClient;
  let anonDb: SupabaseClient;

  const createdNoteIds: string[] = [];
  const createdStoragePaths: string[] = [];

  beforeAll(() => {
    env = getIntegrationEnv();

    process.env.NEXT_PUBLIC_SUPABASE_URL = env.url;
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = env.anonKey;
    process.env.SUPABASE_SERVICE_ROLE_KEY = env.serviceRoleKey;
    process.env.CONTENT_ENCRYPTION_KEY = env.contentEncryptionKey;
    process.env.CONTENT_KEY_VERSION = env.contentKeyVersion;
    process.env.SHARE_TOKEN_HMAC_SECRET = env.shareTokenHmacSecret;
    process.env.API_PREFIX = env.apiPrefix;
    process.env.CRON_SECRET = env.cronSecret;

    adminDb = createClient(env.url, env.serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    anonDb = createClient(env.url, env.anonKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
  });

  afterAll(async () => {
    if (createdStoragePaths.length > 0) {
      await adminDb.storage.from(LIMITS.IMAGE_BUCKET).remove(createdStoragePaths);
    }
    if (createdNoteIds.length > 0) {
      await adminDb.from('notes').delete().in('id', createdNoteIds);
    }
  });

  test('migrations 0001-0004 exist in order (and apply cleanly when TEST_DATABASE_URL is set)', () => {
    const migrationsDir = path.resolve(__dirname, '../../supabase/migrations');
    const files = fs.readdirSync(migrationsDir).filter((f) => f.endsWith('.sql')).sort();
    expect(files).toEqual([
      '0001_initial_schema.sql',
      '0002_realtime_epoch.sql',
      '0003_storage_bucket.sql',
      '0004_share_token_enc.sql',
    ]);

    if (env.databaseUrl) {
      // Apply each migration in order using psql against the empty test database
      for (const file of files) {
        execFileSync('psql', [env.databaseUrl, '-v', 'ON_ERROR_STOP=1', '-f', path.join(migrationsDir, file)], {
          stdio: 'pipe',
        });
      }
    }
  });

  test('RLS is closed: anon key cannot select or insert on any table', async () => {
    const tables = ['notes', 'note_versions', 'note_images', 'user_notes', 'reports'] as const;

    for (const table of tables) {
      const sel = await anonDb.from(table).select('*').limit(5);
      // Either denied by RLS/permissions or zero visible rows
      if (!sel.error) {
        expect(sel.data).toEqual([]);
      }
    }

    const fakeId = 'AAAAAAAAAAAAAAAAAAAAAA';
    const inserts = [
      anonDb.from('notes').insert({ id: fakeId, owner_key_hash: '0'.repeat(64) }),
      anonDb.from('note_versions').insert({ note_id: fakeId, content_enc: '\\x00', key_version: 1 }),
      anonDb.from('note_images').insert({
        id: '00000000-0000-0000-0000-000000000001',
        note_id: fakeId,
        storage_path: 'bad/path.png',
        size_bytes: 10,
        mime: 'image/png',
      }),
      anonDb.from('user_notes').insert({
        user_id: '00000000-0000-0000-0000-000000000001',
        note_id: fakeId,
      }),
      anonDb.from('reports').insert({ note_id: fakeId, reason: 'rls-probe' }),
    ];

    for (const p of inserts) {
      const res = await p;
      expect(res.error).not.toBeNull();
    }
  });

  test('note-images bucket is private: public URL fails, signed URL works and expires', async () => {
    const storagePath = `integration/${Date.now()}-${Math.random().toString(36).slice(2)}.png`;
    createdStoragePaths.push(storagePath);

    const png = makeMinimalPng();
    const { error: uploadErr } = await adminDb.storage
      .from(LIMITS.IMAGE_BUCKET)
      .upload(storagePath, png, { contentType: 'image/png', upsert: false });
    expect(uploadErr).toBeNull();

    // Direct public URL must fail
    const { data: pubData } = adminDb.storage.from(LIMITS.IMAGE_BUCKET).getPublicUrl(storagePath);
    const pubRes = await fetch(pubData.publicUrl);
    expect(pubRes.ok).toBe(false);

    // Short-lived signed URL (2 seconds) works immediately
    const { data: signData, error: signErr } = await adminDb.storage
      .from(LIMITS.IMAGE_BUCKET)
      .createSignedUrl(storagePath, 2);
    expect(signErr).toBeNull();
    expect(signData?.signedUrl).toBeTruthy();

    const okRes = await fetch(signData!.signedUrl);
    expect(okRes.status).toBe(200);

    // After expiry, the signed URL must fail
    await new Promise((r) => setTimeout(r, 3200));
    const expiredRes = await fetch(signData!.signedUrl);
    expect(expiredRes.ok).toBe(false);
  }, 15_000);

  test('create/save/load round trip stores encrypted bytes & hashed owner key; share/unshare returns 404', async () => {
    const { POST: notesPost } = await import('../../src/app/api/[prefix]/notes/route');
    const { GET: noteGet, PATCH: notePatch } = await import('../../src/app/api/[prefix]/notes/[id]/route');
    const { POST: ownerVerifyPost } = await import('../../src/app/api/[prefix]/notes/owner/route');
    const { POST: sharePost, DELETE: shareDelete } = await import('../../src/app/api/[prefix]/notes/[id]/share/route');
    const { GET: sharedGet } = await import('../../src/app/api/[prefix]/shared/route');

    const ownerKey = generateOwnerKey();
    const secretText = `IntegrationSecret-${Date.now()}`;
    const createRes = await notesPost(
      makeReq(`http://localhost:3000/api/${env.apiPrefix}/notes`, {
        method: 'POST',
        headers: { 'x-owner-key': ownerKey },
        body: { ownerKey, yjsState: makeYjsBase64(secretText) },
      }),
      { params: Promise.resolve({ prefix: env.apiPrefix }) },
    );
    expect(createRes.status).toBe(201);
    const { id } = (await createRes.json()) as { id: string };
    createdNoteIds.push(id);

    // Inspect raw DB row directly: content is encrypted, owner key is hashed
    const { data: rawRow, error: rawErr } = await adminDb
      .from('notes')
      .select('id, owner_key_hash, content_enc, share_token_hmac, share_token_enc, is_shared')
      .eq('id', id)
      .single();
    expect(rawErr).toBeNull();
    expect(rawRow!.owner_key_hash).toBe(hashOwnerKey(ownerKey));
    expect(rawRow!.owner_key_hash).not.toBe(ownerKey);
    expect(rawRow!.content_enc).toBeTruthy();
    expect(rawRow!.content_enc).not.toContain(secretText);

    // Save additional text and load back
    const editedText = `${secretText}-Updated`;
    const saveRes = await notePatch(
      makeReq(`http://localhost:3000/api/${env.apiPrefix}/notes/${id}`, {
        method: 'PATCH',
        headers: { 'x-owner-key': ownerKey },
        body: { yjsState: makeYjsBase64(editedText) },
      }),
      { params: Promise.resolve({ prefix: env.apiPrefix, id }) },
    );
    expect(saveRes.status).toBe(200);

    const loadRes = await noteGet(
      makeReq(`http://localhost:3000/api/${env.apiPrefix}/notes/${id}`, {
        headers: { 'x-owner-key': ownerKey },
      }),
      { params: Promise.resolve({ prefix: env.apiPrefix, id }) },
    );
    expect(loadRes.status).toBe(200);
    const loadBody = (await loadRes.json()) as { yjsState: string };
    const loadedPlain = readYjsText(loadBody.yjsState);
    expect(loadedPlain).toContain(secretText);
    expect(loadedPlain).toContain(editedText);

    // Share is idempotent, stores encrypted token, and is visible via /o#key
    const s1 = await sharePost(
      makeReq(`http://localhost:3000/api/${env.apiPrefix}/notes/${id}/share`, {
        method: 'POST',
        headers: { 'x-owner-key': ownerKey },
      }),
      { params: Promise.resolve({ prefix: env.apiPrefix, id }) },
    );
    expect(s1.status).toBe(200);
    const { shareToken } = (await s1.json()) as { shareToken: string };

    const s2 = await sharePost(
      makeReq(`http://localhost:3000/api/${env.apiPrefix}/notes/${id}/share`, {
        method: 'POST',
        headers: { 'x-owner-key': ownerKey },
      }),
      { params: Promise.resolve({ prefix: env.apiPrefix, id }) },
    );
    expect(((await s2.json()) as { shareToken: string }).shareToken).toBe(shareToken);

    const { data: sharedRow } = await adminDb
      .from('notes')
      .select('share_token_hmac, share_token_enc')
      .eq('id', id)
      .single();
    expect(sharedRow!.share_token_hmac).toBe(hmacShareToken(shareToken));
    expect(sharedRow!.share_token_enc).toBeTruthy();
    expect(sharedRow!.share_token_enc).not.toContain(shareToken);

    const transferRes = await ownerVerifyPost(
      makeReq(`http://localhost:3000/api/${env.apiPrefix}/notes/owner`, {
        method: 'POST',
        headers: { 'x-owner-key': ownerKey },
      }),
      { params: Promise.resolve({ prefix: env.apiPrefix }) },
    );
    expect(((await transferRes.json()) as { shareToken?: string }).shareToken).toBe(shareToken);

    // Unshare clears both columns and returns generic 404 for old link
    const unshareRes = await shareDelete(
      makeReq(`http://localhost:3000/api/${env.apiPrefix}/notes/${id}/share`, {
        method: 'DELETE',
        headers: { 'x-owner-key': ownerKey },
      }),
      { params: Promise.resolve({ prefix: env.apiPrefix, id }) },
    );
    expect(unshareRes.status).toBe(200);

    const deadRes = await sharedGet(
      makeReq(`http://localhost:3000/api/${env.apiPrefix}/shared`, {
        headers: { 'x-share-token': shareToken },
      }),
      { params: Promise.resolve({ prefix: env.apiPrefix }) },
    );
    expect(deadRes.status).toBe(404);
    expect(await deadRes.json()).toEqual({ error: 'Not found.' });
  }, 20_000);

  test('cron endpoints reject missing and wrong CRON_SECRET with 401', async () => {
    const { GET: housekeeping } = await import('../../src/app/api/cron/housekeeping/route');
    const { GET: keepalive } = await import('../../src/app/api/cron/keepalive/route');

    for (const handler of [housekeeping, keepalive]) {
      const missing = await handler(makeReq('http://localhost:3000/api/cron/keepalive'));
      expect(missing.status).toBe(401);

      const wrong = await handler(
        makeReq('http://localhost:3000/api/cron/keepalive', {
          headers: { authorization: 'Bearer wrong-secret' },
        }),
      );
      expect(wrong.status).toBe(401);
    }
  });
});
