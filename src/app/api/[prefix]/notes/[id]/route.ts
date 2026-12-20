// ============================================================
// src/app/api/[prefix]/notes/[id]/route.ts
//
// GET    /api/<prefix>/notes/<id>  — load note (owner only)
// PATCH  /api/<prefix>/notes/<id>  — save Yjs state (owner only)
// DELETE /api/<prefix>/notes/<id>  — delete note (owner only)
// ============================================================

import { NextRequest, after } from 'next/server';
import { z } from 'zod';
import {
  notFound, tooManyRequests, badRequest, serverError,
  parseBody, getIp, getOwnerKey, payloadTooLarge, isValidNoteId,
} from '@/lib/api-helpers';
import { rateLimit, LIMITS_RL } from '@/lib/ratelimit';
import { encryptContent, decryptContent, currentKeyVersion } from '@/lib/crypto';
import {
  encodeBytea,
  decodeBytea,
  extractTitleFromYjsBytes,
  snapshotVersion,
  mergeYjsStates,
  decryptNoteShareToken,
} from '@/lib/note-utils';
import { verifyOwnerAccess, verifyNoteEditorAccess } from '@/lib/access';
import { getAuthSession } from '@/lib/auth';
import { broadcastNoteEvent } from '@/lib/realtime';
import { deleteNoteStorageFiles } from '@/lib/image-cleanup';
import { getDb } from '@/lib/db';
import { isPrefixValid } from '@/lib/prefix';
import { LIMITS } from '@/config/limits';

const SaveSchema = z.object({
  yjsState: z.string().max(4_000_000),
  title:    z.string().max(200).optional(),
}).strict();

type RouteParams = { params: Promise<{ prefix: string; id: string }> };

// ---- GET — load note (owner only) --------------------------

export async function GET(req: NextRequest, { params }: RouteParams) {
  const { prefix, id } = await params;
  if (!isPrefixValid(prefix)) return notFound();
  if (!isValidNoteId(id)) return notFound();

  const ip = getIp(req);
  const rl = await rateLimit(`read:ip:${ip}`, LIMITS_RL.readNote);
  if (!rl.allowed) return tooManyRequests();

  const rlNote = await rateLimit(`read:note:${id}`, { requests: 60, windowSecs: 60 });
  if (!rlNote.allowed) return tooManyRequests();

  const ownerKey = getOwnerKey(req);
  const session = await getAuthSession(req);
  if (!ownerKey && !session) return notFound();

  const db = getDb();
  const access = await verifyNoteEditorAccess(
    id,
    { ownerKey, userId: session?.userId },
    db,
  );
  if (!access) return notFound();
  const { note, role } = access;

  const touchLastActivity = async () => {
    const { error } = await db.from('notes')
      .update({ last_activity_at: new Date().toISOString() })
      .eq('id', id);
    if (error) console.warn('[load] last_activity_at update failed', error.message);
  };
  try {
    after(touchLastActivity);
  } catch {
    // Outside a Next.js request scope (e.g. unit tests), await directly.
    await touchLastActivity();
  }

  let yjsStateB64 = '';
  if (note.content_enc) {
    try {
      const encBuf = decodeBytea(note.content_enc);
      const decrypted = await decryptContent(encBuf, note.key_version);
      yjsStateB64 = Buffer.from(decrypted).toString('base64');
    } catch (e) {
      console.error('[load] decrypt failed', e);
      return serverError();
    }
  }

  let shareToken: string | undefined;
  if (role === 'owner' && note.is_shared && note.share_token_enc) {
    try {
      shareToken = (await decryptNoteShareToken(note)) ?? undefined;
    } catch (e) {
      console.warn('[load] share token decrypt failed', (e as Error).message);
    }
  }

  return Response.json({
    id: note.id,
    title: note.title,
    yjsState: yjsStateB64,
    isShared: note.is_shared,
    role,
    ...(role === 'owner' && shareToken ? { shareToken } : {}),
    updatedAt: note.updated_at,
    createdAt: note.created_at,
    expiresAt: note.expires_at,
  });
}

// ---- PATCH — save Yjs state (owner only) -------------------

