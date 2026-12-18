// ============================================================
// src/lib/b64.ts
// Browser- and Node-safe base64 helpers for Uint8Array.
// Avoids Node's `Buffer` in Client Components.
// ============================================================

const CHUNK_SIZE = 0x8000; // 32 KB chunks avoid call-stack limits

export function uint8ToBase64(bytes: Uint8Array): string {
  if (bytes.length === 0) return '';
  let binary = '';
  for (let i = 0; i < bytes.length; i += CHUNK_SIZE) {
    const chunk = bytes.subarray(i, i + CHUNK_SIZE);
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary);
}

export function base64ToUint8(b64: string): Uint8Array {
  if (!b64) return new Uint8Array(0);
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}
