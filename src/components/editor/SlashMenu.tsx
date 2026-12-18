'use client';

// ============================================================
// src/components/editor/SlashMenu.tsx
// Notion-style "/" command menu built with a plain floating div.
// No external library — keeps the bundle small.
// ============================================================

import { Editor } from '@tiptap/react';
import { useEffect, useRef } from 'react';

export interface SlashCommand {
  label: string;
  description: string;
  icon: string;
  action: (editor: Editor) => void;
}

const COMMANDS: SlashCommand[] = [
  {
    label: 'Heading 1',
    description: 'Large section heading',
    icon: 'H1',
    action: (e) => e.chain().focus().toggleHeading({ level: 1 }).run(),
  },
  {
    label: 'Heading 2',
    description: 'Medium section heading',
    icon: 'H2',
    action: (e) => e.chain().focus().toggleHeading({ level: 2 }).run(),
  },
  {
    label: 'Heading 3',
    description: 'Small section heading',
    icon: 'H3',
    action: (e) => e.chain().focus().toggleHeading({ level: 3 }).run(),
  },
  {
    label: 'Bullet list',
    description: 'Simple unordered list',
    icon: '•',
    action: (e) => e.chain().focus().toggleBulletList().run(),
  },
  {
    label: 'Numbered list',
    description: 'Ordered list with numbers',
    icon: '1.',
    action: (e) => e.chain().focus().toggleOrderedList().run(),
  },
  {
    label: 'Task list',
    description: 'Checklist with checkboxes',
    icon: '☑',
    action: (e) => e.chain().focus().toggleTaskList().run(),
  },
  {
    label: 'Code block',
    description: 'Fenced code with syntax highlighting',
    icon: '</>',
    action: (e) => e.chain().focus().toggleCodeBlock().run(),
  },
  {
    label: 'Blockquote',
    description: 'Indented quotation',
    icon: '"',
    action: (e) => e.chain().focus().toggleBlockquote().run(),
  },
  {
    label: 'Table',
    description: '3×3 table',
    icon: '⊞',
    action: (e) =>
      e.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run(),
  },
  {
    label: 'Divider',
    description: 'Horizontal rule',
    icon: '—',
    action: (e) => e.chain().focus().setHorizontalRule().run(),
  },
];

interface Props {
  editor: Editor;
  query: string;
  position: { top: number; left: number };
  onPickImage?: () => void;
  onSelect: () => void;
  onDismiss: () => void;
}

export default function SlashMenu({
  editor,
  query,
  position,
  onPickImage,
  onSelect,
  onDismiss,
}: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const allCommands: SlashCommand[] = onPickImage
    ? [
        ...COMMANDS,
        {
          label: 'Image',
          description: 'Upload JPG, PNG, WebP, or GIF',
          icon: '🖼',
          action: () => onPickImage(),
        },
      ]
    : COMMANDS;

  const filtered = allCommands.filter(
    (c) =>
      c.label.toLowerCase().includes(query.toLowerCase()) ||
      c.description.toLowerCase().includes(query.toLowerCase()),
  );

  // Close on outside click
  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onDismiss();
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, [onDismiss]);

  if (filtered.length === 0) return null;

  return (
    <div
      ref={ref}
      style={{ top: position.top, left: position.left }}
      className="fixed z-50 max-h-72 w-64 overflow-y-auto rounded-xl border border-gray-200 bg-white shadow-xl dark:border-gray-700 dark:bg-gray-900"
    >
      <ul>
        {filtered.map((cmd) => (
          <li key={cmd.label}>
            <button
              className="flex w-full items-center gap-3 px-3 py-2 text-left text-sm transition-colors hover:bg-gray-100 dark:hover:bg-gray-800"
              onMouseDown={(e) => {
                e.preventDefault(); // keep editor focused
                cmd.action(editor);
                onSelect();
              }}
            >
              <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-gray-100 font-mono text-xs font-bold dark:bg-gray-800">
                {cmd.icon}
              </span>
              <span>
                <span className="font-medium text-gray-800 dark:text-gray-100">{cmd.label}</span>
                <span className="block text-xs text-gray-500 dark:text-gray-400">
                  {cmd.description}
                </span>
              </span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
