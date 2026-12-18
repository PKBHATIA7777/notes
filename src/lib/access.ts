// ============================================================
// src/lib/access.ts
// Centralised access-control verification helpers (server-only).
// Every check uses constant-time comparison on hashed/HMACed
// secrets and enforces the Plan §2 Permission Matrix.
// ============================================================

import type { getDb } from './db';
import type { Database } from './database.types';
import { hashOwnerKey, hmacShareToken, safeEqual } from './crypto';

type NoteRow = Database['public']['Tables']['notes']['Row'];

export type AccessRole = 'owner' | 'shared' | 'none';

/**
 * Verify that `ownerKey` owns `noteId`.
 * Returns the full note row on match, or null if missing/unauthorized.
 */
export async function verifyOwnerById(
  noteId: string,
  ownerKey: string,
  db: ReturnType<typeof getDb>,
): Promise<NoteRow | null> {
  const ownerKeyHash = hashOwnerKey(ownerKey);

  const { data: note, error } = await db
    .from('notes')
    .select('*')
    .eq('id', noteId)
    .maybeSingle();

  if (error || !note || !note.owner_key_hash) return null;
  if (!safeEqual(ownerKeyHash, note.owner_key_hash)) return null;
  return note;
}

/**
 * Verify ownership via EITHER signed-in `userId` (`owner_user_id`)
 * OR anonymous `ownerKey` (`owner_key_hash`).
 */
export async function verifyOwnerAccess(
  noteId: string,
  creds: { ownerKey?: string | null; userId?: string | null },
  db: ReturnType<typeof getDb>,
): Promise<NoteRow | null> {
  if (!creds.ownerKey && !creds.userId) return null;

  const { data: note, error } = await db
    .from('notes')
    .select('*')
    .eq('id', noteId)
    .maybeSingle();

  if (error || !note) return null;

  if (creds.userId && note.owner_user_id && note.owner_user_id === creds.userId) {
    return note;
  }

  if (creds.ownerKey && note.owner_key_hash) {
    const ownerKeyHash = hashOwnerKey(creds.ownerKey);
    if (safeEqual(ownerKeyHash, note.owner_key_hash)) {
      return note;
    }
  }

  return null;
}

/**
 * Verify read/edit access for a note by ID via:
 *   1. Owner (`userId` or `ownerKey`) → role 'owner'
 *   2. Saved shared note in `user_notes` while `is_shared === true` → role 'shared'
 *   3. Valid `shareToken` → role 'shared'
 */
export async function verifyNoteEditorAccess(
  noteId: string,
  creds: { ownerKey?: string | null; userId?: string | null; shareToken?: string | null },
  db: ReturnType<typeof getDb>,
): Promise<{ note: NoteRow; role: 'owner' | 'shared' } | null> {
  const { data: note, error } = await db
    .from('notes')
    .select('*')
    .eq('id', noteId)
    .maybeSingle();

  if (error || !note) return null;

  if (creds.userId && note.owner_user_id && note.owner_user_id === creds.userId) {
    return { note, role: 'owner' };
  }

  if (creds.ownerKey && note.owner_key_hash) {
    const ownerKeyHash = hashOwnerKey(creds.ownerKey);
    if (safeEqual(ownerKeyHash, note.owner_key_hash)) {
      return { note, role: 'owner' };
    }
  }

  if (creds.shareToken && note.is_shared && note.share_token_hmac) {
    const tokenHmac = hmacShareToken(creds.shareToken);
    if (safeEqual(tokenHmac, note.share_token_hmac)) {
      return { note, role: 'shared' };
    }
  }

  if (creds.userId && note.is_shared) {
    const { data: link } = await db
      .from('user_notes')
      .select('note_id')
      .eq('user_id', creds.userId)
      .eq('note_id', note.id)
      .maybeSingle();
    if (link) {
      return { note, role: 'shared' };
    }
  }

  return null;
}

/**
 * Verify an `ownerKey` without knowing the `noteId` (used by /o#<ownerKey>).
 * Looks up by indexed `owner_key_hash` and confirms in constant time.
 */
export async function verifyOwnerByKey(
  ownerKey: string,
  db: ReturnType<typeof getDb>,
): Promise<NoteRow | null> {
  const ownerKeyHash = hashOwnerKey(ownerKey);

  const { data: note, error } = await db
    .from('notes')
    .select('*')
    .eq('owner_key_hash', ownerKeyHash)
    .maybeSingle();

  if (error || !note || !note.owner_key_hash) return null;
  if (!safeEqual(ownerKeyHash, note.owner_key_hash)) return null;
  return note;
}

/**
 * Verify a share token.
 * Must match `share_token_hmac` in constant time AND `is_shared` must be true.
 * After unshare, `share_token_hmac` is NULL and `is_shared` is FALSE, so old
 * tokens always return null (→ generic 404).
 */
export async function verifyShareToken(
  token: string,
  db: ReturnType<typeof getDb>,
): Promise<NoteRow | null> {
  const tokenHmac = hmacShareToken(token);

  const { data: note, error } = await db
    .from('notes')
    .select('*')
    .eq('share_token_hmac', tokenHmac)
    .eq('is_shared', true)
    .maybeSingle();

  if (error || !note || !note.is_shared || !note.share_token_hmac) return null;
  if (!safeEqual(tokenHmac, note.share_token_hmac)) return null;
  return note;
}

// ---- Permission matrix helpers (Plan §2) -------------------

export function canEditNote(role: AccessRole): boolean {
  return role === 'owner' || role === 'shared';
}

export function canManageNote(role: AccessRole): boolean {
  // Share, unshare, delete, restore are strictly owner-only
  return role === 'owner';
}
