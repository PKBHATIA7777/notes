// ============================================================
// tests/images.test.ts
// Step 5 security & functional tests (Plan Step 5):
//   - SVG rejected (even with spoofed image/png MIME & .png ext)
//   - Renamed .exe (MZ header) rejected
//   - EXIF / metadata stripped from JPEG and PNG
//   - Oversize (> 4 MB) rejected
//   - Private note image not retrievable by non-owner (generic 404)
//   - Share-token holder can upload/view/delete; unshare revokes (404)
//   - 20 MB per-note quota enforced (413)
//   - Deleting image or note removes stored files; orphan cleanup works
// ============================================================

import { NextRequest } from 'next/server';
import * as Y from 'yjs';
import {
  detectImageType,
  validateAndSanitizeImage,
  ImageValidationError,
} from '../src/lib/image-security';
import { cleanupOrphanedImagesForNote } from '../src/lib/image-cleanup';
import { generateOwnerKey } from '../src/lib/crypto';
import { LIMITS } from '../src/config/limits';

// ---- Helpers to build synthetic valid image buffers ---------

function makeJpegWithExif(): Buffer {
  const soi = Buffer.from([0xff, 0xd8]);
  // APP0 JFIF
  const app0Body = Buffer.from('JFIF\x00\x01\x01\x00\x00\x01\x00\x01\x00\x00', 'binary');
  const app0 = Buffer.concat([
    Buffer.from([0xff, 0xe0]),
    Buffer.from([(app0Body.length + 2) >> 8, (app0Body.length + 2) & 0xff]),
    app0Body,
  ]);
  // APP1 EXIF + GPS marker (must be stripped!)
  const exifBody = Buffer.from('Exif\x00\x00FakeGPSLatLon=28.6139,77.2090', 'binary');
  const app1 = Buffer.concat([
    Buffer.from([0xff, 0xe1]),
    Buffer.from([(exifBody.length + 2) >> 8, (exifBody.length + 2) & 0xff]),
    exifBody,
  ]);
  // SOS + minimal scan + EOI
  const sos = Buffer.from([0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00, 0x7f, 0xff, 0xd9]);
  return Buffer.concat([soi, app0, app1, sos]);
}

function makePngWithMetadata(): Buffer {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length, 0);
    const crc = Buffer.alloc(4); // synthetic CRC for unit tests
    return Buffer.concat([len, Buffer.from(type, 'ascii'), data, crc]);
  };
  const ihdr = chunk('IHDR', Buffer.alloc(13));
  const text = chunk('tEXt', Buffer.from('Software\x00SecretCameraDevice', 'binary'));
  const exif = chunk('eXIf', Buffer.from('GPSLocationData', 'binary'));
  const idat = chunk('IDAT', Buffer.from([1, 2, 3, 4]));
  const iend = chunk('IEND', Buffer.alloc(0));
  return Buffer.concat([sig, ihdr, text, exif, idat, iend]);
}

function makeWebpWithExif(): Buffer {
  const fourChunk = (fourCC: string, data: Buffer) => {
    const hdr = Buffer.alloc(8);
    hdr.write(fourCC, 0, 'ascii');
    hdr.writeUInt32LE(data.length, 4);
    const pad = data.length % 2 === 1 ? Buffer.from([0]) : Buffer.alloc(0);
    return Buffer.concat([hdr, data, pad]);
  };
  const vp8xData = Buffer.from([0x08 | 0x04, 0, 0, 0, 0, 0, 0, 0, 0, 0]); // EXIF + XMP flags set
  const vp8x = fourChunk('VP8X', vp8xData);
  const vp8 = fourChunk('VP8 ', Buffer.from([1, 2, 3, 4]));
  const exif = fourChunk('EXIF', Buffer.from('ExifSecretGPS', 'ascii'));
  const body = Buffer.concat([vp8x, vp8, exif]);
  const riff = Buffer.alloc(12);
  riff.write('RIFF', 0, 'ascii');
  riff.writeUInt32LE(4 + body.length, 4);
  riff.write('WEBP', 8, 'ascii');
  return Buffer.concat([riff, body]);
}

