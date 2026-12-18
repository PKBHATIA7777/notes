// ============================================================
// src/app/api/[prefix]/notes/route.ts
//
// POST /api/<prefix>/notes              — create a new note
// POST /api/<prefix>/notes?action=list  — list notes by keys/tokens
// ============================================================

import { NextRequest } from 'next/server';
import { z } from 'zod';
import {
  notFound, tooManyRequests, badRequest, serverError,
  parseBody, getIp, generateNoteId, payloadTooLarge,
} from '@/lib/api-helpers';
import { rateLimit, LIMITS_RL } from '@/lib/ratelimit';
import { hashOwnerKey, hmacShareToken, safeEqual, encryptContent, currentKeyVersion } from '@/lib/crypto';
import { encodeBytea, extractTitleFromYjsBytes } from '@/lib/note-utils';
import { getAuthSession } from '@/lib/auth';
import { enforceTurnstileIfAutomated } from '@/lib/turnstile';
import { getDb } from '@/lib/db';
import { isPrefixValid } from '@/lib/prefix';
import { LIMITS } from '@/config/limits';

// ---- Zod schemas -------------------------------------------

const CreateSchema = z.object({
  ownerKey: z.string().regex(/^[0-9a-f]{64}$/i),
  yjsState: z.string().max(4_000_000),
}).strict();

const ListSchema = z.object({
  items: z.array(
    z.object({
      id: z.string().regex(/^[A-Za-z0-9_-]{22}$/),
      ownerKey: z.string().regex(/^[0-9a-f]{64}$/i),
    }).strict(),
  ).max(200),
  sharedItems: z.array(
    z.object({
      id: z.string().regex(/^[A-Za-z0-9_-]{22}$/),
      shareToken: z.string().regex(/^[A-Za-z0-9_-]{32,64}$/),
    }).strict(),
  ).max(200).optional(),
}).strict();

// ---- POST handler ------------------------------------------

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ prefix: string }> },
) {
  const { prefix } = await params;
  if (!isPrefixValid(prefix)) return notFound();

  const action = req.nextUrl.searchParams.get('action');
  if (action === 'list') {
    return handleList(req);
  }
  return handleCreate(req);
}

// ---- Create note -------------------------------------------

async function handleCreate(req: NextRequest) {
  const ip = getIp(req);

  const rl = await rateLimit(`create:ip:${ip}`, LIMITS_RL.createNote);
  if (!rl.allowed) return tooManyRequests();

  const ts = await enforceTurnstileIfAutomated(req, 'create', ip);
  if (!ts.ok) return ts.response;

  const { data, error } = await parseBody(req, CreateSchema);
  if (error) return error;

  const ownerKey = data.ownerKey.toLowerCase();

  let yjsBytes: Uint8Array;
  try {
    yjsBytes = Buffer.from(data.yjsState, 'base64');
  } catch {
    return badRequest();
  }
  if (yjsBytes.length > LIMITS.MAX_NOTE_BYTES) return payloadTooLarge();

  const title = extractTitleFromYjsBytes(yjsBytes);

  const keyVersion = currentKeyVersion();
  let contentEncHex: string | null = null;
  if (yjsBytes.length > 0) {
    try {
      const enc = await encryptContent(yjsBytes, keyVersion);
      contentEncHex = encodeBytea(enc);
    } catch (e) {
      console.error('[create] encrypt failed', e);
      return serverError();
    }
  }

  const session = await getAuthSession(req);
  const ownerKeyHash = hashOwnerKey(ownerKey);
  const expiresAt = session
    ? null
    : new Date(Date.now() + LIMITS.ANON_NOTE_EXPIRY_DAYS * 86_400_000).toISOString();

  const noteId = generateNoteId();
  const db = getDb();

  const { error: dbErr } = await db.from('notes').insert({
    id: noteId,
    owner_key_hash: ownerKeyHash,
    owner_user_id: session?.userId ?? null,
    title,
    content_enc: contentEncHex,
    key_version: keyVersion,
    is_shared: false,
    expires_at: expiresAt,
    last_activity_at: new Date().toISOString(),
  });

  if (dbErr) {
    console.error('[create] db insert failed', dbErr.message);
    return serverError();
  }

  if (session) {
    await db.from('user_notes').upsert(
      { user_id: session.userId, note_id: noteId },
      { onConflict: 'user_id,note_id' },
    );
  }

  return Response.json({ id: noteId }, { status: 201 });
}

// ---- List notes by owner keys & share tokens ---------------

async function handleList(req: NextRequest) {
  const ip = getIp(req);

  const rl = await rateLimit(`list:ip:${ip}`, LIMITS_RL.listNotes);
  if (!rl.allowed) return tooManyRequests();

  const { data, error } = await parseBody(req, ListSchema);
  if (error) return error;

  const ownerItems = data.items ?? [];
  const sharedItems = data.sharedItems ?? [];

  if (ownerItems.length === 0 && sharedItems.length === 0) {
    return Response.json({ notes: [], sharedNotes: [] });
  }

  const db = getDb();
  const ownerLookups = ownerItems.map((item) => ({
    id: item.id,
    hash: hashOwnerKey(item.ownerKey.toLowerCase()),
  }));
  const sharedLookups = sharedItems.map((item) => ({
    id: item.id,
    hmac: hmacShareToken(item.shareToken),
  }));

  const allIds = Array.from(
    new Set([...ownerLookups.map((l) => l.id), ...sharedLookups.map((l) => l.id)]),
  );

  const { data: rows, error: dbErr } = await db
    .from('notes')
    .select('id, title, updated_at, is_shared, owner_key_hash, share_token_hmac')
    .in('id', allIds);

  if (dbErr) {
    console.error('[list] db error', dbErr.message);
    return serverError();
  }

  const notes = (rows ?? [])
    .filter((row) => {
      const lookup = ownerLookups.find((l) => l.id === row.id);
      if (!lookup || !row.owner_key_hash) return false;
      return safeEqual(lookup.hash, row.owner_key_hash);
    })
    .map((row) => ({
      id: row.id,
      title: row.title,
      updatedAt: row.updated_at,
      isShared: row.is_shared,
    }));

  const sharedNotes = (rows ?? [])
    .filter((row) => {
      const lookup = sharedLookups.find((l) => l.id === row.id);
      if (!lookup || !row.is_shared || !row.share_token_hmac) return false;
      return safeEqual(lookup.hmac, row.share_token_hmac);
    })
    .map((row) => ({
      id: row.id,
      title: row.title,
      updatedAt: row.updated_at,
    }));

  return Response.json({ notes, sharedNotes });
}
