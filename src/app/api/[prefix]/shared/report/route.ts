// ============================================================
// src/app/api/[prefix]/shared/report/route.ts
//
// POST /api/<prefix>/shared/report
// Abuse reporting for shared note pages (writes to `reports`).
// ============================================================

import { NextRequest } from 'next/server';
import { z } from 'zod';
import {
  notFound, tooManyRequests, serverError,
  parseBody, getIp, getShareToken,
} from '@/lib/api-helpers';
import { rateLimit, LIMITS_RL } from '@/lib/ratelimit';
import { verifyShareToken } from '@/lib/access';
import { getDb } from '@/lib/db';
import { isPrefixValid } from '@/lib/prefix';

const ReportSchema = z.object({
  reason: z.string().trim().min(3).max(500),
}).strict();

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ prefix: string }> },
) {
  const { prefix } = await params;
  if (!isPrefixValid(prefix)) return notFound();

  const ip = getIp(req);
  const rl = await rateLimit(`report:ip:${ip}`, LIMITS_RL.reportAbuse);
  if (!rl.allowed) return tooManyRequests();

  const token = getShareToken(req);
  if (!token) return notFound();

  const { data, error: parseErr } = await parseBody(req, ReportSchema);
  if (parseErr) return parseErr;

  const db = getDb();
  let note;
  try {
    note = await verifyShareToken(token, db);
  } catch (e) {
    console.error('[report] verify failed', e);
    return serverError();
  }
  if (!note) return notFound();

  const { error: insErr } = await db.from('reports').insert({
    note_id: note.id,
    reason: data.reason,
  });

  if (insErr) {
    console.error('[report] insert failed', insErr.message);
    return serverError();
  }

  return Response.json({ ok: true });
}