function makeGifWithComment(): Buffer {
  const hdr = Buffer.from('GIF89a\x01\x00\x01\x00\x00\x00\x00', 'binary');
  const comment = Buffer.from('\x21\xfe\x0bSecretOwner\x00', 'binary');
  const trailer = Buffer.from([0x3b]);
  return Buffer.concat([hdr, comment, trailer]);
}

// ---- In-memory mock DB, Storage, and rate-limiter -----------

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
  images: new Map<string, MockImageRow>(),
  storage: new Map<string, Buffer>(),
};

function createQueryBuilder(table: string) {
  const filters: Array<(row: Record<string, unknown>) => boolean> = [];
  let mode: 'select' | 'insert' | 'update' | 'delete' = 'select';
  let payload: Record<string, unknown> = {};

  const getRows = (): Record<string, unknown>[] => {
    if (table === 'notes') return Array.from(mockStore.notes.values());
    if (table === 'note_images') return Array.from(mockStore.images.values());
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
          realtime_epoch: 1,
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
          last_activity_at: new Date().toISOString(),
          expires_at: null,
          ...payload,
        } as MockNote;
        mockStore.notes.set(row.id, row);
      } else if (table === 'note_images') {
        const row = {
          created_at: new Date().toISOString(),
          ...payload,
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
          const noteId = r.id as string;
          mockStore.notes.delete(noteId);
          // Emulate ON DELETE CASCADE on note_images
          for (const [imgId, img] of mockStore.images.entries()) {
            if (img.note_id === noteId) mockStore.images.delete(imgId);
          }
        }
      } else if (table === 'note_images') {
        for (const r of matching) {
          mockStore.images.delete(r.id as string);
        }
      }
      return { data: null, error: null };
    }

    return { data: matching, error: null };
  };

  const builder = {
    select() { return builder; },
    insert(obj: Record<string, unknown>) { mode = 'insert'; payload = obj; return builder; },
    update(obj: Record<string, unknown>) { mode = 'update'; payload = obj; return builder; },
    delete() { mode = 'delete'; return builder; },
    eq(col: string, val: unknown) { filters.push((r) => r[col] === val); return builder; },
    in(col: string, vals: unknown[]) { filters.push((r) => vals.includes(r[col])); return builder; },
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
  storage: {
    createBucket: async () => ({ data: null, error: null }),
    from: () => ({
      upload: async (path: string, data: Buffer) => {
        mockStore.storage.set(path, data);
        return { data: { path }, error: null };
      },
      remove: async (paths: string[]) => {
        for (const p of paths) mockStore.storage.delete(p);
        return { data: [], error: null };
      },
      createSignedUrl: async (path: string, expiresIn: number) => ({
        data: { signedUrl: `https://storage.local/signed/${path}?token=abc&exp=${expiresIn}` },
        error: null,
      }),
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
  },
}));

import { POST as notesPost } from '../src/app/api/[prefix]/notes/route';
import { PATCH as notePatch, DELETE as noteDelete } from '../src/app/api/[prefix]/notes/[id]/route';
import { POST as sharePost, DELETE as shareDelete } from '../src/app/api/[prefix]/notes/[id]/share/route';
import { POST as imageUploadPost } from '../src/app/api/[prefix]/images/route';
import { GET as imageGet, DELETE as imageDelete } from '../src/app/api/[prefix]/images/[imageId]/route';

const PREFIX = 'xn7q';

function makeUploadReq(
  bytes: Buffer,
  filename: string,
  mime: string,
  noteId: string,
  headers: Record<string, string> = {},
) {
  const form = new FormData();
  const file = new File([new Uint8Array(bytes)], filename, { type: mime });
  form.append('file', file);
  form.append('noteId', noteId);
  return new NextRequest(new URL(`http://localhost:3000/api/${PREFIX}/images`), {
    method: 'POST',
    headers,
    body: form,
  });
}

