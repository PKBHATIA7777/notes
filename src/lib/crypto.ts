// ============================================================
// src/lib/crypto.ts
// Server-side only. Never import this in client components.
//
// Provides:
//  - AES-256-GCM encryption/decryption of note content
//  - Key-version support for rotation
//  - SHA-256 hashing of owner keys (stored in DB)
//  - HMAC-SHA256 for share tokens (Step 3)
//  - Constant-time comparison to prevent timing attacks
// ============================================================

import { createHmac, createHash, timingSafeEqual, randomBytes } from 'crypto';

// ---- Key management ----------------------------------------

/** Returns the AES key Buffer for the given version (from env). */
function getEncryptionKey(version: number): Buffer {
  // Key env var: CONTENT_ENCRYPTION_KEY (hex-encoded 32 bytes for version 1).
  // For version N > 1, use CONTENT_ENCRYPTION_KEY_N.
  // No fallback — a missing key for a specific version MUST throw,
  // so we cannot silently decrypt with the wrong key.
  const raw =
    version === 1
      ? process.env.CONTENT_ENCRYPTION_KEY
      : process.env[`CONTENT_ENCRYPTION_KEY_${version}`];

  if (!raw) {
    throw new Error(`Missing CONTENT_ENCRYPTION_KEY (version ${version})`);
  }
  const key = Buffer.from(raw, 'hex');
  if (key.length !== 32) {
    throw new Error(`CONTENT_ENCRYPTION_KEY must be 32 bytes (64 hex chars); got ${key.length}`);
  }
  return key;
}

/** Current key version (from env, default 1). */
export function currentKeyVersion(): number {
  return parseInt(process.env.CONTENT_KEY_VERSION ?? '1', 10);
}

// ---- AES-256-GCM encryption --------------------------------

const IV_BYTES = 12;   // 96-bit IV — standard for GCM
const TAG_BYTES = 16;  // 128-bit auth tag

/**
 * Encrypt a Uint8Array (Yjs state) with AES-256-GCM.
 * Returns a Buffer: [iv (12 bytes) | authTag (16 bytes) | ciphertext]
 */
export async function encryptContent(
  plaintext: Uint8Array,
  keyVersion = currentKeyVersion(),
): Promise<Buffer> {
  const { createCipheriv } = await import('crypto');
  const key = getEncryptionKey(keyVersion);
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv('aes-256-gcm', key, iv);

  const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const authTag = cipher.getAuthTag();

  // Layout: iv | authTag | ciphertext
  return Buffer.concat([iv, authTag, encrypted]);
}

/**
 * Decrypt content encrypted by encryptContent.
 * Returns the original Uint8Array.
 */
export async function decryptContent(blob: Buffer, keyVersion: number): Promise<Uint8Array> {
  const { createDecipheriv } = await import('crypto');
  if (blob.length < IV_BYTES + TAG_BYTES) {
    throw new Error('Encrypted blob too short');
  }
  const key = getEncryptionKey(keyVersion);
  const iv = blob.subarray(0, IV_BYTES);
  const authTag = blob.subarray(IV_BYTES, IV_BYTES + TAG_BYTES);
  const ciphertext = blob.subarray(IV_BYTES + TAG_BYTES);

  const decipher = createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(authTag);

  return new Uint8Array(Buffer.concat([decipher.update(ciphertext), decipher.final()]));
}

// ---- Hashing -----------------------------------------------

/**
 * SHA-256 hash of a hex-encoded owner key.
 * Returns a hex string stored in DB (never the plaintext key).
 */
export function hashOwnerKey(ownerKeyHex: string): string {
  return createHash('sha256').update(Buffer.from(ownerKeyHex, 'hex')).digest('hex');
}

/**
 * HMAC-SHA256 of a share token using SHARE_TOKEN_HMAC_SECRET.
 * Step 3 uses this to store/verify share tokens without plaintext.
 */
export function hmacShareToken(token: string): string {
  const secret = process.env.SHARE_TOKEN_HMAC_SECRET;
  if (!secret) throw new Error('Missing SHARE_TOKEN_HMAC_SECRET');
  if (process.env.NODE_ENV === 'production' && secret.startsWith('replace-with-')) {
    throw new Error('SHARE_TOKEN_HMAC_SECRET must not use placeholder value in production');
  }
  return createHmac('sha256', secret).update(token).digest('hex');
}

/**
 * Generate a 192-bit (24-byte) cryptographically random share token
 * as base64url (32 URL-safe chars). Never stored in plaintext in DB.
 */
export function generateShareToken(): string {
  return randomBytes(24).toString('base64url');
}

// ---- Constant-time comparison ------------------------------

/**
 * Timing-safe equality check for two hex strings.
 * Always use this when comparing hashed secrets.
 */
export function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  try {
    return timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'));
  } catch {
    return false;
  }
}

// ---- Owner key generation (client-side helper, server safe) --

/**
 * Generate a 256-bit (32-byte) cryptographically random owner key.
 * Returns a hex string. Called once per note, stored in IndexedDB.
 * On the server this is used in tests; on the client, use Web Crypto.
 */
export function generateOwnerKey(): string {
  return randomBytes(32).toString('hex');
}
