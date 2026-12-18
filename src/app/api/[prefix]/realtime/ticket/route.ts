// ============================================================
// src/app/api/[prefix]/realtime/ticket/route.ts
//
// POST /api/<prefix>/realtime/ticket
// Issues a short-lived, note-scoped Realtime ticket + unguessable
// channel name after verifying ownerKey OR shareToken.
// Identical generic 404 on missing note or invalid credentials.
// ============================================================

import { NextRequest } from 'next/server';
import { z } from 'zod';
import {
  notFound, tooManyRequests, serverError,
  parseBody, getIp, getOwnerKey, getShareToken,
} from '@/lib/api-helpers';
import { rateLimit, LIMITS_RL } from '@/lib/ratelimit';
import { verifyNoteEditorAccess, verifyShareToken } from '@/lib/access';
import { getAuthSession } from '@/lib/auth';
import { deriveRealtimeChannel, issueRealtimeTicket, type RealtimeRole } from '@/lib/realtime';
import { getDb } from '@/lib/db';
import { isPrefixValid } from '@/lib/prefix';

const TicketSchema = z.object({
  noteId: z.string().regex(/^[A-Za-z0-9_-]{22}$/).optional(),
}).strict();

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ prefix: string }> },
) {
  const { prefix } = await params;
  if (!isPrefixValid(prefix)) return notFound();

  const ip = getIp(req);
  const rl = await rateLimit(`rt-ticket:ip:${ip}`, LIMITS_RL.realtimeTicket);
  if (!rl.allowed) return tooManyRequests();

  const { data, error: parseErr } = await parseBody(req, TicketSchema);
  if (parseErr) return parseErr;

  const ownerKey = getOwnerKey(req);
  const shareToken = getShareToken(req);
  const session = await getAuthSession(req);

  const db = getDb();
  let note = null;
  let role: RealtimeRole = 'owner';

  try {
    if (data.noteId && (ownerKey || session)) {
      const access = await verifyNoteEditorAccess(
        data.noteId,
        { ownerKey, userId: session?.userId, shareToken },
        db,
      );
      if (access) {
        note = access.note;
        role = access.role;
      }
    } else if (shareToken) {
      note = await verifyShareToken(shareToken, db);
      role = 'shared';
      if (note && data.noteId && note.id !== data.noteId) {
        return notFound();
      }
    } else {
      return notFound();
    }
  } catch (e) {
    console.error('[rt-ticket] verify failed', e);
    return serverError();
  }

  if (!note) return notFound();

  const rlNote = await rateLimit(`rt-ticket:note:${note.id}`, { requests: 60, windowSecs: 60 });
  if (!rlNote.allowed) return tooManyRequests();

  const epoch = note.realtime_epoch ?? 1;
  const channelName = deriveRealtimeChannel(note.id, epoch);
  const { ticket, expiresAt } = issueRealtimeTicket({
    noteId: note.id,
    epoch,
    role,
  });

  return Response.json({
    ticket,
    channelName,
    noteId: note.id,
    role,
    epoch,
    expiresAt,
  });
}