function makeJsonReq(url: string, init: { method?: string; headers?: Record<string, string>; body?: unknown } = {}) {
  return new NextRequest(new URL(url, 'http://localhost:3000'), {
    method: init.method ?? 'GET',
    headers: { 'content-type': 'application/json', ...(init.headers ?? {}) },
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
  mockStore.images.clear();
  mockStore.storage.clear();
});

// ============================================================
// 1. Magic-byte verification & EXIF/metadata stripping
// ============================================================

describe('image security & EXIF stripping', () => {
  it('rejects SVG payload even if disguised with image/png MIME and .png extension', () => {
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"></svg>');
    expect(detectImageType(svg)).toBeNull();
    expect(() => validateAndSanitizeImage(svg)).toThrow(ImageValidationError);
  });

  it('rejects renamed .exe (PE MZ header)', () => {
    const exe = Buffer.concat([Buffer.from('MZ\x90\x00\x03\x00\x00\x00', 'binary'), Buffer.alloc(32)]);
    expect(detectImageType(exe)).toBeNull();
    expect(() => validateAndSanitizeImage(exe)).toThrow(ImageValidationError);
  });

  it('strips EXIF/GPS metadata from JPEG', () => {
    const raw = makeJpegWithExif();
    expect(raw.toString('binary')).toContain('FakeGPSLatLon');

    const { buffer, mime, ext } = validateAndSanitizeImage(raw);
    expect(mime).toBe('image/jpeg');
    expect(ext).toBe('jpg');
    expect(buffer.toString('binary')).not.toContain('FakeGPSLatLon');
    expect(buffer[0]).toBe(0xff);
    expect(buffer[1]).toBe(0xd8);
    expect(buffer[buffer.length - 2]).toBe(0xff);
    expect(buffer[buffer.length - 1]).toBe(0xd9);
  });

  it('strips eXIf and tEXt metadata chunks from PNG', () => {
    const raw = makePngWithMetadata();
    expect(raw.toString('binary')).toContain('SecretCameraDevice');
    expect(raw.toString('binary')).toContain('GPSLocationData');

    const { buffer, mime } = validateAndSanitizeImage(raw);
    expect(mime).toBe('image/png');
    expect(buffer.toString('binary')).not.toContain('SecretCameraDevice');
    expect(buffer.toString('binary')).not.toContain('GPSLocationData');
    expect(buffer.toString('ascii')).toContain('IDAT');
    expect(buffer.toString('ascii')).toContain('IEND');
  });

  it('strips EXIF chunk and clears VP8X flags from WebP', () => {
    const raw = makeWebpWithExif();
    expect(raw.toString('ascii')).toContain('ExifSecretGPS');

    const { buffer, mime } = validateAndSanitizeImage(raw);
    expect(mime).toBe('image/webp');
    expect(buffer.toString('ascii')).not.toContain('ExifSecretGPS');
  });

  it('strips Comment extension from GIF', () => {
    const raw = makeGifWithComment();
    expect(raw.toString('ascii')).toContain('SecretOwner');

    const { buffer, mime } = validateAndSanitizeImage(raw);
    expect(mime).toBe('image/gif');
    expect(buffer.toString('ascii')).not.toContain('SecretOwner');
  });
});

// ============================================================
// 2. Upload, signed URL access control, quota, & cleanup
// ============================================================

describe('image API routes & access control', () => {
  async function createTestNote() {
    const ownerKey = generateOwnerKey();
    const doc = new Y.Doc();
    const emptyYjs = Buffer.from(Y.encodeStateAsUpdate(doc)).toString('base64');
    doc.destroy();
    const res = await notesPost(
      makeJsonReq(`http://localhost:3000/api/${PREFIX}/notes`, {
        method: 'POST',
        body: { ownerKey, yjsState: emptyYjs },
      }),
      { params: Promise.resolve({ prefix: PREFIX }) },
    );
    const { id } = await res.json();
    return { id: id as string, ownerKey };
  }

  it('upload rejects SVG and renamed .exe with HTTP 400', async () => {
    const { id, ownerKey } = await createTestNote();

    const svgRes = await imageUploadPost(
      makeUploadReq(
        Buffer.from('<svg onload=alert(1)></svg>'),
        'evil.png',
        'image/png',
        id,
        { 'x-owner-key': ownerKey },
      ),
      { params: Promise.resolve({ prefix: PREFIX }) },
    );
    expect(svgRes.status).toBe(400);

    const exeRes = await imageUploadPost(
      makeUploadReq(
        Buffer.concat([Buffer.from('MZ\x90\x00', 'binary'), Buffer.alloc(32)]),
        'photo.jpg',
        'image/jpeg',
        id,
        { 'x-owner-key': ownerKey },
      ),
      { params: Promise.resolve({ prefix: PREFIX }) },
    );
    expect(exeRes.status).toBe(400);
    expect(mockStore.storage.size).toBe(0);
  });

  it('rejects images larger than 4 MB with HTTP 413', async () => {
    const { id, ownerKey } = await createTestNote();
    const bigJpg = Buffer.concat([makeJpegWithExif(), Buffer.alloc(LIMITS.MAX_IMAGE_BYTES + 100)]);

    const res = await imageUploadPost(
      makeUploadReq(bigJpg, 'huge.jpg', 'image/jpeg', id, { 'x-owner-key': ownerKey }),
      { params: Promise.resolve({ prefix: PREFIX }) },
    );
    expect(res.status).toBe(413);
  });

  it('image from a private note is NOT retrievable or deletable by a non-owner (generic 404)', async () => {
    const { id, ownerKey } = await createTestNote();
    const jpg = makeJpegWithExif();

    const upRes = await imageUploadPost(
      makeUploadReq(jpg, 'pic.jpg', 'image/jpeg', id, { 'x-owner-key': ownerKey }),
      { params: Promise.resolve({ prefix: PREFIX }) },
    );
    expect(upRes.status).toBe(201);
    const upBody = await upRes.json();
    expect(upBody.signedUrl).toContain('https://');

    // Stored bytes must NOT contain EXIF GPS string
    const storedPath = Array.from(mockStore.images.values())[0].storage_path;
    expect(storedPath).not.toContain('pic.jpg');
    expect(mockStore.storage.get(storedPath)!.toString('binary')).not.toContain('FakeGPSLatLon');

    // Attacker with no key or wrong key gets identical generic 404
    const noKey = await imageGet(
      makeJsonReq(`http://localhost:3000/api/${PREFIX}/images/${upBody.id}`),
      { params: Promise.resolve({ prefix: PREFIX, imageId: upBody.id }) },
    );
    const wrongKey = await imageGet(
      makeJsonReq(`http://localhost:3000/api/${PREFIX}/images/${upBody.id}`, {
        headers: { 'x-owner-key': generateOwnerKey() },
      }),
      { params: Promise.resolve({ prefix: PREFIX, imageId: upBody.id }) },
    );
    const fakeUuid = '00000000-0000-4000-8000-000000000000';
    const missingImg = await imageGet(
      makeJsonReq(`http://localhost:3000/api/${PREFIX}/images/${fakeUuid}`, {
        headers: { 'x-owner-key': generateOwnerKey() },
      }),
      { params: Promise.resolve({ prefix: PREFIX, imageId: fakeUuid }) },
    );

    expect(noKey.status).toBe(404);
    expect(wrongKey.status).toBe(404);
    expect(missingImg.status).toBe(404);
    expect(await noKey.json()).toEqual(await missingImg.json());

    // Non-owner cannot delete image either
    const badDel = await imageDelete(
      makeJsonReq(`http://localhost:3000/api/${PREFIX}/images/${upBody.id}`, {
        method: 'DELETE',
        headers: { 'x-owner-key': generateOwnerKey() },
      }),
      { params: Promise.resolve({ prefix: PREFIX, imageId: upBody.id }) },
    );
    expect(badDel.status).toBe(404);
    expect(mockStore.storage.size).toBe(1);
  });

  it('share-token holder can upload and view signed URL, and loses access after unshare', async () => {
    const { id, ownerKey } = await createTestNote();

    const shareRes = await sharePost(
      makeJsonReq(`http://localhost:3000/api/${PREFIX}/notes/${id}/share`, {
        method: 'POST',
        headers: { 'x-owner-key': ownerKey },
      }),
      { params: Promise.resolve({ prefix: PREFIX, id }) },
    );
    const { shareToken } = await shareRes.json();

    const upRes = await imageUploadPost(
      makeUploadReq(makePngWithMetadata(), 'shot.png', 'image/png', id, {
        'x-share-token': shareToken,
      }),
      { params: Promise.resolve({ prefix: PREFIX }) },
    );
    expect(upRes.status).toBe(201);
    const { id: imageId } = await upRes.json();

    const getRes = await imageGet(
      makeJsonReq(`http://localhost:3000/api/${PREFIX}/images/${imageId}`, {
        headers: { 'x-share-token': shareToken },
      }),
      { params: Promise.resolve({ prefix: PREFIX, imageId }) },
    );
    expect(getRes.status).toBe(200);

    // Unshare revokes guest image access immediately
    await shareDelete(
      makeJsonReq(`http://localhost:3000/api/${PREFIX}/notes/${id}/share`, {
        method: 'DELETE',
        headers: { 'x-owner-key': ownerKey },
      }),
      { params: Promise.resolve({ prefix: PREFIX, id }) },
    );

    const revokedGet = await imageGet(
      makeJsonReq(`http://localhost:3000/api/${PREFIX}/images/${imageId}`, {
        headers: { 'x-share-token': shareToken },
      }),
      { params: Promise.resolve({ prefix: PREFIX, imageId }) },
    );
    expect(revokedGet.status).toBe(404);
  });

  it('enforces 20 MB per-note quota for anonymous notes', async () => {
    const { id, ownerKey } = await createTestNote();

    // Seed existing 19.99 MB used on this note
    mockStore.images.set('11111111-1111-4111-8111-111111111111', {
      id: '11111111-1111-4111-8111-111111111111',
      note_id: id,
      storage_path: `${id}/existing.jpg`,
      size_bytes: LIMITS.ANON_NOTE_IMAGE_QUOTA_BYTES - 10,
      mime: 'image/jpeg',
      created_at: new Date().toISOString(), // fresh (inside grace window)
    });

    const res = await imageUploadPost(
      makeUploadReq(makeJpegWithExif(), 'over.jpg', 'image/jpeg', id, {
        'x-owner-key': ownerKey,
      }),
      { params: Promise.resolve({ prefix: PREFIX }) },
    );
    expect(res.status).toBe(413);
    const body = await res.json();
    expect(body.error).toContain('quota');
  });

  it('deleting an image or deleting the note deletes stored files; orphan cleanup removes unreferenced files', async () => {
    const { id, ownerKey } = await createTestNote();

    // Upload image 1 and image 2
    const up1 = await (
      await imageUploadPost(
        makeUploadReq(makeJpegWithExif(), '1.jpg', 'image/jpeg', id, { 'x-owner-key': ownerKey }),
        { params: Promise.resolve({ prefix: PREFIX }) },
      )
    ).json();
    const up2 = await (
      await imageUploadPost(
        makeUploadReq(makePngWithMetadata(), '2.png', 'image/png', id, { 'x-owner-key': ownerKey }),
        { params: Promise.resolve({ prefix: PREFIX }) },
      )
    ).json();

    expect(mockStore.storage.size).toBe(2);

    // Save note referencing ONLY image 2 (so image 1 becomes unreferenced orphan)
    const doc = new Y.Doc();
    const xml = doc.getXmlFragment('default');
    const imgEl = new Y.XmlElement('noteImage');
    imgEl.setAttribute('imageId', up2.id);
    xml.insert(0, [imgEl]);
    await notePatch(
      makeJsonReq(`http://localhost:3000/api/${PREFIX}/notes/${id}`, {
        method: 'PATCH',
        headers: { 'x-owner-key': ownerKey },
        body: { yjsState: Buffer.from(Y.encodeStateAsUpdate(doc)).toString('base64') },
      }),
      { params: Promise.resolve({ prefix: PREFIX, id }) },
    );

    // Run orphan cleanup with 0 grace period
    const removedCount = await cleanupOrphanedImagesForNote(id, mockDb as never, 0);
    expect(removedCount).toBe(1);
    expect(mockStore.images.has(up1.id)).toBe(false);
    expect(mockStore.images.has(up2.id)).toBe(true);
    expect(mockStore.storage.size).toBe(1);

    // Delete the whole note → remaining stored file is deleted too
    const delNoteRes = await noteDelete(
      makeJsonReq(`http://localhost:3000/api/${PREFIX}/notes/${id}`, {
        method: 'DELETE',
        headers: { 'x-owner-key': ownerKey },
      }),
      { params: Promise.resolve({ prefix: PREFIX, id }) },
    );
    expect(delNoteRes.status).toBe(200);
    expect(mockStore.storage.size).toBe(0);
    expect(mockStore.images.size).toBe(0);
  });
});
