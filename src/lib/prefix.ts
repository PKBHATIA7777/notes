// ============================================================
// src/lib/prefix.ts
// Validates the [prefix] dynamic segment against API_PREFIX env var.
// All API routes call this first. Unknown prefixes → same 404.
// This is a minor extra layer (Plan §3.8); security comes from
// the access checks in each route, not from obscurity alone.
// ============================================================

/** Returns true when the given segment matches the configured prefix. */
export function isPrefixValid(segment: string): boolean {
  const configured = process.env.API_PREFIX ?? 'xn7q';
  return segment === configured;
}
