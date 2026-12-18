// ============================================================
// src/lib/yjs-sync-codec.ts
// Pure Yjs sync & awareness message encoding/decoding using
// y-protocols + lib0 + browser-safe base64.
// Shared between RealtimeProvider and automated sync tests.
// ============================================================

import * as Y from 'yjs';
import * as syncProtocol from 'y-protocols/sync';
import * as awarenessProtocol from 'y-protocols/awareness';
import * as encoding from 'lib0/encoding';
import * as decoding from 'lib0/decoding';
import { uint8ToBase64, base64ToUint8 } from './b64';

export function encodeSyncStep1(doc: Y.Doc): string {
  const encoder = encoding.createEncoder();
  syncProtocol.writeSyncStep1(encoder, doc);
  return uint8ToBase64(encoding.toUint8Array(encoder));
}

export function encodeSyncUpdate(update: Uint8Array): string {
  const encoder = encoding.createEncoder();
  syncProtocol.writeUpdate(encoder, update);
  return uint8ToBase64(encoding.toUint8Array(encoder));
}

/**
 * Apply an incoming y-protocols sync message (SyncStep1, SyncStep2, or Update).
 * Returns a base64 reply message (e.g. SyncStep2) if the protocol requires one,
 * or null otherwise.
 */
export function handleIncomingSyncMessage(
  doc: Y.Doc,
  b64Payload: string,
  origin: unknown,
): string | null {
  const raw = base64ToUint8(b64Payload);
  const decoder = decoding.createDecoder(raw);
  const replyEncoder = encoding.createEncoder();

  syncProtocol.readSyncMessage(decoder, replyEncoder, doc, origin);

  if (encoding.length(replyEncoder) > 0) {
    return uint8ToBase64(encoding.toUint8Array(replyEncoder));
  }
  return null;
}

export function encodeAwarenessPayload(
  awareness: awarenessProtocol.Awareness,
  clients: number[],
): string {
  const bytes = awarenessProtocol.encodeAwarenessUpdate(awareness, clients);
  return uint8ToBase64(bytes);
}

export function applyAwarenessPayload(
  awareness: awarenessProtocol.Awareness,
  b64Payload: string,
  origin: unknown,
): void {
  const bytes = base64ToUint8(b64Payload);
  awarenessProtocol.applyAwarenessUpdate(awareness, bytes, origin);
}
