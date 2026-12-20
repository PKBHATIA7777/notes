// ============================================================
// src/lib/prefix.ts
// Validates the [prefix] dynamic segment against API_PREFIX env var.
// All API routes call this first. Unknown prefixes → same 404.
// This is a minor extra layer (Plan §3.8); security comes from
// the access checks in each route, not from obscurity alone.
// ============================================================

const PUBLIC_EXAMPLE_PREFIX = 'xn7q';

/**
 * Resolve the configured API prefix.
 * In production, fail closed if API_PREFIX is missing or still set to the
 * public example value from .env.example.
 */
function getConfiguredPrefix(): string {
  const configured = process.env.API_PREFIX?.trim();
  if (process.env.NODE_ENV === 'production') {
    if (!configured || configured === PUBLIC_EXAMPLE_PREFIX) {
      throw new Error(
        `Invalid API_PREFIX in production: set a custom value different from '${PUBLIC_EXAMPLE_PREFIX}'.`,
      );
    }
    return configured;
  }
  return configured || PUBLIC_EXAMPLE_PREFIX;
}

/** Returns true when the given segment matches the configured prefix. */
export function isPrefixValid(segment: string): boolean {
  return segment === getConfiguredPrefix();
}
