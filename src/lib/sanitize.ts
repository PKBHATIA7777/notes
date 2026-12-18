// ============================================================
// src/lib/sanitize.ts
// URL & plain-text sanitization helpers (XSS prevention, Plan §3.5).
// ============================================================

/**
 * Validate and sanitize a URL before allowing it in a note link.
 * Blocks `javascript:`, `data:`, `vbscript:`, `file:`, and control-char
 * obfuscations like `java\tscript:` or `  JaVaScRiPt:`.
 * Returns the trimmed safe URL or null if rejected.
 */
export function sanitizeSafeUrl(raw: string): string | null {
  if (typeof raw !== 'string') return null;

  // Strip ASCII control chars & whitespace when inspecting scheme
  const trimmed = raw.trim();
  if (!trimmed) return null;

  const schemeNormalized = trimmed.replace(/[\u0000-\u0020]+/g, '').toLowerCase();

  // Explicit dangerous scheme blocklist
  if (
    schemeNormalized.startsWith('javascript:') ||
    schemeNormalized.startsWith('data:') ||
    schemeNormalized.startsWith('vbscript:') ||
    schemeNormalized.startsWith('file:')
  ) {
    return null;
  }

  // Relative path or fragment link
  if (trimmed.startsWith('/') && !trimmed.startsWith('//')) {
    return trimmed;
  }
  if (trimmed.startsWith('#')) {
    return trimmed;
  }

  // Allowlist http:, https:, mailto:
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:' || parsed.protocol === 'mailto:') {
      return trimmed;
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Strip ASCII control characters and angle-bracket HTML tags from plain-text metadata (titles, captions).
 */
export function sanitizePlainText(raw: string, maxLen = 200): string {
  const noCtrl = raw.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '');
  return noCtrl.replace(/<[^>]*>/g, '').trim().slice(0, maxLen);
}
