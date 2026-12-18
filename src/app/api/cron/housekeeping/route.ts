// ============================================================
// src/app/api/cron/housekeeping/route.ts
// Vercel Cron: deletes expired anonymous notes & orphaned images.
// Protected by CRON_SECRET Bearer token.
// ============================================================

import { NextRequest, NextResponse } from 'next/server';
import { verifyCronSecret, runHousekeeping } from '@/lib/cron';
import { getDb } from '@/lib/db';

export async function GET(req: NextRequest) {
  if (!verifyCronSecret(req)) {
    return NextResponse.json({ error: 'Unauthorized.' }, { status: 401 });
  }

  try {
    const result = await runHousekeeping(getDb());
    return NextResponse.json({ ok: true, ...result });
  } catch (e) {
    console.error('[cron/housekeeping] failed:', (e as Error).message);
    return NextResponse.json({ error: 'An error occurred.' }, { status: 500 });
  }
}
