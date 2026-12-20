// ============================================================
// src/app/api/[prefix]/notes/owner/route.ts
//
// POST /api/<prefix>/notes/owner
// Verifies an owner key (sent in x-owner-key header, NEVER URL)
// and returns the note metadata + encrypted-at-rest decrypted content.
// Used by /o#<ownerKey> ("Open on another device").
// ============================================================

import { NextRequest } from 'next/server';
import {
  notFound, tooManyRequests, serverError,
  getIp, getOwnerKey,
} from '@/lib/api-helpers';
import { rateLimit, LIMITS_RL } from '@/lib/ratelimit';
import { decryptContent } from '@/lib/crypto';
import { decodeBytea, decryptNoteShareToken } from '@/lib/note-utils';
import { verifyOwnerByKey } from '@/lib/access';
import { getDb } from '@/lib/db';
import { isPrefixValid } from '@/lib/prefix';

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ prefix: string }> },
) {
  const { prefix } = await params;
  if (!isPrefixValid(prefix)) return notFound();

  const ip = getIp(req);
  const rl = await rateLimit(`verify-owner:ip:${ip}`, LIMITS_RL.verifyOwner);
  if (!rl.allowed) return tooManyRequests();

  const ownerKey = getOwnerKey(req);
  if (!ownerKey) return notFound();

  const db = getDb();
  const note = await verifyOwnerByKey(ownerKey, db);
  if (!note) return notFound();

  let yjsStateB64 = '';
  if (note.content_enc) {
    try {
      const encBuf = decodeBytea(note.content_enc);
      const decrypted = await decryptContent(encBuf, note.key_version);
      yjsStateB64 = Buffer.from(decrypted).toString('base64');
    } catch (e) {
      console.error('[verify-owner] decrypt failed', e);
      return serverError();
    }
  }

  let shareToken: string | undefined;
  if (note.is_shared && note.share_token_enc) {
    try {
      shareToken = (await decryptNoteShareToken(note)) ?? undefined;
    } catch (e) {
      console.warn('[verify-owner] share token decrypt failed', (e as Error).message);
    }
  }

  return Response.json({
    id: note.id,
    title: note.title,
    yjsState: yjsStateB64,
    isShared: note.is_shared,
    ...(shareToken ? { shareToken } : {}),
    updatedAt: note.updated_at,
  });
}
