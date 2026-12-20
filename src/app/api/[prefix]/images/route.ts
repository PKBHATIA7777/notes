// ============================================================
// src/app/api/[prefix]/images/route.ts
//
// POST /api/<prefix>/images
// Upload an image to a private Supabase Storage bucket.
//
// Security order (Plan §3.2 & §3.7):
//   1. Prefix guard → 404
//   2. Rate limit (per IP + per note)
//   3. Validate multipart form & noteId format
//   4. Access check (owner OR share-token visitor) → generic 404
//   5. Size cap + magic-byte verify (JPG/PNG/WebP/GIF only; NEVER SVG) + EXIF strip
//   6. Per-note / per-account quota enforcement
//   7. Randomized storage path + insert note_images + short-lived signed URL
// ============================================================

import { NextRequest, NextResponse } from 'next/server';
import { randomBytes, randomUUID } from 'crypto';
import {
  notFound, tooManyRequests, badRequest, serverError,
  getIp, getOwnerKey, getShareToken, isValidNoteId,
} from '@/lib/api-helpers';
import { rateLimit, LIMITS_RL } from '@/lib/ratelimit';
import { verifyNoteEditorAccess, verifyShareToken } from '@/lib/access';
import { getAuthSession } from '@/lib/auth';
import { enforceTurnstileIfAutomated } from '@/lib/turnstile';
import { validateAndSanitizeImage, ImageValidationError } from '@/lib/image-security';
import { cleanupOrphanedImagesForNote } from '@/lib/image-cleanup';
import { getDb } from '@/lib/db';
import { isPrefixValid } from '@/lib/prefix';
import { LIMITS } from '@/config/limits';

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ prefix: string }> },
) {
  const { prefix } = await params;
  if (!isPrefixValid(prefix)) return notFound();

  const ip = getIp(req);
  const rl = await rateLimit(`upload-img:ip:${ip}`, LIMITS_RL.uploadImage);
  if (!rl.allowed) return tooManyRequests();

  const ts = await enforceTurnstileIfAutomated(req, 'upload', ip);
  if (!ts.ok) return ts.response;

  let formData: FormData;
  try {
    formData = await req.formData();
  } catch {
    return badRequest('Upload must be multipart/form-data.');
  }

  const fileEntry = formData.get('file');
  const noteIdRaw = formData.get('noteId');
  const noteIdParam = typeof noteIdRaw === 'string' && noteIdRaw.length > 0 ? noteIdRaw : null;
  if (noteIdParam !== null && !isValidNoteId(noteIdParam)) {
    return notFound();
  }

  const ownerKey = getOwnerKey(req);
  const shareToken = getShareToken(req);
  const session = await getAuthSession(req);

  const db = getDb();
  let note = null;

  try {
    if (noteIdParam && (ownerKey || session)) {
      const access = await verifyNoteEditorAccess(
        noteIdParam,
        { ownerKey, userId: session?.userId, shareToken },
        db,
      );
      note = access?.note ?? null;
    } else if (shareToken) {
      note = await verifyShareToken(shareToken, db);
      if (note && noteIdParam && note.id !== noteIdParam) {
        return notFound();
      }
    } else {
      return notFound();
    }
  } catch (e) {
    console.error('[image-upload] access check failed', e);
    return serverError();
  }

  if (!note) return notFound();

  const rlNote = await rateLimit(`upload-img:note:${note.id}`, LIMITS_RL.uploadImage);
  if (!rlNote.allowed) return tooManyRequests();

  if (!fileEntry || typeof fileEntry === 'string') {
    return badRequest('No image file provided.');
  }

  // Reject oversized uploads before reading full buffer when size is reported
  if (fileEntry.size > LIMITS.MAX_IMAGE_BYTES) {
    const maxMb = Math.round((LIMITS.MAX_IMAGE_BYTES / (1024 * 1024)) * 10) / 10;
    return NextResponse.json(
      { error: `Image is too large (max ${maxMb} MB).` },
      { status: 413 },
    );
  }

  let rawBuffer: Buffer;
  try {
    const ab = await fileEntry.arrayBuffer();
    rawBuffer = Buffer.from(ab);
  } catch {
    return badRequest('Could not read uploaded file.');
  }

  // Magic-byte type verification + EXIF/metadata stripping
  let sanitized: { buffer: Buffer; mime: string; ext: string };
  try {
    sanitized = validateAndSanitizeImage(rawBuffer);
  } catch (e) {
    if (e instanceof ImageValidationError) {
      return NextResponse.json({ error: e.message }, { status: e.statusCode });
    }
    return badRequest('Invalid image file.');
  }

  // Check storage quota (per-account if signed-in owner, else per-note)
  const quotaResult = await checkQuota(note.id, note.owner_user_id, sanitized.buffer.length, db);
  if (!quotaResult.allowed) {
    // Reclaim expired orphans and re-check once
    await cleanupOrphanedImagesForNote(note.id, db).catch(() => 0);
    const recheck = await checkQuota(note.id, note.owner_user_id, sanitized.buffer.length, db);
    if (!recheck.allowed) {
      return NextResponse.json({ error: recheck.message }, { status: 413 });
    }
  }

  // Randomized storage path (never use user-supplied filename)
  const imageId = randomUUID();
  const storagePath = `${note.id}/${randomBytes(16).toString('hex')}.${sanitized.ext}`;

  let uploadErr = (
    await db.storage.from(LIMITS.IMAGE_BUCKET).upload(storagePath, sanitized.buffer, {
      contentType: sanitized.mime,
      upsert: false,
    })
  ).error;

  // Lazily create private bucket if migration 0003 hasn't been applied yet
  if (uploadErr && /bucket/i.test(uploadErr.message)) {
    await db.storage.createBucket(LIMITS.IMAGE_BUCKET, {
      public: false,
      fileSizeLimit: LIMITS.MAX_IMAGE_BYTES,
      allowedMimeTypes: ['image/jpeg', 'image/png', 'image/webp', 'image/gif'],
    });
    uploadErr = (
      await db.storage.from(LIMITS.IMAGE_BUCKET).upload(storagePath, sanitized.buffer, {
        contentType: sanitized.mime,
        upsert: false,
      })
    ).error;
  }

  if (uploadErr) {
    console.error('[image-upload] storage upload failed', uploadErr.message);
    return serverError();
  }

  const { error: dbErr } = await db.from('note_images').insert({
    id: imageId,
    note_id: note.id,
    storage_path: storagePath,
    size_bytes: sanitized.buffer.length,
    mime: sanitized.mime,
  });

  if (dbErr) {
    console.error('[image-upload] db insert failed', dbErr.message);
    // Clean up orphaned file on DB failure
    await db.storage.from(LIMITS.IMAGE_BUCKET).remove([storagePath]).catch(() => null);
    return serverError();
  }

  const { data: signedData, error: signErr } = await db.storage
    .from(LIMITS.IMAGE_BUCKET)
    .createSignedUrl(storagePath, LIMITS.IMAGE_SIGNED_URL_TTL_SECS);

  if (signErr || !signedData?.signedUrl) {
    console.error('[image-upload] signed url failed', signErr?.message);
    return serverError();
  }

  return NextResponse.json(
    {
      id: imageId,
      mime: sanitized.mime,
      sizeBytes: sanitized.buffer.length,
      signedUrl: signedData.signedUrl,
      expiresIn: LIMITS.IMAGE_SIGNED_URL_TTL_SECS,
    },
    { status: 201 },
  );
}

