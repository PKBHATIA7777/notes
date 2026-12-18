-- ============================================================
-- Migration 0001 — Initial schema
-- Run in Supabase SQL editor or via supabase CLI:
--   supabase db push
-- ============================================================

-- ----------------------------------------------------------------
-- Enable pgcrypto for gen_random_bytes (used for id generation
-- as a fallback; we generate IDs in application code instead).
-- ----------------------------------------------------------------
CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- ----------------------------------------------------------------
-- notes
-- ----------------------------------------------------------------
CREATE TABLE IF NOT EXISTS notes (
  id                TEXT        PRIMARY KEY,          -- 128-bit random, base64url (app-generated)
  owner_key_hash    TEXT,                             -- SHA-256 of the 256-bit owner key; NULL if signed-in only
  owner_user_id     UUID        REFERENCES auth.users(id) ON DELETE SET NULL,
  title             TEXT        NOT NULL DEFAULT '',
  content_enc       BYTEA,                            -- AES-256-GCM encrypted Yjs state
  key_version       SMALLINT    NOT NULL DEFAULT 1,   -- encryption key rotation version
  share_token_hmac  TEXT,                             -- HMAC-SHA256 of share token; NULL when not shared
  is_shared         BOOLEAN     NOT NULL DEFAULT FALSE,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_activity_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at        TIMESTAMPTZ                       -- NULL = never (signed-in notes); set for anonymous
);

-- Indexes used by API routes
CREATE INDEX IF NOT EXISTS notes_owner_key_hash_idx    ON notes (owner_key_hash)   WHERE owner_key_hash IS NOT NULL;
CREATE INDEX IF NOT EXISTS notes_owner_user_id_idx     ON notes (owner_user_id)    WHERE owner_user_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS notes_share_token_hmac_idx  ON notes (share_token_hmac) WHERE share_token_hmac IS NOT NULL;
CREATE INDEX IF NOT EXISTS notes_last_activity_at_idx  ON notes (last_activity_at);  -- expiry cron

-- ----------------------------------------------------------------
-- note_versions  (capped at 20 per note; enforced by application)
-- ----------------------------------------------------------------
CREATE TABLE IF NOT EXISTS note_versions (
  id          BIGSERIAL   PRIMARY KEY,
  note_id     TEXT        NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
  content_enc BYTEA       NOT NULL,
  key_version SMALLINT    NOT NULL DEFAULT 1,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS note_versions_note_id_idx ON note_versions (note_id, created_at DESC);

-- ----------------------------------------------------------------
-- note_images
-- ----------------------------------------------------------------
CREATE TABLE IF NOT EXISTS note_images (
  id            UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  note_id       TEXT        NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
  storage_path  TEXT        NOT NULL,   -- randomised path in private bucket
  size_bytes    INTEGER     NOT NULL,
  mime          TEXT        NOT NULL,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS note_images_note_id_idx ON note_images (note_id);

-- ----------------------------------------------------------------
-- user_notes  (signed-in sidebar: links a user to their notes)
-- ----------------------------------------------------------------
CREATE TABLE IF NOT EXISTS user_notes (
  user_id         UUID        NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  note_id         TEXT        NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
  added_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_id, note_id)
);

CREATE INDEX IF NOT EXISTS user_notes_user_id_idx ON user_notes (user_id, added_at DESC);

-- ----------------------------------------------------------------
-- reports  (abuse reports from shared note pages)
-- ----------------------------------------------------------------
CREATE TABLE IF NOT EXISTS reports (
  id         BIGSERIAL   PRIMARY KEY,
  note_id    TEXT        NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
  reason     TEXT        NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ----------------------------------------------------------------
-- Row Level Security
-- ALL tables: RLS ON, ZERO policies that allow anon/authenticated
-- direct access. The browser NEVER talks to the DB directly.
-- All access goes through Next.js API routes using the service role.
-- ----------------------------------------------------------------
ALTER TABLE notes        ENABLE ROW LEVEL SECURITY;
ALTER TABLE note_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE note_images   ENABLE ROW LEVEL SECURITY;
ALTER TABLE user_notes    ENABLE ROW LEVEL SECURITY;
ALTER TABLE reports       ENABLE ROW LEVEL SECURITY;

-- No policies created → no client can read or write any row.
-- The service-role key (server-only env var) bypasses RLS entirely.

-- ----------------------------------------------------------------
-- Auto-update updated_at on notes
-- ----------------------------------------------------------------
CREATE OR REPLACE FUNCTION update_updated_at()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER notes_updated_at
  BEFORE UPDATE ON notes
  FOR EACH ROW EXECUTE FUNCTION update_updated_at();
