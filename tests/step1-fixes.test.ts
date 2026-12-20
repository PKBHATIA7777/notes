// ============================================================
// tests/step1-fixes.test.ts
// Regression tests for FIX_Plan.md Step 1:
//   - 1.2 No duplicate Tiptap extension names & Link rejects javascript:/data:
//   - 1.3 Forged 'revoked' broadcast does not disconnect client with valid ticket;
//         real revocation (ticket 404) does disconnect and call onRevoked
//   - 1.4 API_PREFIX fails closed in production if missing or default 'xn7q'
//   - 1.7 MAX_IMAGE_BYTES stays below Vercel's 4.5 MB body limit
// ============================================================

import * as Y from 'yjs';
import { Awareness } from 'y-protocols/awareness';
import { LIMITS } from '../src/config/limits';
import { isPrefixValid } from '../src/lib/prefix';

// Mock the React NodeView component and ESM-only lowlight so buildExtensions runs in Node test env
jest.mock('../src/components/editor/NoteImageView', () => ({
  __esModule: true,
  default: () => null,
}));
jest.mock('lowlight', () => ({
  createLowlight: () => ({ register: jest.fn() }),
}));

// ---- Mocks for SupabaseRealtimeProvider forged-revoked test ----
const mockBroadcastHandlers = new Map<string, (msg: { payload?: Record<string, unknown> }) => void>();
const mockApiGetRealtimeTicket = jest.fn();

jest.mock('../src/lib/api-client', () => ({
  apiGetRealtimeTicket: (...args: unknown[]) => mockApiGetRealtimeTicket(...args),
}));

jest.mock('../src/lib/supabase-browser', () => ({
  getBrowserSupabase: () => ({
    channel: () => {
      const ch = {
        on: (
          _type: string,
          filter: { event: string },
          cb: (msg: { payload?: Record<string, unknown> }) => void,
        ) => {
          mockBroadcastHandlers.set(filter.event, cb);
          return ch;
        },
        subscribe: (cb: (status: string) => void) => {
          cb('SUBSCRIBED');
          return ch;
        },
        send: async () => ({}),
      };
      return ch;
    },
    removeChannel: async () => 'ok',
  }),
}));

import { buildExtensions } from '../src/components/editor/extensions';
import { SupabaseRealtimeProvider } from '../src/lib/realtime-provider';

/**
 * Flatten Tiptap extensions the same way Tiptap's ExtensionManager resolves them
 * (expanding StarterKit via addExtensions()).
 */
function flattenExtensionNames(extensions: ReturnType<typeof buildExtensions>): string[] {
  const names: string[] = [];
  for (const ext of extensions) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const anyExt = ext as any;
    if (anyExt.config?.addExtensions) {
      const children = anyExt.config.addExtensions.call({
        name: anyExt.name,
        options: anyExt.options,
        storage: {},
        parent: anyExt.parent,
      });
      if (Array.isArray(children)) {
        for (const child of children) {
          if (child?.name) names.push(child.name);
        }
        continue;
      }
    }
    if (anyExt?.name) {
      names.push(anyExt.name);
    }
  }
  return names;
}

