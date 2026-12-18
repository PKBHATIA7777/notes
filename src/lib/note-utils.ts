// ============================================================
// src/lib/note-utils.ts
// Server-side helpers for BYTEA encoding, Yjs title extraction,
// and version snapshotting.
// ============================================================

import * as Y from 'yjs';
import type { getDb } from './db';
import { LIMITS } from '@/config/limits';

/**
 * Encode a Buffer into Postgres BYTEA hex string (`\x...`).
 * PostgREST stores and returns BYTEA columns in this format.
 */
export function encodeBytea(buf: Buffer): string {
  return '\\x' + buf.toString('hex');
}

/**
 * Decode a Postgres BYTEA value returned by PostgREST (`\x...` hex)
 * with a fallback for legacy base64 strings if any exist.
 */
export function decodeBytea(val: string): Buffer {
  if (val.startsWith('\\x') || val.startsWith('0x')) {
    return Buffer.from(val.slice(2), 'hex');
  }
  return Buffer.from(val, 'base64');
}

/**
 * Extract the first non-empty line of plain text from a Yjs document
 * (Tiptap stores blocks in XmlFragment 'default').
 */
export function extractTitleFromYjsDoc(doc: Y.Doc): string {
  try {
    const xml = doc.getXmlFragment('default');
    // Insert newlines between closing/opening block tags before stripping XML
    const withLines = xml
      .toString()
      .replace(/<\/(paragraph|heading|blockquote|codeBlock|listItem|taskItem)>/gi, '\n')
      .replace(/<[^>]+>/g, '');
    const firstLine =
      withLines
        .split('\n')
        .map((line) => line.trim())
        .find((line) => line.length > 0) ?? '';
    return firstLine.slice(0, 200);
  } catch {
    return '';
  }
}

export function extractTitleFromYjsBytes(yjsBytes: Uint8Array): string {
  if (yjsBytes.length === 0) return '';
  try {
    const doc = new Y.Doc();
    Y.applyUpdate(doc, yjsBytes);
    return extractTitleFromYjsDoc(doc);
  } catch {
    return '';
  }
}

export function extractPreviewFromYjsBytes(yjsBytes: Uint8Array, maxLen = 140): string {
  if (yjsBytes.length === 0) return '';
  try {
    const doc = new Y.Doc();
    Y.applyUpdate(doc, yjsBytes);
    const xml = doc.getXmlFragment('default');
    const plain = xml
      .toString()
      .replace(/<\/(paragraph|heading|blockquote|codeBlock|listItem|taskItem)>/gi, ' ')
      .replace(/<[^>]+>/g, '')
      .replace(/\s+/g, ' ')
      .trim();
    return plain.slice(0, maxLen);
  } catch {
    return '';
  }
}

/**
 * Save a snapshot of the current encrypted content before overwriting.
 * Throttled by VERSION_SNAPSHOT_MIN_INTERVAL_SECS unless `force` is true
 * (so continuous typing doesn't overwrite all 20 snapshots in 20 seconds).
 * Keeps at most MAX_VERSIONS_PER_NOTE snapshots (deletes oldest first).
 */
export async function snapshotVersion(
  noteId: string,
  contentEnc: string,
  keyVersion: number,
  db: ReturnType<typeof getDb>,
  force = false,
): Promise<void> {
  if (!force) {
    const { data: latest } = await db
      .from('note_versions')
      .select('created_at')
      .eq('note_id', noteId)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();

    if (latest) {
      const ageSecs = (Date.now() - new Date(latest.created_at).getTime()) / 1000;
      if (ageSecs < LIMITS.VERSION_SNAPSHOT_MIN_INTERVAL_SECS) {
        return;
      }
    }
  }

  const { count } = await db
    .from('note_versions')
    .select('id', { count: 'exact', head: true })
    .eq('note_id', noteId);

  if ((count ?? 0) >= LIMITS.MAX_VERSIONS_PER_NOTE) {
    const { data: oldest } = await db
      .from('note_versions')
      .select('id')
      .eq('note_id', noteId)
      .order('created_at', { ascending: true })
      .limit(1)
      .maybeSingle();

    if (oldest) {
      await db.from('note_versions').delete().eq('id', oldest.id);
    }
  }

  await db.from('note_versions').insert({
    note_id: noteId,
    content_enc: contentEnc,
    key_version: keyVersion,
  });
}
