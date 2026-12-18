// ============================================================
// src/app/api/[prefix]/account/route.ts
//
// DELETE /api/<prefix>/account
// Deletes the signed-in user's account, ALL their owned notes,
// their note versions, their stored image files, and their user_notes links.
// ============================================================

import { NextRequest, NextResponse } from 'next/server';
import { notFound, tooManyRequests, serverError, getIp } from '@/lib/api-helpers';
import { rateLimit, LIMITS_RL } from '@/lib/ratelimit';
import { getAuthSession } from '@/lib/auth';
import { deleteNoteStorageFiles } from '@/lib/image-cleanup';
import { broadcastNoteEvent } from '@/lib/realtime';
import { getDb } from '@/lib/db';
import { isPrefixValid } from '@/lib/prefix';

export async function DELETE(
  req: NextRequest,
  { params }: { params: Promise<{ prefix: string }> },
) {
  const { prefix } = await params;
  if (!isPrefixValid(prefix)) return notFound();

  const ip = getIp(req);
  const rl = await rateLimit(`del-account:ip:${ip}`, LIMITS_RL.accountAction);
  if (!rl.allowed) return tooManyRequests();

  const session = await getAuthSession(req);
  if (!session) {
    return NextResponse.json({ error: 'Authentication required.' }, { status: 401 });
  }

  const db = getDb();

  // 1. Find all owned notes so we can remove stored images & broadcast revocation
  const { data: ownedNotes, error: fetchErr } = await db
    .from('notes')
    .select('id, realtime_epoch')
    .eq('owner_user_id', session.userId);

  if (fetchErr) {
    console.error('[delete-account] fetch notes error', fetchErr.message);
    return serverError();
  }

  for (const n of ownedNotes ?? []) {
    await deleteNoteStorageFiles(n.id, db).catch((e) =>
      console.warn('[delete-account] storage cleanup error:', (e as Error).message),
    );
    await broadcastNoteEvent(n.id, n.realtime_epoch ?? 1, 'revoked', { reason: 'deleted' });
  }

  // 2. Delete all owned notes (ON DELETE CASCADE cleans note_versions, note_images, reports)
  const { error: delNotesErr } = await db
    .from('notes')
    .delete()
    .eq('owner_user_id', session.userId);

  if (delNotesErr) {
    console.error('[delete-account] delete notes error', delNotesErr.message);
    return serverError();
  }

  // 3. Remove any remaining user_notes links (e.g. saved shared notes)
  await db.from('user_notes').delete().eq('user_id', session.userId);

  // 4. Delete Supabase Auth user
  const { error: authErr } = await db.auth.admin.deleteUser(session.userId);
  if (authErr) {
    console.error('[delete-account] auth deleteUser error', authErr.message);
    return serverError();
  }

  return Response.json({ ok: true });
}
