-- ============================================================
-- Migration 0004 — Encrypted share token for owner cross-device view
-- Run in Supabase Dashboard → SQL Editor.
--
-- Adds nullable share_token_enc (BYTEA) encrypted with AES-256-GCM
-- using the existing CONTENT_ENCRYPTION_KEY and notes.key_version.
-- Lookups continue to use share_token_hmac (HMAC-SHA256).
-- RLS remains enabled on public.notes with zero client policies.
-- ============================================================

ALTER TABLE public.notes
  ADD COLUMN IF NOT EXISTS share_token_enc BYTEA;
