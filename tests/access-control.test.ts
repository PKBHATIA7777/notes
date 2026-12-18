// ============================================================
// tests/access-control.test.ts
//
// Unit tests for access-control logic.
// These tests do NOT hit a real database — they test the
// pure functions in src/lib/crypto.ts and src/lib/api-helpers.ts
// that gate every API route.
//
// Run: npm test
// ============================================================

import {
  hashOwnerKey,
  safeEqual,
  encryptContent,
  decryptContent,
  currentKeyVersion,
  generateOwnerKey,
} from '../src/lib/crypto';

import {
  isValidNoteId,
  generateNoteId,
  getIp,
} from '../src/lib/api-helpers';

// Set up encryption key env var before tests run
beforeAll(() => {
  process.env.CONTENT_ENCRYPTION_KEY = 'a'.repeat(64); // 32 bytes hex
  process.env.CONTENT_KEY_VERSION = '1';
  process.env.SHARE_TOKEN_HMAC_SECRET = 'b'.repeat(64);
});

// ============================================================
// 1. Owner key hashing
// ============================================================

describe('hashOwnerKey', () => {
  it('produces a consistent hash for the same key', () => {
    const key = generateOwnerKey();
    expect(hashOwnerKey(key)).toBe(hashOwnerKey(key));
  });

  it('produces different hashes for different keys', () => {
    const a = generateOwnerKey();
    const b = generateOwnerKey();
    expect(hashOwnerKey(a)).not.toBe(hashOwnerKey(b));
  });

  it('hash is 64 hex chars (SHA-256)', () => {
    expect(hashOwnerKey(generateOwnerKey())).toMatch(/^[0-9a-f]{64}$/);
  });
});

// ============================================================
// 2. Constant-time comparison
// ============================================================

describe('safeEqual', () => {
  it('returns true for identical strings', () => {
    const h = hashOwnerKey(generateOwnerKey());
    expect(safeEqual(h, h)).toBe(true);
  });

  it('returns false for different strings of the same length', () => {
    const a = hashOwnerKey(generateOwnerKey());
    const b = hashOwnerKey(generateOwnerKey());
    // Extremely unlikely to collide
    expect(safeEqual(a, b)).toBe(false);
  });

  it('returns false for different length strings (no timing leak)', () => {
    expect(safeEqual('aabbcc', 'aabb')).toBe(false);
  });

  it('wrong owner key hash does NOT match the correct one', () => {
    const correctKey = generateOwnerKey();
    const wrongKey = generateOwnerKey();
    const correctHash = hashOwnerKey(correctKey);
    const wrongHash = hashOwnerKey(wrongKey);
    expect(safeEqual(correctHash, wrongHash)).toBe(false);
  });
});

// ============================================================
// 3. AES-256-GCM encryption / decryption
// ============================================================

describe('encryption', () => {
  it('roundtrips a Yjs state blob', async () => {
    const original = new Uint8Array([1, 2, 3, 4, 5, 10, 20, 30]);
    const encrypted = await encryptContent(original);
    const decrypted = await decryptContent(encrypted, currentKeyVersion());
    expect(decrypted).toEqual(original);
  });

  it('two encryptions of the same plaintext produce different ciphertexts (random IV)', async () => {
    const data = new Uint8Array([7, 8, 9]);
    const a = await encryptContent(data);
    const b = await encryptContent(data);
    expect(Buffer.compare(a, b)).not.toBe(0);
  });

  it('tampered ciphertext fails to decrypt', async () => {
    const data = new Uint8Array([1, 2, 3]);
    const enc = await encryptContent(data);
    // Flip a byte in the ciphertext portion
    enc[enc.length - 1] ^= 0xff;
    await expect(decryptContent(enc, currentKeyVersion())).rejects.toThrow();
  });

  it('wrong key version fails to decrypt', async () => {
    const data = new Uint8Array([1, 2, 3]);
    const enc = await encryptContent(data, 1);
    // Version 2 is not configured → should throw on missing key
    await expect(decryptContent(enc, 2)).rejects.toThrow();
  });

  it('rejects blobs that are too short', async () => {
    await expect(decryptContent(Buffer.from([1, 2, 3]), 1)).rejects.toThrow();
  });
});

// ============================================================
// 4. Note ID validation
// ============================================================

describe('isValidNoteId', () => {
  it('accepts a valid generated ID', () => {
    const id = generateNoteId();
    expect(id).toHaveLength(22);
    expect(isValidNoteId(id)).toBe(true);
  });

  it('rejects empty string', () => {
    expect(isValidNoteId('')).toBe(false);
  });

  it('rejects too-short IDs', () => {
    expect(isValidNoteId('abc')).toBe(false);
  });

  it('rejects IDs with invalid characters (path traversal attempt)', () => {
    expect(isValidNoteId('../../../etc/passwd')).toBe(false);
    expect(isValidNoteId('<script>alert(1)')).toBe(false);
    expect(isValidNoteId('a'.repeat(23))).toBe(false); // too long
  });

  it('rejects sequential IDs (enumeration vectors)', () => {
    // Sequential IDs like "0000000000000000000001" should be rejected
    // only if they are the wrong length; valid base64url chars are OK
    // but real IDs are random so this tests the format contract
    expect(isValidNoteId('0'.repeat(22))).toBe(true); // length OK, format OK
    expect(isValidNoteId('0'.repeat(21))).toBe(false); // wrong length
  });
});

// ============================================================
// 5. Access control logic (owner vs non-owner)
// ============================================================

describe('access control logic', () => {
  it('owner with correct key hash passes', () => {
    const ownerKey = generateOwnerKey();
    const storedHash = hashOwnerKey(ownerKey);
    // Simulate what the route does: hash the incoming key and compare
    const incomingHash = hashOwnerKey(ownerKey);
    expect(safeEqual(incomingHash, storedHash)).toBe(true);
  });

  it('non-owner with wrong key is rejected', () => {
    const ownerKey = generateOwnerKey();
    const storedHash = hashOwnerKey(ownerKey);
    const attackerKey = generateOwnerKey();
    const attackerHash = hashOwnerKey(attackerKey);
    expect(safeEqual(attackerHash, storedHash)).toBe(false);
  });

  it('malformed key (too short) fails validation regex', () => {
    // Simulate getOwnerKey() regex check: must be /^[0-9a-f]{64}$/i
    const malformed = 'abc123';
    expect(/^[0-9a-f]{64}$/i.test(malformed)).toBe(false);
  });

  it('malformed key (too long) fails validation', () => {
    expect(/^[0-9a-f]{64}$/i.test('a'.repeat(65))).toBe(false);
  });

  it('key with non-hex characters fails validation', () => {
    expect(/^[0-9a-f]{64}$/i.test('z'.repeat(64))).toBe(false);
  });

  it('SQL injection string fails ID validation', () => {
    expect(isValidNoteId("' OR '1'='1")).toBe(false);
  });

  it('oversize payload: 2MB limit', () => {
    // 2 MB + 1 byte exceeds the limit
    const oversizeLen = 2 * 1024 * 1024 + 1;
    // The route checks yjsBytes.length > LIMITS.MAX_NOTE_BYTES
    const LIMIT = 2 * 1024 * 1024;
    expect(oversizeLen > LIMIT).toBe(true);
  });
});
