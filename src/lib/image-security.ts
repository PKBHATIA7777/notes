// ============================================================
// src/lib/image-security.ts
// Server-only image validation & sanitization:
//  - Magic-byte verification (allowlist: JPG, PNG, WebP, GIF only; NEVER SVG)
//  - Metadata / EXIF / GPS / XMP stripping per format
//  - Size cap enforcement
// ============================================================

import { LIMITS } from '@/config/limits';

export type AllowedImageMime = 'image/jpeg' | 'image/png' | 'image/webp' | 'image/gif';

export interface DetectedImage {
  mime: AllowedImageMime;
  ext: 'jpg' | 'png' | 'webp' | 'gif';
}

export class ImageValidationError extends Error {
  constructor(
    message: string,
    public readonly statusCode: 400 | 413 = 400,
  ) {
    super(message);
  }
}

/**
 * Verify image type strictly from file magic bytes (never extension or Content-Type).
 * Rejects SVG, HTML, executables, and any other file type.
 */
export function detectImageType(buf: Buffer): DetectedImage | null {
  if (buf.length < 12) return null;

  // JPEG: FF D8 FF
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return { mime: 'image/jpeg', ext: 'jpg' };
  }

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a
  ) {
    return { mime: 'image/png', ext: 'png' };
  }

  // WebP: "RIFF" <4 bytes> "WEBP"
  if (
    buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buf.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return { mime: 'image/webp', ext: 'webp' };
  }

  // GIF: "GIF87a" or "GIF89a"
  const header6 = buf.subarray(0, 6).toString('ascii');
  if (header6 === 'GIF87a' || header6 === 'GIF89a') {
    return { mime: 'image/gif', ext: 'gif' };
  }

  return null;
}

/**
 * Strip EXIF, GPS, XMP, IPTC, and comment metadata from an image buffer.
 */
export function stripImageMetadata(buf: Buffer, mime: AllowedImageMime): Buffer {
  switch (mime) {
    case 'image/jpeg':
      return stripJpegMetadata(buf);
    case 'image/png':
      return stripPngMetadata(buf);
    case 'image/webp':
      return stripWebpMetadata(buf);
    case 'image/gif':
      return stripGifMetadata(buf);
  }
}

/**
 * Validate raw uploaded bytes and return metadata-stripped bytes.
 */
export function validateAndSanitizeImage(raw: Buffer): {
  buffer: Buffer;
  mime: AllowedImageMime;
  ext: 'jpg' | 'png' | 'webp' | 'gif';
} {
  if (raw.length === 0) {
    throw new ImageValidationError('Image file is empty.', 400);
  }
  if (raw.length > LIMITS.MAX_IMAGE_BYTES) {
    const maxMb = Math.round((LIMITS.MAX_IMAGE_BYTES / (1024 * 1024)) * 10) / 10;
    throw new ImageValidationError(`Image is too large (max ${maxMb} MB).`, 413);
  }

  const detected = detectImageType(raw);
  if (!detected) {
    throw new ImageValidationError(
      'Unsupported file type. Only JPG, PNG, WebP, and GIF images are allowed.',
      400,
    );
  }

  const sanitized = stripImageMetadata(raw, detected.mime);
  if (sanitized.length === 0 || sanitized.length > LIMITS.MAX_IMAGE_BYTES) {
    throw new ImageValidationError('Invalid or corrupted image file.', 400);
  }

  return { buffer: sanitized, mime: detected.mime, ext: detected.ext };
}

// ---- Format-specific metadata strippers --------------------

function stripJpegMetadata(buf: Buffer): Buffer {
  if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) {
    throw new ImageValidationError('Invalid JPEG file.', 400);
  }

  const out: Buffer[] = [Buffer.from([0xff, 0xd8])];
  let offset = 2;

  while (offset < buf.length) {
    if (buf[offset] !== 0xff) {
      throw new ImageValidationError('Invalid JPEG marker stream.', 400);
    }
    while (offset < buf.length && buf[offset] === 0xff) {
      offset++;
    }
    if (offset >= buf.length) break;

    const marker = buf[offset++];

    // EOI
    if (marker === 0xd9) {
      out.push(Buffer.from([0xff, 0xd9]));
      break;
    }

    // Standalone markers (TEM, RST0-RST7)
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      out.push(Buffer.from([0xff, marker]));
      continue;
    }

    // SOS (Start of Scan) — copy rest of image scan stream verbatim
    if (marker === 0xda) {
      out.push(Buffer.from([0xff, 0xda]));
      out.push(buf.subarray(offset));
      break;
    }

    if (offset + 2 > buf.length) {
      throw new ImageValidationError('Truncated JPEG segment.', 400);
    }
    const segLen = buf.readUInt16BE(offset);
    if (segLen < 2 || offset + segLen > buf.length) {
      throw new ImageValidationError('Invalid JPEG segment length.', 400);
    }

    // Strip APP1..APP15 (0xE1..0xEF: EXIF, GPS, XMP, IPTC, ICC) and COM (0xFE)
    const isMetadata = (marker >= 0xe1 && marker <= 0xef) || marker === 0xfe;
    if (!isMetadata) {
      out.push(Buffer.from([0xff, marker]));
      out.push(buf.subarray(offset, offset + segLen));
    }
    offset += segLen;
  }

  return Buffer.concat(out);
}

