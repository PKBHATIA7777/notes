'use client';

// ============================================================
// src/components/editor/NoteEditor.tsx
// Core editor component: Tiptap + Yjs + IndexedDB persistence.
// Step 1: local-only. Steps 2-4 will add cloud sync.
// ============================================================

import { useEditor, EditorContent } from '@tiptap/react';
import { useEffect, useRef, useState, useCallback } from 'react';
import * as Y from 'yjs';
import { buildExtensions } from './extensions';
import Toolbar from './Toolbar';
import SlashMenu from './SlashMenu';
import { localGet, localSet } from '@/lib/local-db';

const LOCAL_DOC_KEY = 'draft-yjs-state';
const SAVE_DEBOUNCE_MS = 800;

type SlashState = { query: string; position: { top: number; left: number } } | null;

export default function NoteEditor() {
  const ydocRef = useRef<Y.Doc | null>(null);
  const [slashState, setSlashState] = useState<SlashState>(null);
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Initialise Yjs doc once
  if (!ydocRef.current) {
    ydocRef.current = new Y.Doc();
  }
  const ydoc = ydocRef.current;

  // Load persisted Yjs state from IndexedDB on first mount
  useEffect(() => {
    (async () => {
      const saved = await localGet<Uint8Array>(LOCAL_DOC_KEY);
      if (saved) {
        Y.applyUpdate(ydoc, saved);
      }
    })();
  }, [ydoc]);

  // Debounced save to IndexedDB
  const scheduleSave = useCallback(() => {
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    saveTimerRef.current = setTimeout(async () => {
      const state = Y.encodeStateAsUpdate(ydoc);
      await localSet(LOCAL_DOC_KEY, state);
    }, SAVE_DEBOUNCE_MS);
  }, [ydoc]);

  const editor = useEditor({
    extensions: buildExtensions(),
    editorProps: {
      attributes: {
        class: 'outline-none min-h-screen',
      },
    },
    onUpdate({ editor: e }) {
      scheduleSave();

      // Slash menu detection: look for "/" at the start of a word
      const { selection } = e.state;
      const { $from } = selection;
      const textBefore = $from.parent.textContent.slice(0, $from.parentOffset);
      const slashMatch = textBefore.match(/\/([a-zA-Z0-9 ]*)$/);

      if (slashMatch) {
        // Get caret position for menu placement
        const coords = e.view.coordsAtPos($from.pos);
        setSlashState({
          query: slashMatch[1],
          position: { top: coords.bottom + 4, left: coords.left },
        });
      } else {
        setSlashState(null);
      }
    },
    // Sync editor updates into Yjs (simple approach for Step 1)
    onCreate({ editor: e }) {
      // When Yjs doc updates from outside (e.g. IndexedDB load), sync editor
      ydoc.on('update', () => {
        // No-op for Step 1 — editor and Yjs are synced via Collaboration extension in Step 4
      });
    },
  });

  // Dismiss slash menu on Escape
  useEffect(() => {
    if (!editor) return;
    const handler = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setSlashState(null);
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [editor]);

  return (
    <div className="flex min-h-screen flex-col bg-white dark:bg-gray-950">
      {editor && <Toolbar editor={editor} />}

      <div className="mx-auto w-full max-w-3xl flex-1 px-4 py-8 sm:px-6 lg:px-8">
        <EditorContent
          editor={editor}
          className="prose prose-gray max-w-none dark:prose-invert prose-headings:font-semibold prose-code:before:content-none prose-code:after:content-none focus:outline-none"
        />
      </div>

      {/* Slash command menu */}
      {editor && slashState && (
        <SlashMenu
          editor={editor}
          query={slashState.query}
          position={slashState.position}
          onSelect={() => {
            // Delete the "/query" text that triggered the menu
            const { selection } = editor.state;
            const { $from } = selection;
            const textBefore = $from.parent.textContent.slice(0, $from.parentOffset);
            const slashMatch = textBefore.match(/\/([a-zA-Z0-9 ]*)$/);
            if (slashMatch) {
              editor
                .chain()
                .focus()
                .deleteRange({
                  from: $from.pos - slashMatch[0].length,
                  to: $from.pos,
                })
                .run();
            }
            setSlashState(null);
          }}
          onDismiss={() => setSlashState(null)}
        />
      )}
    </div>
  );
}
