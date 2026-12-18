// ============================================================
// src/lib/auth.ts
// Server-side Supabase Auth session verification.
// NEVER accepts a userId from client payload/headers — always
// verifies the Bearer JWT with Supabase Auth using service role.
// ============================================================

import type { NextRequest } from 'next/server';
import { getDb } from './db';

export interface AuthSession {
  userId: string;
  email: string | null;
}

/**
 * Extract and verify `Authorization: Bearer <access_token>` via Supabase Auth.
 * Returns null if missing, malformed, expired, or invalid.
 */
export async function getAuthSession(req: NextRequest): Promise<AuthSession | null> {
  const authHeader = req.headers.get('authorization');
  if (!authHeader) return null;

  const match = authHeader.match(/^Bearer\s+(.+)$/i);
  if (!match) return null;

  const token = match[1].trim();
  if (!token || token.length > 8192) return null;

  try {
    const db = getDb();
    const { data, error } = await db.auth.getUser(token);
    if (error || !data?.user) return null;
    return {
      userId: data.user.id,
      email: data.user.email ?? null,
    };
  } catch {
    return null;
  }
}