describe('Step 1 fixes', () => {
  beforeEach(() => {
    mockBroadcastHandlers.clear();
    mockApiGetRealtimeTicket.mockReset();
  });

  test('1.2 buildExtensions has no duplicate extension names and Link blocks dangerous schemes', () => {
    const ydoc = new Y.Doc();
    const awareness = new Awareness(ydoc);
    const exts = buildExtensions(ydoc, awareness, { name: 'Tester', color: '#2563eb' });
    const names = flattenExtensionNames(exts);

    const seen = new Set<string>();
    const duplicates: string[] = [];
    for (const name of names) {
      if (seen.has(name)) duplicates.push(name);
      seen.add(name);
    }
    expect(duplicates).toEqual([]);
    expect(names).toContain('link');
    expect(names).toContain('underline');

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const linkExt = exts.find((e: any) => e.name === 'link') as any;
    expect(linkExt).toBeDefined();

    const { isAllowedUri, validate } = linkExt.options;
    expect(isAllowedUri('javascript:alert(1)')).toBe(false);
    expect(isAllowedUri('JaVaScRiPt:alert(1)')).toBe(false);
    expect(isAllowedUri('data:text/html,<script>alert(1)</script>')).toBe(false);
    expect(validate('javascript:alert(1)')).toBe(false);
    expect(validate('data:text/html,<script>alert(1)</script>')).toBe(false);
    expect(isAllowedUri('https://example.com')).toBe(true);
    expect(validate('https://example.com')).toBe(true);

    awareness.destroy();
    ydoc.destroy();
  });

  test('1.3 forged revoked broadcast does not disconnect client with valid ticket', async () => {
    mockApiGetRealtimeTicket.mockResolvedValue({
      status: 200,
      data: {
        ticket: 'valid-ticket',
        channelName: 'rt-channel-epoch-1',
        noteId: 'note-1',
        role: 'shared',
        epoch: 1,
        expiresAt: new Date(Date.now() + 300_000).toISOString(),
      },
    });

    const origNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
    Object.defineProperty(globalThis, 'navigator', {
      value: { onLine: true },
      configurable: true,
    });

    const onRevoked = jest.fn();
    const ydoc = new Y.Doc();
    const provider = new SupabaseRealtimeProvider({
      ydoc,
      noteId: 'note-1',
      mode: 'shared',
      shareToken: 'share-tok',
      onRevoked,
    });

    try {
      // Wait for initial connect()
      await new Promise((r) => setTimeout(r, 20));
      expect(provider.getStatus()).toBe('live');

      // Simulate a peer sending a forged 'revoked' broadcast
      const revokedHandler = mockBroadcastHandlers.get('revoked');
      expect(revokedHandler).toBeDefined();
      revokedHandler!({ payload: { reason: 'deleted' } });

      await new Promise((r) => setTimeout(r, 20));
      expect(mockApiGetRealtimeTicket).toHaveBeenCalledTimes(2);
      expect(onRevoked).not.toHaveBeenCalled();
      expect(provider.getStatus()).toBe('live');

      // Now simulate real revocation: server returns 404
      mockApiGetRealtimeTicket.mockResolvedValue({ status: 404, error: 'Not found.' });
      revokedHandler!({ payload: { reason: 'unshared' } });

      await new Promise((r) => setTimeout(r, 20));
      expect(onRevoked).toHaveBeenCalledWith('unshared');
    } finally {
      provider.destroy();
      ydoc.destroy();
      if (origNavigator) {
        Object.defineProperty(globalThis, 'navigator', origNavigator);
      } else {
        delete (globalThis as Record<string, unknown>).navigator;
      }
    }
  });

  test('1.4 API_PREFIX fails closed in production when missing or example value', () => {
    const origEnv = process.env.NODE_ENV;
    const origPrefix = process.env.API_PREFIX;
    const mutableEnv = process.env as Record<string, string | undefined>;

    try {
      mutableEnv.NODE_ENV = 'production';

      delete mutableEnv.API_PREFIX;
      expect(() => isPrefixValid('xn7q')).toThrow(/Invalid API_PREFIX/i);

      mutableEnv.API_PREFIX = 'xn7q';
      expect(() => isPrefixValid('xn7q')).toThrow(/Invalid API_PREFIX/i);

      mutableEnv.API_PREFIX = 'custom9x2k';
      expect(isPrefixValid('custom9x2k')).toBe(true);
      expect(isPrefixValid('xn7q')).toBe(false);

      mutableEnv.NODE_ENV = 'development';
      delete mutableEnv.API_PREFIX;
      expect(isPrefixValid('xn7q')).toBe(true);
    } finally {
      mutableEnv.NODE_ENV = origEnv;
      mutableEnv.API_PREFIX = origPrefix;
    }
  });

  test('1.7 MAX_IMAGE_BYTES is safely below Vercel 4.5 MB serverless body limit', () => {
    expect(LIMITS.MAX_IMAGE_BYTES).toBeLessThan(4.5 * 1024 * 1024);
    expect(LIMITS.MAX_IMAGE_BYTES).toBe(4 * 1024 * 1024);
  });
});
