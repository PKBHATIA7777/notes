// ============================================================
// src/lib/db.ts
// Supabase service-role client — server-side only.
// Uses the service role key which bypasses RLS (intentional —
// all access control is enforced in API route code, not policies).
// NEVER expose this client or the service role key to the browser.
// ============================================================

import { createClient } from '@supabase/supabase-js';
import type { Database } from './database.types';

// Lazily initialised singleton
let _client: ReturnType<typeof createClient<Database>> | null = null;

export function getDb() {
  if (_client) return _client;

  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;

  if (!url || !key) {
    throw new Error(
      'Missing NEXT_PUBLIC_SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY. ' +
        'Copy .env.example → .env.local and fill in your Supabase project values.',
    );
  }

  _client = createClient<Database>(url, key, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  });

  return _client;
}
