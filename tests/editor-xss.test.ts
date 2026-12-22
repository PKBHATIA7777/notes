/**
 * @jest-environment jsdom
 */
// ============================================================
// tests/editor-xss.test.ts
// Real-DOM (jsdom) XSS regression tests (Fix Step 3.3):
//   - Pastes/inserts malicious HTML (<script>, onerror, javascript:/data: links,
//     SVG) into a real Tiptap Editor wired with buildExtensions()
//   - Verifies image captions in NoteImageExtension & NoteImageView are inert
//   - Verifies note titles in Sidebar render escaped text with no executable DOM
// ============================================================

import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Editor } from '@tiptap/core';
import * as Y from 'yjs';
import { Awareness } from 'y-protocols/awareness';

// Mock ESM-only lowlight for Jest CommonJS runner
jest.mock('lowlight', () => ({
  createLowlight: () => ({
    register: jest.fn(),
    registered: () => false,
    listLanguages: () => [],
    highlight: () => ({ children: [] }),
    highlightAuto: () => ({ children: [] }),
  }),
}));

// Mock AuthContext & local-db/api-client so Sidebar renders cleanly in jsdom
jest.mock('../src/components/AuthContext', () => ({
  useAuth: () => ({ user: null, syncVersion: 0 }),
}));

const xssTitle = '<script>window.__xss=9</script><img src=x onerror="window.__xss=10">';
jest.mock('../src/lib/local-db', () => ({
  sidebarList: async () => [
    {
      id: 'AAAAAAAAAAAAAAAAAAAAAA',
      access: 'owner',
      ownerKey: 'a'.repeat(64),
      title: xssTitle,
      updatedAt: '2026-12-20T00:00:00.000Z',
    },
  ],
  sidebarDelete: async () => {},
  sidebarUpsert: async () => {},
  keyDelete: async () => {},
}));

jest.mock('../src/lib/api-client', () => ({
  apiDeleteNote: async () => ({ status: 200 }),
  apiListNotes: async () => ({ status: 200, data: { notes: [], sharedNotes: [] } }),
  apiGetAccountNotes: async () => ({ status: 200, data: { notes: [], savedSharedNotes: [] } }),
  apiRemoveSavedSharedFromAccount: async () => ({ status: 200 }),
  apiGetImageSignedUrl: async () => ({ status: 404 }),
}));

import { buildExtensions } from '../src/components/editor/extensions';
import Sidebar from '../src/components/Sidebar';
import { createRoot } from 'react-dom/client';
import { act } from 'react';

function assertNoExecutableHtml(html: string, opts: { allowLucideIcons?: boolean } = {}) {
  const tpl = document.createElement('template');
  tpl.innerHTML = html;

  expect(tpl.content.querySelectorAll('script')).toHaveLength(0);
  if (opts.allowLucideIcons) {
    // Only allow Lucide UI icon SVGs — never arbitrary injected SVG elements
    tpl.content.querySelectorAll('svg').forEach((svg) => {
      expect(svg.classList.contains('lucide')).toBe(true);
    });
  } else {
    expect(tpl.content.querySelectorAll('svg')).toHaveLength(0);
  }
  expect(tpl.content.querySelectorAll('iframe, object, embed')).toHaveLength(0);

  // Check every element for inline on* event handlers or dangerous URL attributes
  const all = tpl.content.querySelectorAll('*');
  all.forEach((el) => {
    for (const attr of Array.from(el.attributes)) {
      const name = attr.name.toLowerCase();
      const val = attr.value.replace(/[\u0000-\u0020]+/g, '').toLowerCase();
      expect(name.startsWith('on')).toBe(false);
      if (name === 'href' || name === 'src' || name === 'xlink:href') {
        expect(val.startsWith('javascript:')).toBe(false);
        expect(val.startsWith('data:text/html')).toBe(false);
        expect(val.startsWith('vbscript:')).toBe(false);
      }
    }
  });
}

