// ============================================================
// src/lib/api-helpers.ts
// Shared utilities used by every API route.
//
// Security order every route must follow (Plan §3.2):
//   1. Rate limit
//   2. Input validation (Zod, reject unknown fields)
//   3. Access check (owner key / share token / session)
//   4. Action
// ============================================================

import { NextRequest, NextResponse } from 'next/server';
import { ZodError } from 'zod';

// ---- Generic error responses --------------------------------

/**
 * Returns the identical generic 404 for missing notes AND
 * notes the caller has no access to (Plan §2 "Failure behaviour").
 * Same body, same status — never reveals which case it is.
 */
export function notFound(): NextResponse {
  return NextResponse.json({ error: 'Not found.' }, { status: 404 });
}

/** 429 — rate limit exceeded */
export function tooManyRequests(): NextResponse {
  return NextResponse.json({ error: 'Too many requests.' }, { status: 429 });
}

/** 400 — validation error; details intentionally generic */
export function badRequest(msg = 'Invalid request.'): NextResponse {
  return NextResponse.json({ error: msg }, { status: 400 });
}

/** 413 — payload too large */
export function payloadTooLarge(): NextResponse {
  return NextResponse.json({ error: 'Payload too large.' }, { status: 413 });
}

/** 500 — internal error; NO details leaked to the client */
export function serverError(): NextResponse {
  return NextResponse.json({ error: 'An error occurred.' }, { status: 500 });
}

// ---- Input parsing -----------------------------------------

/**
 * Parse and validate a JSON body with a Zod schema.
 * Returns { data } on success or { error: NextResponse } on failure.
 * Unknown fields are stripped by Zod `.strip()` (default).
 */
export async function parseBody<T>(
  req: NextRequest,
  schema: { safeParse: (v: unknown) => { success: true; data: T } | { success: false; error: ZodError } },
): Promise<{ data: T; error?: undefined } | { data?: undefined; error: NextResponse }> {
  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    return { error: badRequest('Body must be valid JSON.') };
  }

  const result = schema.safeParse(raw);
  if (!result.success) {
    return { error: badRequest() };
  }
  return { data: result.data };
}

// ---- IP extraction -----------------------------------------

/**
 * Best-effort IP extraction for rate-limit keys.
 * Vercel sets x-forwarded-for; fall back to a placeholder so
 * the rate limiter always has something to key on.
 */
export function getIp(req: NextRequest): string {
  const fwd = req.headers.get('x-forwarded-for');
  if (fwd) return fwd.split(',')[0].trim();
  return 'unknown';
}

// ---- Owner-key header extraction ---------------------------

/** Header name the client uses to send the owner key (hex). */
export const OWNER_KEY_HEADER = 'x-owner-key';

/**
 * Extract and lightly validate the owner key from request headers.
 * Returns the hex string or null if missing/malformed.
 */
export function getOwnerKey(req: NextRequest): string | null {
  const val = req.headers.get(OWNER_KEY_HEADER);
  if (!val) return null;
  // Must be exactly 64 hex chars (256-bit / 32 bytes)
  if (!/^[0-9a-f]{64}$/i.test(val)) return null;
  return val.toLowerCase();
}

// ---- Share-token header extraction & validation ------------

/** Header name the client uses to send a share token (never in API URL). */
export const SHARE_TOKEN_HEADER = 'x-share-token';

/** Share tokens are 32-64 base64url chars (192-bit+ random). */
export function isValidShareToken(token: string): boolean {
  return /^[A-Za-z0-9_-]{32,64}$/.test(token);
}

export function getShareToken(req: NextRequest): string | null {
  const val = req.headers.get(SHARE_TOKEN_HEADER);
  if (!val || !isValidShareToken(val)) return null;
  return val;
}

// ---- Note ID validation ------------------------------------

/** Note IDs are base64url strings of 128-bit (22 chars). */
export function isValidNoteId(id: string): boolean {
  return /^[A-Za-z0-9_-]{22}$/.test(id);
}

// ---- Note ID generation (server-side) ----------------------
import { randomBytes } from 'crypto';

/** Generate a cryptographically random 128-bit note ID as base64url (22 chars). */
export function generateNoteId(): string {
  return randomBytes(16).toString('base64url');
}
