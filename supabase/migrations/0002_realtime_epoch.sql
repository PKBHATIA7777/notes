-- ============================================================
-- Migration 0002 — Realtime epoch for channel rotation
-- Run in Supabase Dashboard → SQL Editor.
--
-- Bumped on unshare and delete so old unguessable channel names
-- and client tickets become permanently invalid immediately.
-- ============================================================

ALTER TABLE public.notes
  ADD COLUMN IF NOT EXISTS realtime_epoch INTEGER NOT NULL DEFAULT 1;
