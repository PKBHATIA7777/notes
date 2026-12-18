// ============================================================
// src/app/api/[prefix]/images/[imageId]/route.ts
//
// GET    /api/<prefix>/images/<imageId> — issue short-lived signed URL
// DELETE /api/<prefix>/images/<imageId> — delete stored image + DB row
//
// Access check: caller must own the image's note OR hold a valid
// share token for that note. Identical generic 404 otherwise.
// ============================================================

import { NextRequest } from 'next/server';
import { z } from 'zod';
import {
  notFound, tooManyRequests, serverError,
  getIp, getOwnerKey, getShareToken,
} from '@/lib/api-helpers';
import { rateLimit, LIMITS_RL } from '@/lib/ratelimit';
import { verifyNoteEditorAccess } from '@/lib/access';
import { getAuthSession } from '@/lib/auth';
import { getDb } from '@/lib/db';
import { isPrefixValid } from '@/lib/prefix';
import { LIMITS } from '@/config/limits';

const UuidSchema = z.string().uuid();
type RouteParams = { params: Promise<{ prefix: string; imageId: string }> };

async function authorizeImageAccess(
  req: NextRequest,
  imageId: string,
) {
  if (!UuidSchema.safeParse(imageId).success) return null;

  const ownerKey = getOwnerKey(req);
  const shareToken = getShareToken(req);
  const session = await getAuthSession(req);
  if (!ownerKey && !shareToken && !session) return null;

  const db = getDb();
  const { data: image, error: imgErr } = await db
    .from('note_images')
    .select('id, note_id, storage_path, mime')
    .eq('id', imageId)
    .maybeSingle();

  if (imgErr || !image) return null;

  const access = await verifyNoteEditorAccess(
    image.note_id,
    { ownerKey, userId: session?.userId, shareToken },
    db,
  );
  if (!access) return null;
  return { image, db };
}

// ---- GET — issue short-lived signed URL --------------------

export async function GET(req: NextRequest, { params }: RouteParams) {
  const { prefix, imageId } = await params;
  if (!isPrefixValid(prefix)) return notFound();

  const ip = getIp(req);
  const rl = await rateLimit(`read-img:ip:${ip}`, LIMITS_RL.readImage);
  if (!rl.allowed) return tooManyRequests();

  let authorized;
  try {
    authorized = await authorizeImageAccess(req, imageId);
  } catch (e) {
    console.error('[image-get] auth failed', e);
    return serverError();
  }
  if (!authorized) return notFound();

  const { image, db } = authorized;
  const { data: signed, error: signErr } = await db.storage
    .from(LIMITS.IMAGE_BUCKET)
    .createSignedUrl(image.storage_path, LIMITS.IMAGE_SIGNED_URL_TTL_SECS);

  if (signErr || !signed?.signedUrl) {
    console.error('[image-get] signed url failed', signErr?.message);
    return serverError();
  }

  return Response.json({
    signedUrl: signed.signedUrl,
    expiresIn: LIMITS.IMAGE_SIGNED_URL_TTL_SECS,
    mime: image.mime,
  });
}

// ---- DELETE — remove file from storage & DB row ------------

export async function DELETE(req: NextRequest, { params }: RouteParams) {
  const { prefix, imageId } = await params;
  if (!isPrefixValid(prefix)) return notFound();

  const ip = getIp(req);
  const rl = await rateLimit(`del-img:ip:${ip}`, LIMITS_RL.deleteImage);
  if (!rl.allowed) return tooManyRequests();

  let authorized;
  try {
    authorized = await authorizeImageAccess(req, imageId);
  } catch (e) {
    console.error('[image-delete] auth failed', e);
    return serverError();
  }
  if (!authorized) return notFound();

  const { image, db } = authorized;

  const { error: storageErr } = await db.storage
    .from(LIMITS.IMAGE_BUCKET)
    .remove([image.storage_path]);

  if (storageErr) {
    console.warn('[image-delete] storage remove error:', storageErr.message);
  }

  const { error: dbErr } = await db
    .from('note_images')
    .delete()
    .eq('id', image.id);

  if (dbErr) {
    console.error('[image-delete] db delete failed', dbErr.message);
    return serverError();
  }

  return Response.json({ ok: true });
}
