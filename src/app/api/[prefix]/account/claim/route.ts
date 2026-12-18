// ============================================================
// src/app/api/[prefix]/account/claim/route.ts
//
// POST /api/<prefix>/account/claim
// Attaches anonymous browser notes (verified by ownerKey) to the
// signed-in Google account and clears `expires_at` (never expire).
// Never overwrites notes already owned by a different user.
// ============================================================

import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { notFound, tooManyRequests, serverError, parseBody, getIp } from '@/lib/api-helpers';
import { rateLimit, LIMITS_RL } from '@/lib/ratelimit';
import { getAuthSession } from '@/lib/auth';
import { hashOwnerKey, safeEqual } from '@/lib/crypto';
import { getDb } from '@/lib/db';
import { isPrefixValid } from '@/lib/prefix';

const ClaimSchema = z.object({
  items: z.array(
    z.object({
      id: z.string().regex(/^[A-Za-z0-9_-]{22}$/),
      ownerKey: z.string().regex(/^[0-9a-f]{64}$/i),
    }).strict(),
  ).max(200),
}).strict();

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ prefix: string }> },
) {
  const { prefix } = await params;
  if (!isPrefixValid(prefix)) return notFound();

  const ip = getIp(req);
  const rl = await rateLimit(`claim:ip:${ip}`, LIMITS_RL.accountAction);
  if (!rl.allowed) return tooManyRequests();

  const session = await getAuthSession(req);
  if (!session) {
    return NextResponse.json({ error: 'Authentication required.' }, { status: 401 });
  }

  const { data, error: parseErr } = await parseBody(req, ClaimSchema);
  if (parseErr) return parseErr;

  if (data.items.length === 0) {
    return Response.json({ claimedIds: [] });
  }

  const db = getDb();
  const ids = data.items.map((i) => i.id);
  const { data: rows, error: fetchErr } = await db
    .from('notes')
    .select('id, owner_key_hash, owner_user_id')
    .in('id', ids);

  if (fetchErr) {
    console.error('[claim] fetch error', fetchErr.message);
    return serverError();
  }

  const claimedIds: string[] = [];

  for (const item of data.items) {
    const row = (rows ?? []).find((r) => r.id === item.id);
    if (!row || !row.owner_key_hash) continue;

    // Never steal a note already owned by another account
    if (row.owner_user_id && row.owner_user_id !== session.userId) continue;

    const incomingHash = hashOwnerKey(item.ownerKey.toLowerCase());
    if (!safeEqual(incomingHash, row.owner_key_hash)) continue;

    const { error: updErr } = await db
      .from('notes')
      .update({
        owner_user_id: session.userId,
        expires_at: null, // signed-in notes never expire
      })
      .eq('id', row.id);

    if (!updErr) {
      await db.from('user_notes').upsert(
        { user_id: session.userId, note_id: row.id },
        { onConflict: 'user_id,note_id' },
      );
      claimedIds.push(row.id);
    }
  }

  return Response.json({ claimedIds });
}
