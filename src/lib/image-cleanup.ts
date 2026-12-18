// ============================================================
// src/lib/image-cleanup.ts
// Server-side helpers for deleting stored images when a note
// or image is removed, and purging orphaned image files.
// ============================================================

import * as Y from 'yjs';
import type { getDb } from './db';
import { decryptContent } from './crypto';
import { decodeBytea } from './note-utils';
import { LIMITS } from '@/config/limits';

/**
 * Walk a Yjs XmlFragment('default') and collect every `imageId`
 * referenced by `<noteImage>` nodes.
 */
export function collectReferencedImageIds(yjsBytes: Uint8Array): Set<string> {
  const ids = new Set<string>();
  if (yjsBytes.length === 0) return ids;

  try {
    const doc = new Y.Doc();
    Y.applyUpdate(doc, yjsBytes);
    const root = doc.getXmlFragment('default');

    const walk = (node: unknown) => {
      if (node instanceof Y.XmlElement) {
        if (node.nodeName === 'noteImage') {
          const id = node.getAttribute('imageId');
          if (typeof id === 'string' && id.length > 0) {
            ids.add(id);
          }
        }
        for (const child of node.toArray()) {
          walk(child);
        }
      } else if (node instanceof Y.XmlFragment) {
        for (const child of node.toArray()) {
          walk(child);
        }
      }
    };

    walk(root);
  } catch {
    // Ignore malformed Yjs state
  }

  return ids;
}

/**
 * Delete all stored image files in Supabase Storage for a note.
 * Call BEFORE deleting the `notes` row (so `note_images` rows still exist).
 */
export async function deleteNoteStorageFiles(
  noteId: string,
  db: ReturnType<typeof getDb>,
): Promise<void> {
  const { data: imgs } = await db
    .from('note_images')
    .select('storage_path')
    .eq('note_id', noteId);

  const paths = (imgs ?? []).map((i) => i.storage_path).filter(Boolean);
  if (paths.length === 0) return;

  await db.storage.from(LIMITS.IMAGE_BUCKET).remove(paths);
}

/**
 * Remove orphaned images for a single note:
 * images in `note_images` that are no longer present in the note's
 * current Yjs state AND are older than `graceMins` minutes.
 */
export async function cleanupOrphanedImagesForNote(
  noteId: string,
  db: ReturnType<typeof getDb>,
  graceMins: number = LIMITS.IMAGE_ORPHAN_GRACE_MINS,
): Promise<number> {
  const { data: note } = await db
    .from('notes')
    .select('id, content_enc, key_version')
    .eq('id', noteId)
    .maybeSingle();

  if (!note) return 0;

  const { data: images } = await db
    .from('note_images')
    .select('id, storage_path, created_at')
    .eq('note_id', noteId);

  if (!images || images.length === 0) return 0;

  let referenced = new Set<string>();
  if (note.content_enc) {
    try {
      const decrypted = await decryptContent(decodeBytea(note.content_enc), note.key_version);
      referenced = collectReferencedImageIds(decrypted);
    } catch {
      // Do not purge if we failed to decrypt the note safely
      return 0;
    }
  }

  const cutoffMs = Date.now() - graceMins * 60_000;
  const orphans = images.filter(
    (img) =>
      !referenced.has(img.id) &&
      new Date(img.created_at).getTime() <= cutoffMs,
  );

  if (orphans.length === 0) return 0;

  const paths = orphans.map((o) => o.storage_path).filter(Boolean);
  if (paths.length > 0) {
    await db.storage.from(LIMITS.IMAGE_BUCKET).remove(paths);
  }

  const ids = orphans.map((o) => o.id);
  await db.from('note_images').delete().in('id', ids);

  return orphans.length;
}
