// ============================================================
// src/config/limits.ts
// ALL tuneable limits in one place (Plan §2)
// ============================================================

export const LIMITS = {
  /** Max Yjs document state size in bytes */
  MAX_NOTE_BYTES: 2 * 1024 * 1024, // 2 MB

  /** Max individual image size after client-side compression */
  MAX_IMAGE_BYTES: 5 * 1024 * 1024, // 5 MB

  /** Target size after client-side compression */
  IMAGE_COMPRESS_TARGET_BYTES: 1 * 1024 * 1024, // 1 MB

  /** Image quota for anonymous notes (total storage per note) */
  ANON_NOTE_IMAGE_QUOTA_BYTES: 20 * 1024 * 1024, // 20 MB

  /** Image quota per signed-in account */
  SIGNED_IN_IMAGE_QUOTA_BYTES: 200 * 1024 * 1024, // 200 MB

  /** Maximum version snapshots kept per note */
  MAX_VERSIONS_PER_NOTE: 20,

  /** Days of inactivity before anonymous note expires */
  ANON_NOTE_EXPIRY_DAYS: 180,

  // ---- Rate limits (requests per window) ------------------
  RATE_CREATE_NOTE: { requests: 10, window: '1 m' },
  RATE_SAVE_NOTE: { requests: 60, window: '1 m' },
  RATE_READ_NOTE: { requests: 120, window: '1 m' },
  RATE_UPLOAD_IMAGE: { requests: 20, window: '1 m' },
  RATE_SHARE: { requests: 10, window: '1 m' },

  // ---- Editor UI ------------------------------------------
  /** Max image dimension before client-side resize */
  IMAGE_MAX_DIMENSION: 2048,
} as const;
