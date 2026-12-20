// ============================================================
// src/app/api/[prefix]/notes/[id]/share/route.ts
//
// POST   /api/<prefix>/notes/<id>/share  — enable sharing (owner only)
// DELETE /api/<prefix>/notes/<id>/share  — unshare (owner only; kills token)
// ============================================================

import { NextRequest } from 'next/server';
import {
  notFound, tooManyRequests, serverError,
  getIp, getOwnerKey, isValidNoteId,
} from '@/lib/api-helpers';
import { rateLimit, LIMITS_RL } from '@/lib/ratelimit';
import { generateShareToken, hmacShareToken, encryptContent, currentKeyVersion } from '@/lib/crypto';
import { encodeBytea, decryptNoteShareToken } from '@/lib/note-utils';
import { verifyOwnerAccess } from '@/lib/access';
import { getAuthSession } from '@/lib/auth';
import { broadcastNoteEvent } from '@/lib/realtime';
import { getDb } from '@/lib/db';
import { isPrefixValid } from '@/lib/prefix';

type RouteParams = { params: Promise<{ prefix: string; id: string }> };

// ---- POST — share note (owner only) ------------------------

export async function POST(req: NextRequest, { params }: RouteParams) {
  const { prefix, id } = await params;
  if (!isPrefixValid(prefix)) return notFound();
  if (!isValidNoteId(id)) return notFound();

  const ip = getIp(req);
  const rl = await rateLimit(`share:ip:${ip}`, LIMITS_RL.shareNote);
  if (!rl.allowed) return tooManyRequests();

  const rlNote = await rateLimit(`share:note:${id}`, { requests: 10, windowSecs: 60 });
  if (!rlNote.allowed) return tooManyRequests();

  const ownerKey = getOwnerKey(req);
  const session = await getAuthSession(req);
  if (!ownerKey && !session) return notFound();

  const db = getDb();
  const note = await verifyOwnerAccess(id, { ownerKey, userId: session?.userId }, db);
  if (!note) return notFound();

  // Idempotent: if already shared and encrypted token exists, return the same token
  // without rotating the link or killing existing visitors' access.
  if (note.is_shared && note.share_token_enc) {
    try {
      const existingToken = await decryptNoteShareToken(note);
      if (existingToken) {
        return Response.json({ shareToken: existingToken, isShared: true });
      }
    } catch (e) {
      console.error('[share] decrypt existing token failed', e);
      return serverError();
    }
  }

  // Generate fresh high-entropy token; store HMAC for lookups AND AES-256-GCM
  // encrypted copy (using the note's key_version so content_enc and share_token_enc
  // stay aligned) so the owner can view the link from any device.
  const shareToken = generateShareToken();
  const keyVersion = note.content_enc ? note.key_version : currentKeyVersion();
  let tokenHmac: string;
  let tokenEncHex: string;
  try {
    tokenHmac = hmacShareToken(shareToken);
    tokenEncHex = encodeBytea(await encryptContent(Buffer.from(shareToken, 'utf8'), keyVersion));
  } catch (e) {
    console.error('[share] crypto failed', e);
    return serverError();
  }

  const wasLegacyShared = Boolean(note.is_shared);
  const oldEpoch = note.realtime_epoch ?? 1;

  const { error: updateErr } = await db
    .from('notes')
    .update({
      is_shared: true,
      share_token_hmac: tokenHmac,
      share_token_enc: tokenEncHex,
      key_version: keyVersion,
      ...(wasLegacyShared ? { realtime_epoch: oldEpoch + 1 } : {}),
      last_activity_at: new Date().toISOString(),
    })
    .eq('id', id);

  if (updateErr) {
    console.error('[share] db update failed', updateErr.message);
    return serverError();
  }

  if (wasLegacyShared) {
    await broadcastNoteEvent(id, oldEpoch, 'revoked', { reason: 'unshared' });
  }

  return Response.json({ shareToken, isShared: true });
}

// ---- DELETE — unshare note (owner only) --------------------

export async function DELETE(req: NextRequest, { params }: RouteParams) {
  const { prefix, id } = await params;
  if (!isPrefixValid(prefix)) return notFound();
  if (!isValidNoteId(id)) return notFound();

  const ip = getIp(req);
  const rl = await rateLimit(`unshare:ip:${ip}`, LIMITS_RL.shareNote);
  if (!rl.allowed) return tooManyRequests();

  const ownerKey = getOwnerKey(req);
  const session = await getAuthSession(req);
  if (!ownerKey && !session) return notFound();

  const db = getDb();
  const note = await verifyOwnerAccess(id, { ownerKey, userId: session?.userId }, db);
  if (!note) return notFound();

  const oldEpoch = note.realtime_epoch ?? 1;
  const newEpoch = oldEpoch + 1;

  // Permanently clear share_token_hmac & share_token_enc and rotate realtime_epoch
  const { error: updateErr } = await db
    .from('notes')
    .update({
      is_shared: false,
      share_token_hmac: null,
      share_token_enc: null,
      realtime_epoch: newEpoch,
      last_activity_at: new Date().toISOString(),
    })
    .eq('id', id);

  if (updateErr) {
    console.error('[unshare] db update failed', updateErr.message);
    return serverError();
  }

  // Immediately kick connected guests on the old channel
  await broadcastNoteEvent(id, oldEpoch, 'revoked', { reason: 'unshared' });

  return Response.json({ isShared: false });
}
