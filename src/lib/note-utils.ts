// ============================================================
// src/lib/note-utils.ts
// Server-side helpers for BYTEA encoding, Yjs title extraction,
// and version snapshotting.
// ============================================================

import * as Y from 'yjs';
import type { getDb } from './db';
import { decryptContent } from './crypto';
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
 * Merge stored Yjs state and incoming client Yjs state inside a single Y.Doc
 * so concurrent/offline edits from multiple devices never overwrite each other.
 */
export function mergeYjsStates(
  existingBytes: Uint8Array,
  incomingBytes: Uint8Array,
): Uint8Array {
  const doc = new Y.Doc();
  try {
    if (existingBytes.length > 0) {
      Y.applyUpdate(doc, existingBytes);
    }
    if (incomingBytes.length > 0) {
      Y.applyUpdate(doc, incomingBytes);
    }
    return Y.encodeStateAsUpdate(doc);
  } finally {
    doc.destroy();
  }
}

/**
 * Deep-clone a Yjs XML node (element or text) so it can be inserted into
 * another Y.Doc without carrying over stale client clocks or parent bindings.
 */
function cloneXmlNode(node: Y.XmlElement | Y.XmlText | Y.XmlHook): Y.XmlElement | Y.XmlText | null {
  if (node instanceof Y.XmlElement) {
    const clone = new Y.XmlElement(node.nodeName);
    const attrs = node.getAttributes();
    for (const [key, value] of Object.entries(attrs)) {
      if (value !== undefined) {
        clone.setAttribute(key, value);
      }
    }
    const children: Array<Y.XmlElement | Y.XmlText> = [];
    for (const child of node.toArray()) {
      const clonedChild = cloneXmlNode(child as Y.XmlElement | Y.XmlText | Y.XmlHook);
      if (clonedChild) children.push(clonedChild);
    }
    if (children.length > 0) {
      clone.insert(0, children);
    }
    return clone;
  }
  if (node instanceof Y.XmlText) {
    const clone = new Y.XmlText();
    const delta = node.toDelta();
    if (Array.isArray(delta) && delta.length > 0) {
      clone.applyDelta(delta);
    }
    return clone;
  }
  return null;
}

/**
 * Build an authoritative CRDT restore update relative to `currentBytes`.
 *
 * Simply storing the old snapshot bytes fails under merge-on-save because the
 * snapshot is a subset of the live doc's clocks (no delete set for newer edits).
 * By deleting all current children inside one Y.Doc and inserting cloned nodes
 * from `targetBytes`, the returned update contains real Yjs tombstones for all
 * post-snapshot content so live peers and later autosaves converge to the
 * restored text and deleted content never reappears.
 */
export function buildRestoredYjsState(
  currentBytes: Uint8Array,
  targetBytes: Uint8Array,
): Uint8Array {
  const currentDoc = new Y.Doc();
  const targetDoc = new Y.Doc();
  try {
    if (currentBytes.length > 0) {
      Y.applyUpdate(currentDoc, currentBytes);
    }
    if (targetBytes.length > 0) {
      Y.applyUpdate(targetDoc, targetBytes);
    }

    const currentFrag = currentDoc.getXmlFragment('default');
    const targetFrag = targetDoc.getXmlFragment('default');

    currentDoc.transact(() => {
      if (currentFrag.length > 0) {
        currentFrag.delete(0, currentFrag.length);
      }
      const clonedChildren: Array<Y.XmlElement | Y.XmlText> = [];
      for (const child of targetFrag.toArray()) {
        const cloned = cloneXmlNode(child as Y.XmlElement | Y.XmlText | Y.XmlHook);
        if (cloned) clonedChildren.push(cloned);
      }
      if (clonedChildren.length > 0) {
        currentFrag.insert(0, clonedChildren);
      }
    }, 'restore');

    return Y.encodeStateAsUpdate(currentDoc);
  } finally {
    currentDoc.destroy();
    targetDoc.destroy();
  }
}

/**
 * Decrypt `notes.share_token_enc` if the note is currently shared and has one.
 * Returns null for unshared notes or legacy pre-0004 notes without share_token_enc.
 */
export async function decryptNoteShareToken(note: {
  is_shared: boolean;
  share_token_enc?: string | null;
  key_version: number;
}): Promise<string | null> {
  if (!note.is_shared || !note.share_token_enc) return null;
  const encBuf = decodeBytea(note.share_token_enc);
  const plainBuf = await decryptContent(encBuf, note.key_version);
  return Buffer.from(plainBuf).toString('utf8');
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