const PNG_DROP_CHUNKS = new Set(['eXIf', 'tEXt', 'zTXt', 'iTXt', 'tIME']);

function stripPngMetadata(buf: Buffer): Buffer {
  const out: Buffer[] = [buf.subarray(0, 8)];
  let offset = 8;
  let seenEnd = false;

  while (offset + 8 <= buf.length) {
    const len = buf.readUInt32BE(offset);
    const type = buf.subarray(offset + 4, offset + 8).toString('ascii');
    const totalLen = 12 + len; // 4 len + 4 type + data + 4 crc

    if (offset + totalLen > buf.length) {
      throw new ImageValidationError('Truncated PNG chunk.', 400);
    }

    if (!PNG_DROP_CHUNKS.has(type)) {
      out.push(buf.subarray(offset, offset + totalLen));
    }

    offset += totalLen;
    if (type === 'IEND') {
      seenEnd = true;
      break;
    }
  }

  if (!seenEnd) {
    throw new ImageValidationError('Invalid PNG file (missing IEND).', 400);
  }
  return Buffer.concat(out);
}

function stripWebpMetadata(buf: Buffer): Buffer {
  const chunks: Buffer[] = [];
  let offset = 12; // skip "RIFF" + size + "WEBP"

  while (offset + 8 <= buf.length) {
    const fourCC = buf.subarray(offset, offset + 4).toString('ascii');
    const size = buf.readUInt32LE(offset + 4);
    const paddedSize = size + (size % 2);
    const totalLen = 8 + paddedSize;

    if (offset + totalLen > buf.length) {
      throw new ImageValidationError('Truncated WebP chunk.', 400);
    }

    // Drop EXIF and XMP metadata chunks
    if (fourCC !== 'EXIF' && fourCC !== 'XMP ') {
      const chunkBuf = Buffer.from(buf.subarray(offset, offset + totalLen));
      // Clear EXIF (bit 3 = 0x08) and XMP (bit 2 = 0x04) flags in VP8X header
      if (fourCC === 'VP8X' && size >= 4) {
        chunkBuf[8] = chunkBuf[8] & ~(0x08 | 0x04);
      }
      chunks.push(chunkBuf);
    }

    offset += totalLen;
  }

  const body = Buffer.concat(chunks);
  const header = Buffer.alloc(12);
  header.write('RIFF', 0, 'ascii');
  header.writeUInt32LE(4 + body.length, 4);
  header.write('WEBP', 8, 'ascii');
  return Buffer.concat([header, body]);
}

function stripGifMetadata(buf: Buffer): Buffer {
  // Basic GIF sanity check + strip Comment Extensions (0x21 0xFE) & XMP App Extensions
  if (buf.length < 14) {
    throw new ImageValidationError('Invalid GIF file.', 400);
  }
  const packed = buf[10];
  const hasGct = (packed & 0x80) !== 0;
  const gctSize = hasGct ? 3 * (1 << ((packed & 0x07) + 1)) : 0;
  let offset = 13 + gctSize;
  if (offset > buf.length) {
    throw new ImageValidationError('Invalid GIF color table.', 400);
  }

  const out: Buffer[] = [buf.subarray(0, offset)];

  const skipSubBlocks = (pos: number): number => {
    while (pos < buf.length) {
      const subLen = buf[pos++];
      if (subLen === 0) return pos;
      pos += subLen;
    }
    return buf.length;
  };

  while (offset < buf.length) {
    const introducer = buf[offset];
    if (introducer === 0x3b) {
      // Trailer
      out.push(Buffer.from([0x3b]));
      break;
    }
    if (introducer === 0x2c) {
      // Image descriptor (10 bytes) + optional LCT + LZW min code size + sub-blocks
      if (offset + 10 > buf.length) break;
      const imgPacked = buf[offset + 9];
      const hasLct = (imgPacked & 0x80) !== 0;
      const lctSize = hasLct ? 3 * (1 << ((imgPacked & 0x07) + 1)) : 0;
      let pos = offset + 10 + lctSize + 1; // +1 for LZW min code size
      if (pos > buf.length) break;
      pos = skipSubBlocks(pos);
      out.push(buf.subarray(offset, pos));
      offset = pos;
      continue;
    }
    if (introducer === 0x21 && offset + 2 < buf.length) {
      const label = buf[offset + 1];
      let pos = offset + 2;
      if (label === 0xfe) {
        // Comment extension — strip
        offset = skipSubBlocks(pos);
        continue;
      }
      if (label === 0xff && pos < buf.length) {
        const blockSize = buf[pos];
        const appId = buf.subarray(pos + 1, pos + 1 + blockSize).toString('ascii');
        pos = skipSubBlocks(pos + 1 + blockSize);
        // Strip XMP application extensions, keep NETSCAPE2.0 animation blocks
        if (appId.startsWith('XMP Data')) {
          offset = pos;
          continue;
        }
        out.push(buf.subarray(offset, pos));
        offset = pos;
        continue;
      }
      // Graphic control / plain text extension
      if (pos < buf.length) {
        const blockSize = buf[pos];
        pos = skipSubBlocks(pos + 1 + blockSize);
        out.push(buf.subarray(offset, pos));
        offset = pos;
        continue;
      }
    }
    // Fallback: copy remainder
    out.push(buf.subarray(offset));
    break;
  }

  return Buffer.concat(out);
}
