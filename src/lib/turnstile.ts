// ============================================================
// src/lib/turnstile.ts
// Server-only invisible Cloudflare Turnstile verification.
// Only challenges requests when per-IP burst rate looks automated;
// normal users never see or wait on a challenge.
// ============================================================

import { NextRequest, NextResponse } from 'next/server';
import { checkBurst } from './ratelimit';
import { LIMITS } from '@/config/limits';

export const TURNSTILE_HEADER = 'x-turnstile-token';
const SITEVERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';

export function isTurnstileConfigured(): boolean {
  const secret = process.env.TURNSTILE_SECRET_KEY;
  return Boolean(secret && !secret.startsWith('your-turnstile-'));
}

export async function verifyTurnstileToken(token: string, ip: string): Promise<boolean> {
  const secret = process.env.TURNSTILE_SECRET_KEY;
  if (!secret || secret.startsWith('your-turnstile-')) return false;
  if (!token || token.length > 4096) return false;

  try {
    const body = new URLSearchParams({
      secret,
      response: token,
      ...(ip && ip !== 'unknown' ? { remoteip: ip } : {}),
    });

    const res = await fetch(SITEVERIFY_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
    });
    if (!res.ok) return false;

    const json = (await res.json()) as { success?: boolean };
    return json.success === true;
  } catch {
    return false;
  }
}

/**
 * Check burst traffic for `scope` (`create` | `upload`).
 * If Turnstile is configured AND traffic exceeds the burst threshold,
 * require a valid `x-turnstile-token` header; otherwise return 403
 * `{ error: 'Verification required.', requireTurnstile: true }`.
 */
export async function enforceTurnstileIfAutomated(
  req: NextRequest,
  scope: 'create' | 'upload',
  ip: string,
): Promise<{ ok: true } | { ok: false; response: NextResponse }> {
  if (!isTurnstileConfigured()) {
    return { ok: true };
  }

  const threshold =
    scope === 'create'
      ? LIMITS.TURNSTILE_CREATE_BURST_THRESHOLD
      : LIMITS.TURNSTILE_UPLOAD_BURST_THRESHOLD;

  const isAutomatedBurst = await checkBurst(`burst:${scope}:ip:${ip}`, threshold, 60);
  if (!isAutomatedBurst) {
    return { ok: true };
  }

  const token = req.headers.get(TURNSTILE_HEADER);
  if (!token || !(await verifyTurnstileToken(token, ip))) {
    return {
      ok: false,
      response: NextResponse.json(
        { error: 'Verification required.', requireTurnstile: true },
        { status: 403 },
      ),
    };
  }

  return { ok: true };
}
