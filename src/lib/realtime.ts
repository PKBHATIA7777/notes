// ============================================================
// src/lib/realtime.ts
// Server-only helpers for Supabase Realtime Broadcast tickets,
// unguessable epoch-rotated channel names, and revocation.
// ============================================================

import { createHmac, randomBytes } from 'crypto';
import { safeEqual } from './crypto';
import { getDb } from './db';
import { LIMITS } from '@/config/limits';

export type RealtimeRole = 'owner' | 'shared';

export interface RealtimeTicketPayload {
  noteId: string;
  epoch: number;
  role: RealtimeRole;
  exp: number; // unix epoch seconds
  jti: string;
}

/**
 * Derive a dedicated subkey for Realtime channel names & tickets.
 * Uses REALTIME_TICKET_SECRET if set, otherwise derives a domain-separated
 * key from CONTENT_ENCRYPTION_KEY so no extra mandatory env var is needed.
 */
function getRealtimeSecret(): Buffer {
  const dedicated = process.env.REALTIME_TICKET_SECRET;
  if (dedicated && !dedicated.startsWith('replace-with-')) {
    return createHmac('sha256', dedicated).update('rt-key-v1').digest();
  }
  const contentKey = process.env.CONTENT_ENCRYPTION_KEY;
  if (!contentKey) {
    throw new Error('Missing CONTENT_ENCRYPTION_KEY or REALTIME_TICKET_SECRET');
  }
  return createHmac('sha256', Buffer.from(contentKey, 'hex'))
    .update('realtime-subkey-v1')
    .digest();
}

/**
 * Derive an unguessable 256-bit channel name from (noteId, realtime_epoch).
 * Bumping `realtime_epoch` on unshare/delete permanently invalidates the old channel.
 */
export function deriveRealtimeChannel(noteId: string, epoch: number): string {
  const mac = createHmac('sha256', getRealtimeSecret())
    .update(`channel:${noteId}:${epoch}`)
    .digest('hex');
  return `rt-${mac}`;
}

/**
 * Issue a short-lived, note-scoped HMAC-signed ticket.
 */
export function issueRealtimeTicket(params: {
  noteId: string;
  epoch: number;
  role: RealtimeRole;
  ttlSecs?: number;
}): { ticket: string; expiresAt: string } {
  const ttl = params.ttlSecs ?? LIMITS.REALTIME_TICKET_TTL_SECS;
  const exp = Math.floor(Date.now() / 1000) + ttl;
  const payload: RealtimeTicketPayload = {
    noteId: params.noteId,
    epoch: params.epoch,
    role: params.role,
    exp,
    jti: randomBytes(12).toString('base64url'),
  };

  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = createHmac('sha256', getRealtimeSecret()).update(encoded).digest('hex');
  return {
    ticket: `${encoded}.${sig}`,
    expiresAt: new Date(exp * 1000).toISOString(),
  };
}

/**
 * Verify a server-issued ticket (constant-time signature + expiry check).
 */
export function verifyRealtimeTicket(ticket: string): RealtimeTicketPayload | null {
  const parts = ticket.split('.');
  if (parts.length !== 2) return null;
  const [encoded, sig] = parts;
  if (!encoded || !sig || !/^[0-9a-f]{64}$/i.test(sig)) return null;

  let expectedSig: string;
  try {
    expectedSig = createHmac('sha256', getRealtimeSecret()).update(encoded).digest('hex');
  } catch {
    return null;
  }

  if (!safeEqual(sig.toLowerCase(), expectedSig)) return null;

  try {
    const parsed = JSON.parse(
      Buffer.from(encoded, 'base64url').toString('utf8'),
    ) as RealtimeTicketPayload;

    if (
      typeof parsed.noteId !== 'string' ||
      typeof parsed.epoch !== 'number' ||
      (parsed.role !== 'owner' && parsed.role !== 'shared') ||
      typeof parsed.exp !== 'number'
    ) {
      return null;
    }

    if (Math.floor(Date.now() / 1000) >= parsed.exp) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

/**
 * Broadcast a control event ('revoked' | 'restored') via Supabase Realtime REST
 * (`httpSend`) from a serverless API route. Non-fatal if Realtime is unreachable.
 */
export async function broadcastNoteEvent(
  noteId: string,
  epoch: number,
  event: 'revoked' | 'restored',
  payload: Record<string, unknown>,
): Promise<void> {
  try {
    const db = getDb();
    const channelName = deriveRealtimeChannel(noteId, epoch);
    const ch = db.channel(channelName);
    if (typeof ch.httpSend === 'function') {
      await ch.httpSend(event, payload);
    }
    await db.removeChannel(ch);
  } catch (e) {
    console.warn(`[realtime] httpSend ${event} failed:`, (e as Error).message);
  }
}
