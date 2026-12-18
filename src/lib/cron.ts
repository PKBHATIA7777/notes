// ============================================================
// src/lib/cron.ts
// Server-only cron authentication & housekeeping logic:
//   - Constant-time CRON_SECRET verification
//   - Delete expired anonymous notes (>180 days inactive) + images + versions
//   - Clean up orphaned images across notes
//   - Lightweight Supabase keep-alive ping
// ============================================================

import { createHash } from 'crypto';
import type { NextRequest } from 'next/server';
import { safeEqual } from './crypto';
import type { getDb } from './db';
import { deleteNoteStorageFiles, cleanupOrphanedImagesForNote } from './image-cleanup';
import { broadcastNoteEvent } from './realtime';
import { LIMITS } from '@/config/limits';

/**
 * Verify `Authorization: Bearer <CRON_SECRET>` in constant time.
 * Rejects missing, empty, or placeholder secrets.
 */
export function verifyCronSecret(req: NextRequest): boolean {
  const expected = process.env.CRON_SECRET;
  if (!expected || expected.length < 16 || expected.startsWith('replace-with-')) {
    return false;
  }

  const authHeader = req.headers.get('authorization');
  if (!authHeader) return false;
  const match = authHeader.match(/^Bearer\s+(.+)$/i);
  if (!match) return false;

  const provided = match[1].trim();
  if (!provided) return false;

  // Compare SHA-256 digests so lengths are always fixed 64 hex chars
  const expectedHash = createHash('sha256').update(expected).digest('hex');
  const providedHash = createHash('sha256').update(provided).digest('hex');
  return safeEqual(expectedHash, providedHash);
}

/**
 * Delete expired anonymous notes (owner_user_id IS NULL and expires_at <= now),
 * including their stored image files and cascaded versions/reports, then
 * clean up orphaned images on remaining notes.
 */
export async function runHousekeeping(
  db: ReturnType<typeof getDb>,
  graceMins: number = LIMITS.IMAGE_ORPHAN_GRACE_MINS,
): Promise<{ deletedExpiredNotes: number; cleanedOrphanImages: number }> {
  const nowIso = new Date().toISOString();

  // 1. Find eligible expired anonymous notes
  const { data: expired, error: fetchErr } = await db
    .from('notes')
    .select('id, owner_user_id, expires_at, realtime_epoch')
    .is('owner_user_id', null)
    .not('expires_at', 'is', null)
    .lte('expires_at', nowIso)
    .limit(200);

  if (fetchErr) {
    throw new Error(`Expired notes query failed: ${fetchErr.message}`);
  }

  let deletedExpiredNotes = 0;

  for (const note of expired ?? []) {
    // Explicit double-guard: NEVER delete signed-in or non-expired notes
    if (note.owner_user_id !== null || !note.expires_at) continue;
    if (new Date(note.expires_at).getTime() > Date.now()) continue;

    await deleteNoteStorageFiles(note.id, db).catch(() => null);
    await broadcastNoteEvent(note.id, note.realtime_epoch ?? 1, 'revoked', {
      reason: 'deleted',
    }).catch(() => null);

    const { error: delErr } = await db
      .from('notes')
      .delete()
      .eq('id', note.id)
      .is('owner_user_id', null);

    if (!delErr) {
      deletedExpiredNotes += 1;
    }
  }

  // 2. Clean up orphaned images on active notes
  const cutoffIso = new Date(Date.now() - graceMins * 60_000).toISOString();
  const { data: oldImgs } = await db
    .from('note_images')
    .select('note_id')
    .lte('created_at', cutoffIso)
    .limit(200);

  const uniqueNoteIds = Array.from(new Set((oldImgs ?? []).map((r) => r.note_id)));
  let cleanedOrphanImages = 0;

  for (const noteId of uniqueNoteIds) {
    cleanedOrphanImages += await cleanupOrphanedImagesForNote(noteId, db, graceMins).catch(
      () => 0,
    );
  }

  return { deletedExpiredNotes, cleanedOrphanImages };
}

/**
 * Lightweight DB query so Supabase free tier is never paused for inactivity.
 */
export async function runKeepalive(db: ReturnType<typeof getDb>): Promise<{ ok: boolean }> {
  const { error } = await db.from('notes').select('id', { count: 'exact', head: true });
  if (error) {
    throw new Error(`Keepalive query failed: ${error.message}`);
  }
  return { ok: true };
}
