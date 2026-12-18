// ============================================================
// src/app/api/[prefix]/account/saved-shared/route.ts
//
// POST   /api/<prefix>/account/saved-shared — save a shared note to account list
// DELETE /api/<prefix>/account/saved-shared — remove a shared note from account list
// ============================================================

import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import {
  notFound, tooManyRequests, serverError,
  parseBody, getIp, getShareToken,
} from '@/lib/api-helpers';
import { rateLimit, LIMITS_RL } from '@/lib/ratelimit';
import { getAuthSession } from '@/lib/auth';
import { verifyShareToken } from '@/lib/access';
import { getDb } from '@/lib/db';
import { isPrefixValid } from '@/lib/prefix';

const SaveSharedSchema = z.object({
  noteId: z.string().regex(/^[A-Za-z0-9_-]{22}$/),
}).strict();

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ prefix: string }> },
) {
  const { prefix } = await params;
  if (!isPrefixValid(prefix)) return notFound();

  const ip = getIp(req);
  const rl = await rateLimit(`save-shared:ip:${ip}`, LIMITS_RL.accountAction);
  if (!rl.allowed) return tooManyRequests();

  const session = await getAuthSession(req);
  if (!session) {
    return NextResponse.json({ error: 'Authentication required.' }, { status: 401 });
  }

  const shareToken = getShareToken(req);
  if (!shareToken) return notFound();

  const { data, error: parseErr } = await parseBody(req, SaveSharedSchema);
  if (parseErr) return parseErr;

  const db = getDb();
  const note = await verifyShareToken(shareToken, db);
  if (!note || note.id !== data.noteId) return notFound();

  const { error: upsertErr } = await db.from('user_notes').upsert(
    { user_id: session.userId, note_id: note.id },
    { onConflict: 'user_id,note_id' },
  );

  if (upsertErr) {
    console.error('[save-shared] upsert failed', upsertErr.message);
    return serverError();
  }

  return Response.json({ ok: true });
}

export async function DELETE(
  req: NextRequest,
  { params }: { params: Promise<{ prefix: string }> },
) {
  const { prefix } = await params;
  if (!isPrefixValid(prefix)) return notFound();

  const ip = getIp(req);
  const rl = await rateLimit(`del-shared:ip:${ip}`, LIMITS_RL.accountAction);
  if (!rl.allowed) return tooManyRequests();

  const session = await getAuthSession(req);
  if (!session) {
    return NextResponse.json({ error: 'Authentication required.' }, { status: 401 });
  }

  const { data, error: parseErr } = await parseBody(req, SaveSharedSchema);
  if (parseErr) return parseErr;

  const db = getDb();
  await db
    .from('user_notes')
    .delete()
    .eq('user_id', session.userId)
    .eq('note_id', data.noteId);

  return Response.json({ ok: true });
}