describe('Editor & UI XSS tests (jsdom)', () => {
  beforeAll(() => {
    (globalThis as unknown as Record<string, boolean>).IS_REACT_ACT_ENVIRONMENT = true;
  });

  test('editor strips/neutralizes <script>, onerror, SVG, and javascript:/data: links', () => {
    const ydoc = new Y.Doc();
    const awareness = new Awareness(ydoc);
    const editor = new Editor({
      element: document.createElement('div'),
      extensions: buildExtensions(ydoc, awareness, { name: 'Tester', color: '#2563eb' }),
    });

    try {
      const maliciousHtml = [
        '<p>Hello</p>',
        '<script>window.__xss = 1;</script>',
        '<p><img src="x" onerror="window.__xss = 2"></p>',
        '<p><a href="javascript:alert(1)">BadJS</a></p>',
        '<p><a href="JaVaScRiPt:alert(2)">MixedJS</a></p>',
        '<p><a href="data:text/html,<script>alert(3)</script>">BadData</a></p>',
        '<p><a href="https://example.com/ok">GoodLink</a></p>',
        '<svg onload="window.__xss = 4"><script>alert(4)</script></svg>',
      ].join('');

      // Simulate inserting/pasting malicious HTML into the editor
      editor.commands.setContent(maliciousHtml);

      const outHtml = editor.getHTML();
      assertNoExecutableHtml(outHtml);

      // Safe text & safe link still survive
      expect(outHtml).toContain('Hello');
      expect(outHtml).toContain('https://example.com/ok');

      // Also check live DOM inside ProseMirror
      assertNoExecutableHtml(editor.view.dom.innerHTML);
      expect((window as unknown as Record<string, unknown>).__xss).toBeUndefined();
    } finally {
      editor.destroy();
      awareness.destroy();
      ydoc.destroy();
    }
  });

  test('image caption with malicious HTML stays strictly inert in serialized HTML and DOM', () => {
    const ydoc = new Y.Doc();
    const awareness = new Awareness(ydoc);
    const editor = new Editor({
      element: document.createElement('div'),
      extensions: buildExtensions(ydoc, awareness, { name: 'Tester', color: '#2563eb' }),
    });

    try {
      const payload = '<script>alert(1)</script><img src=x onerror=alert(2)>';
      editor.commands.insertContent({
        type: 'noteImage',
        attrs: {
          imageId: '11111111-1111-1111-1111-111111111111',
          caption: payload,
        },
      });

      const outHtml = editor.getHTML();
      assertNoExecutableHtml(outHtml);

      // Caption lives inside an escaped data-caption attribute, never as raw DOM nodes
      const parsed = document.createElement('template');
      parsed.innerHTML = outHtml;
      const imgDiv = parsed.content.querySelector('div[data-note-image]');
      expect(imgDiv).not.toBeNull();
      expect(imgDiv?.getAttribute('data-caption')).toBe(payload);
      expect(imgDiv?.children).toHaveLength(0);
    } finally {
      editor.destroy();
      awareness.destroy();
      ydoc.destroy();
    }
  });

  test('sidebar renders malicious note titles as escaped text with no executable HTML', async () => {
    // Check SSR static markup first
    const staticHtml = renderToStaticMarkup(
      React.createElement(Sidebar, {
        currentNoteId: null,
        onNoteSelect: () => {},
        onNewNote: () => {},
        refreshTrigger: 0,
      }),
    );
    assertNoExecutableHtml(staticHtml, { allowLucideIcons: true });

    // Hydrate/mount inside jsdom so useEffect populates the malicious entry title
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    try {
      await act(async () => {
        root.render(
          React.createElement(Sidebar, {
            currentNoteId: null,
            onNoteSelect: () => {},
            onNewNote: () => {},
            refreshTrigger: 1,
          }),
        );
        await new Promise((r) => setTimeout(r, 20));
      });

      expect(container.textContent).toContain(xssTitle);
      assertNoExecutableHtml(container.innerHTML, { allowLucideIcons: true });
      expect((window as unknown as Record<string, unknown>).__xss).toBeUndefined();
    } finally {
      await act(async () => {
        root.unmount();
      });
      container.remove();
    }
  });
});
