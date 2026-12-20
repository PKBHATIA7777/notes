'use client';

// ============================================================
// src/lib/image-compress.ts
// Browser-side image validation & compression before upload.
// Resizes to LIMITS.IMAGE_MAX_DIMENSION and targets
// <= LIMITS.IMAGE_COMPRESS_TARGET_BYTES to preserve free Storage.
// Also strips EXIF automatically for Canvas-reencoded images.
// ============================================================

import { LIMITS } from '@/config/limits';

const ALLOWED_INPUT_TYPES = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/gif',
]);

export function isAllowedImageMimeHint(type: string): boolean {
  return ALLOWED_INPUT_TYPES.has(type.toLowerCase());
}

/**
 * Compress/resize an image File in the browser before upload.
 * - Rejects non-JPG/PNG/WebP/GIF files (e.g. SVG) with a friendly message.
 * - Preserves GIFs untouched (so animated GIFs keep animating) if <= MAX_IMAGE_BYTES.
 * - Scales down images larger than IMAGE_MAX_DIMENSION and encodes to WebP/JPEG
 *   stepping quality down to hit IMAGE_COMPRESS_TARGET_BYTES when possible.
 */
export async function compressImageForUpload(file: File): Promise<File> {
  const type = file.type.toLowerCase();
  if (type && !ALLOWED_INPUT_TYPES.has(type)) {
    throw new Error('Only JPG, PNG, WebP, and GIF images are supported.');
  }

  const maxMb = Math.round((LIMITS.MAX_IMAGE_BYTES / (1024 * 1024)) * 10) / 10;

  // Keep GIFs as-is so animations aren't lost
  if (type === 'image/gif') {
    if (file.size > LIMITS.MAX_IMAGE_BYTES) {
      throw new Error(`Image is too large. Animated GIFs must be ${maxMb} MB or smaller.`);
    }
    return file;
  }

  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    throw new Error('Could not read this file as a valid JPG, PNG, WebP, or GIF image.');
  }

  try {
    const maxDim = LIMITS.IMAGE_MAX_DIMENSION;
    let { width, height } = bitmap;

    if (width > maxDim || height > maxDim) {
      const ratio = Math.min(maxDim / width, maxDim / height);
      width = Math.max(1, Math.round(width * ratio));
      height = Math.max(1, Math.round(height * ratio));
    }

    // If file is already small enough and didn't need resizing, still pass through
    // canvas for JPEG/PNG/WebP? Yes — canvas re-encode strips client EXIF too!
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas 2D unavailable.');

    ctx.drawImage(bitmap, 0, 0, width, height);

    // Prefer WebP for best compression (supports alpha too); fallback to JPEG
    const outMime = type === 'image/png' || type === 'image/webp' ? 'image/webp' : 'image/jpeg';
    const ext = outMime === 'image/webp' ? 'webp' : 'jpg';

    let blob: Blob | null = null;
    for (const quality of [0.85, 0.72, 0.58]) {
      blob = await canvasToBlob(canvas, outMime, quality);
      if (blob && blob.size <= LIMITS.IMAGE_COMPRESS_TARGET_BYTES) {
        break;
      }
    }

    if (!blob) {
      throw new Error('Image compression failed.');
    }

    // If compressed result is somehow larger than original small file, keep original
    if (blob.size > file.size && file.size <= LIMITS.IMAGE_COMPRESS_TARGET_BYTES && width === bitmap.width && height === bitmap.height) {
      return file;
    }

    if (blob.size > LIMITS.MAX_IMAGE_BYTES) {
      throw new Error(`Image is too large (still over ${maxMb} MB after compression). Please choose a smaller image.`);
    }

    return new File([blob], `image.${ext}`, { type: outMime });
  } finally {
    bitmap.close();
  }
}

function canvasToBlob(canvas: HTMLCanvasElement, type: string, quality: number): Promise<Blob | null> {
  return new Promise((resolve) => {
    canvas.toBlob((b) => resolve(b), type, quality);
  });
}
