// ============================================================
// tests/integration/env.ts
// Loads .env.integration (never .env.local / production) for
// opt-in RUN_INTEGRATION=1 tests against a separate Supabase
// test project.
// ============================================================

import fs from 'fs';
import path from 'path';

export interface IntegrationEnv {
  url: string;
  anonKey: string;
  serviceRoleKey: string;
  contentEncryptionKey: string;
  contentKeyVersion: string;
  shareTokenHmacSecret: string;
  apiPrefix: string;
  cronSecret: string;
  databaseUrl?: string;
}

export function loadDotEnvFile(filePath: string): Record<string, string> {
  if (!fs.existsSync(filePath)) return {};
  const result: Record<string, string> = {};
  const lines = fs.readFileSync(filePath, 'utf8').split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    const val = line.slice(eq + 1).trim().replace(/^['"]|['"]$/g, '');
    result[key] = val;
  }
  return result;
}

export function getIntegrationEnv(): IntegrationEnv {
  const root = path.resolve(__dirname, '../..');
  const fileVars = loadDotEnvFile(path.join(root, '.env.integration'));
  const read = (k: string) => process.env[k] || fileVars[k] || '';

  const required = [
    'TEST_SUPABASE_URL',
    'TEST_SUPABASE_ANON_KEY',
    'TEST_SUPABASE_SERVICE_ROLE_KEY',
    'TEST_CONTENT_ENCRYPTION_KEY',
    'TEST_SHARE_TOKEN_HMAC_SECRET',
    'TEST_API_PREFIX',
    'TEST_CRON_SECRET',
  ];
  const missing = required.filter((k) => !read(k));
  if (missing.length > 0) {
    throw new Error(
      `Missing integration test env vars in .env.integration: ${missing.join(', ')}`,
    );
  }

  const prodVars = loadDotEnvFile(path.join(root, '.env.local'));
  const testUrl = read('TEST_SUPABASE_URL');
  if (prodVars.NEXT_PUBLIC_SUPABASE_URL && testUrl === prodVars.NEXT_PUBLIC_SUPABASE_URL) {
    throw new Error(
      'Refusing to run integration tests: TEST_SUPABASE_URL matches NEXT_PUBLIC_SUPABASE_URL in .env.local!',
    );
  }

  return {
    url: testUrl,
    anonKey: read('TEST_SUPABASE_ANON_KEY'),
    serviceRoleKey: read('TEST_SUPABASE_SERVICE_ROLE_KEY'),
    contentEncryptionKey: read('TEST_CONTENT_ENCRYPTION_KEY'),
    contentKeyVersion: read('TEST_CONTENT_KEY_VERSION') || '1',
    shareTokenHmacSecret: read('TEST_SHARE_TOKEN_HMAC_SECRET'),
    apiPrefix: read('TEST_API_PREFIX'),
    cronSecret: read('TEST_CRON_SECRET'),
    databaseUrl: read('TEST_DATABASE_URL') || undefined,
  };
}
