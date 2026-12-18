// ============================================================
// src/app/api/[prefix]/account/notes/route.ts
//
// GET /api/<prefix>/account/notes
// Returns the signed-in user's owned notes AND saved shared notes
// (only those still marked `is_shared = true`) for cross-device sidebar sync.
// ============================================================

import { NextRequest, NextResponse } from 'next/server';
import { notFound, tooManyRequests, serverError, getIp } from '@/lib/api-helpers';
import { rateLimit, LIMITS_RL } from '@/lib/ratelimit';
import { getAuthSession } from '@/lib/auth';
import { getDb } from '@/lib/db';
import { isPrefixValid } from '@/lib/prefix';

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ prefix: string }> },
) {
  const { prefix } = await params;
  if (!isPrefixValid(prefix)) return notFound();

  const ip = getIp(req);
  const rl = await rateLimit(`acc-notes:ip:${ip}`, LIMITS_RL.listNotes);
  if (!rl.allowed) return tooManyRequests();

  const session = await getAuthSession(req);
  if (!session) {
    return NextResponse.json({ error: 'Authentication required.' }, { status: 401 });
  }

  const db = getDb();

  // 1. Owned notes
  const { data: ownedRows, error: ownedErr } = await db
    .from('notes')
    .select('id, title, updated_at, is_shared')
    .eq('owner_user_id', session.userId)
    .order('updated_at', { ascending: false });

  if (ownedErr) {
    console.error('[account-notes] owned query error', ownedErr.message);
    return serverError();
  }

  // 2. Saved shared notes from user_notes (not owned by this user)
  const { data: savedLinks, error: linksErr } = await db
    .from('user_notes')
    .select('note_id')
    .eq('user_id', session.userId);

  if (linksErr) {
    console.error('[account-notes] links query error', linksErr.message);
    return serverError();
  }

  const ownedIdSet = new Set((ownedRows ?? []).map((n) => n.id));
  const savedSharedIds = (savedLinks ?? [])
    .map((l) => l.note_id)
    .filter((id) => !ownedIdSet.has(id));

  let savedSharedNotes: Array<{ id: string; title: string; updatedAt: string }> = [];
  if (savedSharedIds.length > 0) {
    const { data: sharedRows } = await db
      .from('notes')
      .select('id, title, updated_at, is_shared')
      .in('id', savedSharedIds)
      .eq('is_shared', true);

    savedSharedNotes = (sharedRows ?? []).map((r) => ({
      id: r.id,
      title: r.title,
      updatedAt: r.updated_at,
    }));
  }

  return Response.json({
    notes: (ownedRows ?? []).map((r) => ({
      id: r.id,
      title: r.title,
      updatedAt: r.updated_at,
      isShared: r.is_shared,
    })),
    savedSharedNotes,
  });
}
