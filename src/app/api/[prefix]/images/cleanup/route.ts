// ============================================================
// src/app/api/[prefix]/images/cleanup/route.ts
//
// POST /api/<prefix>/images/cleanup
// Owner-only opportunistic cleanup of orphaned images for a note.
// ============================================================

import { NextRequest } from 'next/server';
import { z } from 'zod';
import {
  notFound, tooManyRequests, serverError,
  parseBody, getIp, getOwnerKey,
} from '@/lib/api-helpers';
import { rateLimit, LIMITS_RL } from '@/lib/ratelimit';
import { verifyOwnerAccess } from '@/lib/access';
import { getAuthSession } from '@/lib/auth';
import { cleanupOrphanedImagesForNote } from '@/lib/image-cleanup';
import { getDb } from '@/lib/db';
import { isPrefixValid } from '@/lib/prefix';

const CleanupSchema = z.object({
  noteId: z.string().regex(/^[A-Za-z0-9_-]{22}$/),
}).strict();

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ prefix: string }> },
) {
  const { prefix } = await params;
  if (!isPrefixValid(prefix)) return notFound();

  const ip = getIp(req);
  const rl = await rateLimit(`cleanup-img:ip:${ip}`, LIMITS_RL.deleteImage);
  if (!rl.allowed) return tooManyRequests();

  const ownerKey = getOwnerKey(req);
  const session = await getAuthSession(req);
  if (!ownerKey && !session) return notFound();

  const { data, error: parseErr } = await parseBody(req, CleanupSchema);
  if (parseErr) return parseErr;

  const db = getDb();
  const note = await verifyOwnerAccess(data.noteId, { ownerKey, userId: session?.userId }, db);
  if (!note) return notFound();

  try {
    const removed = await cleanupOrphanedImagesForNote(note.id, db);
    return Response.json({ removed });
  } catch (e) {
    console.error('[image-cleanup] failed', e);
    return serverError();
  }
}