// ---- Quota helper ------------------------------------------

async function checkQuota(
  noteId: string,
  ownerUserId: string | null,
  newBytes: number,
  db: ReturnType<typeof getDb>,
): Promise<{ allowed: boolean; message?: string }> {
  if (ownerUserId) {
    const { data: userNotes } = await db
      .from('notes')
      .select('id')
      .eq('owner_user_id', ownerUserId);

    const noteIds = Array.from(new Set([noteId, ...(userNotes ?? []).map((n) => n.id)]));
    const { data: rows } = await db
      .from('note_images')
      .select('size_bytes')
      .in('note_id', noteIds);

    const used = (rows ?? []).reduce((sum, r) => sum + (r.size_bytes ?? 0), 0);
    if (used + newBytes > LIMITS.SIGNED_IN_IMAGE_QUOTA_BYTES) {
      return {
        allowed: false,
        message: 'Account image storage quota exceeded (200 MB max).',
      };
    }
    return { allowed: true };
  }

  const { data: rows } = await db
    .from('note_images')
    .select('size_bytes')
    .eq('note_id', noteId);

  const used = (rows ?? []).reduce((sum, r) => sum + (r.size_bytes ?? 0), 0);
  if (used + newBytes > LIMITS.ANON_NOTE_IMAGE_QUOTA_BYTES) {
    return {
      allowed: false,
      message: 'Image storage quota exceeded for this note (20 MB max).',
    };
  }
  return { allowed: true };
}
