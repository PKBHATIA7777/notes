// ============================================================
// src/app/api/cron/keepalive/route.ts
// Vercel Cron: lightweight daily query to keep Supabase free tier active.
// Protected by CRON_SECRET Bearer token.
// ============================================================

import { NextRequest, NextResponse } from 'next/server';
import { verifyCronSecret, runKeepalive } from '@/lib/cron';
import { getDb } from '@/lib/db';

export async function GET(req: NextRequest) {
  if (!verifyCronSecret(req)) {
    return NextResponse.json({ error: 'Unauthorized.' }, { status: 401 });
  }

  try {
    const result = await runKeepalive(getDb());
    return NextResponse.json(result);
  } catch (e) {
    console.error('[cron/keepalive] failed:', (e as Error).message);
    return NextResponse.json({ error: 'An error occurred.' }, { status: 500 });
  }
}