export async function PATCH(req: NextRequest, { params }: RouteParams) {
  const { prefix, id } = await params;
  if (!isPrefixValid(prefix)) return notFound();
  if (!isValidNoteId(id)) return notFound();

  const ip = getIp(req);
  const rl = await rateLimit(`save:ip:${ip}`, LIMITS_RL.saveNote);
  if (!rl.allowed) return tooManyRequests();

  const rlNote = await rateLimit(`save:note:${id}`, { requests: 30, windowSecs: 60 });
  if (!rlNote.allowed) return tooManyRequests();

  const ownerKey = getOwnerKey(req);
  const session = await getAuthSession(req);
  if (!ownerKey && !session) return notFound();

  const { data, error: parseErr } = await parseBody(req, SaveSchema);
  if (parseErr) return parseErr;

  let yjsBytes: Uint8Array;
  try {
    yjsBytes = Buffer.from(data.yjsState, 'base64');
  } catch {
    return badRequest();
  }
  if (yjsBytes.length > LIMITS.MAX_NOTE_BYTES) return payloadTooLarge();

  const db = getDb();
  const access = await verifyNoteEditorAccess(
    id,
    { ownerKey, userId: session?.userId },
    db,
  );
  if (!access) return notFound();
  const { note } = access;

  let existingBytes: Uint8Array = new Uint8Array(0);
  if (note.content_enc) {
    try {
      existingBytes = await decryptContent(decodeBytea(note.content_enc), note.key_version);
    } catch (e) {
      console.error('[save] decrypt failed', e);
      return serverError();
    }
  }

  let mergedBytes: Uint8Array;
  try {
    mergedBytes = mergeYjsStates(existingBytes, yjsBytes);
  } catch {
    return badRequest();
  }
  if (mergedBytes.length > LIMITS.MAX_NOTE_BYTES) return payloadTooLarge();

  if (note.content_enc) {
    await snapshotVersion(id, note.content_enc, note.key_version, db).catch((e) =>
      console.warn('[snapshot] failed', e),
    );
  }

  const keyVersion = currentKeyVersion();
  let contentEncHex: string;
  let reencryptedShareTokenHex: string | undefined;
  try {
    const contentEnc = await encryptContent(mergedBytes, keyVersion);
    contentEncHex = encodeBytea(contentEnc);
    if (note.is_shared && note.share_token_enc && note.key_version !== keyVersion) {
      const existingToken = await decryptNoteShareToken(note);
      if (existingToken) {
        reencryptedShareTokenHex = encodeBytea(
          await encryptContent(Buffer.from(existingToken, 'utf8'), keyVersion),
        );
      }
    }
  } catch (e) {
    console.error('[save] encrypt failed', e);
    return serverError();
  }

  const title = data.title ?? extractTitleFromYjsBytes(mergedBytes);

  const { error: updateErr } = await db.from('notes').update({
    content_enc: contentEncHex,
    key_version: keyVersion,
    ...(reencryptedShareTokenHex !== undefined ? { share_token_enc: reencryptedShareTokenHex } : {}),
    title,
    last_activity_at: new Date().toISOString(),
    ...(note.owner_user_id === null && note.expires_at !== null
      ? { expires_at: new Date(Date.now() + LIMITS.ANON_NOTE_EXPIRY_DAYS * 86_400_000).toISOString() }
      : {}),
  }).eq('id', id);

  if (updateErr) { console.error('[save] db update failed', updateErr.message); return serverError(); }

  return Response.json({
    ok: true,
    yjsState: Buffer.from(mergedBytes).toString('base64'),
    title,
  });
}

// ---- DELETE — owner only -----------------------------------

export async function DELETE(req: NextRequest, { params }: RouteParams) {
  const { prefix, id } = await params;
  if (!isPrefixValid(prefix)) return notFound();
  if (!isValidNoteId(id)) return notFound();

  const ip = getIp(req);
  const rl = await rateLimit(`delete:ip:${ip}`, LIMITS_RL.deleteNote);
  if (!rl.allowed) return tooManyRequests();

  const ownerKey = getOwnerKey(req);
  const session = await getAuthSession(req);
  if (!ownerKey && !session) return notFound();

  const db = getDb();
  const note = await verifyOwnerAccess(id, { ownerKey, userId: session?.userId }, db);
  if (!note) return notFound();

  const oldEpoch = note.realtime_epoch ?? 1;

  // Delete all stored images for this note before cascade-deleting the row
  await deleteNoteStorageFiles(id, db).catch((e) =>
    console.warn('[delete] storage cleanup failed:', (e as Error).message),
  );

  const { error: delErr } = await db.from('notes').delete().eq('id', id);
  if (delErr) { console.error('[delete] db delete failed', delErr.message); return serverError(); }

  await broadcastNoteEvent(id, oldEpoch, 'revoked', { reason: 'deleted' });

  return Response.json({ ok: true });
}
