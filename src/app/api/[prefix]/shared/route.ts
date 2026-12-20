// ============================================================
// src/app/api/[prefix]/shared/route.ts
//
// GET   /api/<prefix>/shared  — load shared note (x-share-token header)
// PATCH /api/<prefix>/shared  — save shared note (x-share-token header)
//
// Note: DELETE / share / unshare are intentionally NOT supported here.
// Sending the token in a header prevents it from appearing in API URLs/logs.
// ============================================================

import { NextRequest, after } from 'next/server';
import { z } from 'zod';
import {
  notFound, tooManyRequests, badRequest, serverError,
  parseBody, getIp, getShareToken, payloadTooLarge,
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
import { verifyShareToken } from '@/lib/access';
import { getDb } from '@/lib/db';
import { isPrefixValid } from '@/lib/prefix';
import { LIMITS } from '@/config/limits';

const SaveSchema = z.object({
  yjsState: z.string().max(4_000_000),
  title:    z.string().max(200).optional(),
}).strict();

// ---- GET — load shared note --------------------------------

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ prefix: string }> },
) {
  const { prefix } = await params;
  if (!isPrefixValid(prefix)) return notFound();

  const ip = getIp(req);
  const rl = await rateLimit(`shared-read:ip:${ip}`, LIMITS_RL.readNote);
  if (!rl.allowed) return tooManyRequests();

  const token = getShareToken(req);
  if (!token) return notFound();

  const db = getDb();
  let note;
  try {
    note = await verifyShareToken(token, db);
  } catch (e) {
    console.error('[shared-load] verify failed', e);
    return serverError();
  }
  if (!note) return notFound();

  const touchLastActivity = async () => {
    const { error } = await db.from('notes')
      .update({ last_activity_at: new Date().toISOString() })
      .eq('id', note.id);
    if (error) console.warn('[shared-load] last_activity_at update failed', error.message);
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
      console.error('[shared-load] decrypt failed', e);
      return serverError();
    }
  }

  return Response.json({
    id: note.id,
    title: note.title,
    yjsState: yjsStateB64,
    updatedAt: note.updated_at,
  });
}

// ---- PATCH — save shared note ------------------------------

export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ prefix: string }> },
) {
  const { prefix } = await params;
  if (!isPrefixValid(prefix)) return notFound();

  const ip = getIp(req);
  const rl = await rateLimit(`shared-save:ip:${ip}`, LIMITS_RL.saveNote);
  if (!rl.allowed) return tooManyRequests();

  const token = getShareToken(req);
  if (!token) return notFound();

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
  let note;
  try {
    note = await verifyShareToken(token, db);
  } catch (e) {
    console.error('[shared-save] verify failed', e);
    return serverError();
  }
  if (!note) return notFound();

  const rlNote = await rateLimit(`save:note:${note.id}`, { requests: 30, windowSecs: 60 });
  if (!rlNote.allowed) return tooManyRequests();

  let existingBytes: Uint8Array = new Uint8Array(0);
  if (note.content_enc) {
    try {
      existingBytes = await decryptContent(decodeBytea(note.content_enc), note.key_version);
    } catch (e) {
      console.error('[shared-save] decrypt failed', e);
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

  // Snapshot before visitor edit so owner can restore if vandalised
  if (note.content_enc) {
    await snapshotVersion(note.id, note.content_enc, note.key_version, db).catch((e) =>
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
    console.error('[shared-save] encrypt failed', e);
    return serverError();
  }

  const title = data.title ?? extractTitleFromYjsBytes(mergedBytes);

  const { error: updateErr } = await db.from('notes').update({
    content_enc: contentEncHex,
    key_version: keyVersion,
    ...(reencryptedShareTokenHex !== undefined ? { share_token_enc: reencryptedShareTokenHex } : {}),
    title,
    last_activity_at: new Date().toISOString(),
    ...(note.expires_at !== null
      ? { expires_at: new Date(Date.now() + LIMITS.ANON_NOTE_EXPIRY_DAYS * 86_400_000).toISOString() }
      : {}),
  }).eq('id', note.id);

  if (updateErr) { console.error('[shared-save] db update failed', updateErr.message); return serverError(); }

  return Response.json({
    ok: true,
    yjsState: Buffer.from(mergedBytes).toString('base64'),
    title,
  });
}
