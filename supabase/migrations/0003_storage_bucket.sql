-- ============================================================
-- Migration 0003 — Private Storage bucket for note images
-- Run in Supabase Dashboard → SQL Editor.
--
-- Creates the private 'note-images' bucket with NO public access
-- policies. All uploads, deletes, and signed URLs are issued
-- server-side using SUPABASE_SERVICE_ROLE_KEY.
-- ============================================================

INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'note-images',
  'note-images',
  false,
  4194304, -- 4 MB (matches LIMITS.MAX_IMAGE_BYTES; below Vercel 4.5 MB body limit)
  ARRAY['image/jpeg', 'image/png', 'image/webp', 'image/gif']
)
ON CONFLICT (id) DO UPDATE
SET
  public = false,
  file_size_limit = 4194304,
  allowed_mime_types = ARRAY['image/jpeg', 'image/png', 'image/webp', 'image/gif'];
