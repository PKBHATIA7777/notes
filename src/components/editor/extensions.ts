'use client';

// ============================================================
// src/components/editor/extensions.ts
// Centralised Tiptap extension list used by the editor.
// Using Tiptap 3.35.1 (installed). Key Tiptap-3 changes noted:
//   - StarterKit option key renamed: history → undoRedo
//   - Table uses named export { Table }
//   - collaboration-cursor not yet released for Tiptap 3; added in Step 4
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
import { createLowlight } from 'lowlight';

// Import common languages for syntax highlighting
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

export function buildExtensions() {
  return [
    StarterKit.configure({
      // Replace codeBlock with the lowlight-enhanced version
      codeBlock: false,
      // Tiptap 3: history is now called undoRedo
      undoRedo: {},
      // Heading H1–H3
      heading: { levels: [1, 2, 3] },
    }),
    Underline,
    Link.configure({
      openOnClick: false,
      HTMLAttributes: {
        // Security: Plan §3.5 — always open links safely
        rel: 'noopener noreferrer',
        target: '_blank',
      },
      // Block javascript: and data: URLs
      validate: (href: string) =>
        /^https?:\/\//.test(href) || href.startsWith('/') || href.startsWith('#'),
    }),
    Highlight.configure({ multicolor: false }),
    TaskList,
    TaskItem.configure({ nested: true }),
    Table.configure({ resizable: true }),
    TableRow,
    TableCell,
    TableHeader,
    CodeBlockLowlight.configure({ lowlight }),
    Placeholder.configure({
      placeholder: 'Start writing… (use / for commands)',
    }),
    CharacterCount.configure({ limit: LIMITS.MAX_NOTE_BYTES }),
  ];
}
