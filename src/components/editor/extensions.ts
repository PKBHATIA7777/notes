'use client';

// ============================================================
// src/components/editor/extensions.ts
// Centralised Tiptap 3 extension list wired to Yjs Collaboration
// and CollaborationCaret (live collaborator cursors).
// ============================================================

import { StarterKit } from '@tiptap/starter-kit';
import { Underline } from '@tiptap/extension-underline';
import { Link } from '@tiptap/extension-link';
import { Highlight } from '@tiptap/extension-highlight';
import { TaskList } from '@tiptap/extension-task-list';
import { TaskItem } from '@tiptap/extension-task-item';
import { Table } from '@tiptap/extension-table';
import { TableRow } from '@tiptap/extension-table-row';
import { TableCell } from '@tiptap/extension-table-cell';
import { TableHeader } from '@tiptap/extension-table-header';
import { Placeholder } from '@tiptap/extension-placeholder';
import { CharacterCount } from '@tiptap/extension-character-count';
import { CodeBlockLowlight } from '@tiptap/extension-code-block-lowlight';
import { Collaboration } from '@tiptap/extension-collaboration';
import { CollaborationCaret } from '@tiptap/extension-collaboration-caret';
import { NoteImage } from './NoteImageExtension';
import { createLowlight } from 'lowlight';
import type * as Y from 'yjs';
import type { Awareness } from 'y-protocols/awareness';
import { sanitizeSafeUrl } from '@/lib/sanitize';

import javascript from 'highlight.js/lib/languages/javascript';
import typescript from 'highlight.js/lib/languages/typescript';
import python from 'highlight.js/lib/languages/python';
import css from 'highlight.js/lib/languages/css';
import html from 'highlight.js/lib/languages/xml';
import json from 'highlight.js/lib/languages/json';
import bash from 'highlight.js/lib/languages/bash';
import sql from 'highlight.js/lib/languages/sql';
import rust from 'highlight.js/lib/languages/rust';
import go from 'highlight.js/lib/languages/go';
import { LIMITS } from '@/config/limits';

const lowlight = createLowlight();
lowlight.register({ javascript, typescript, python, css, html, json, bash, sql, rust, go });

export function buildExtensions(
  ydoc: Y.Doc,
  awareness: Awareness,
  user: { name: string; color: string },
) {
  return [
    StarterKit.configure({
      codeBlock: false,
      undoRedo: false,
      // Explicitly disabled because Link and Underline are registered below
      // with custom config (sanitizeSafeUrl validation on Link).
      link: false,
      underline: false,
      heading: { levels: [1, 2, 3] },
    }),
    Collaboration.configure({
      document: ydoc,
    }),
    CollaborationCaret.configure({
      provider: { awareness },
      user,
    }),
    Underline,
    Link.configure({
      openOnClick: false,
      HTMLAttributes: {
        rel: 'noopener noreferrer',
        target: '_blank',
      },
      isAllowedUri: (url: string) => sanitizeSafeUrl(url) !== null,
      validate: (href: string) => sanitizeSafeUrl(href) !== null,
    }),
    Highlight.configure({ multicolor: false }),
    TaskList,
    TaskItem.configure({ nested: true }),
    Table.configure({ resizable: true }),
    TableRow,
    TableCell,
    TableHeader,
    NoteImage,
    CodeBlockLowlight.configure({ lowlight }),
    Placeholder.configure({
      placeholder: 'Start writing… (use / for commands)',
    }),
    CharacterCount.configure({ limit: LIMITS.MAX_NOTE_BYTES }),
  ];
}
