'use client';

// ============================================================
// src/components/editor/NoteImageExtension.ts
// Custom Tiptap block node for private signed-URL images.
// Stores ONLY `imageId`, `width`, `align`, and `caption` in Yjs
// (never untrusted HTML/data:/javascript: URLs or expiring signed URLs).
// ============================================================

import { Node, mergeAttributes } from '@tiptap/core';
import { ReactNodeViewRenderer } from '@tiptap/react';
import NoteImageView from './NoteImageView';

export const NoteImage = Node.create({
  name: 'noteImage',
  group: 'block',
  atom: true,
  draggable: true,

  addAttributes() {
    return {
      imageId: {
        default: null,
        parseHTML: (el) => el.getAttribute('data-image-id'),
        renderHTML: (attrs) => (attrs.imageId ? { 'data-image-id': attrs.imageId } : {}),
      },
      uploadId: {
        default: null,
      },
      width: {
        default: null,
        parseHTML: (el) => {
          const v = el.getAttribute('data-width');
          return v ? Number(v) : null;
        },
        renderHTML: (attrs) => (attrs.width ? { 'data-width': String(attrs.width) } : {}),
      },
      align: {
        default: 'center',
        parseHTML: (el) => el.getAttribute('data-align') || 'center',
        renderHTML: (attrs) => ({ 'data-align': attrs.align || 'center' }),
      },
      caption: {
        default: '',
        parseHTML: (el) => el.getAttribute('data-caption') || '',
        renderHTML: (attrs) => (attrs.caption ? { 'data-caption': attrs.caption } : {}),
      },
    };
  },

  parseHTML() {
    return [{ tag: 'div[data-note-image]' }];
  },

  renderHTML({ HTMLAttributes }) {
    return ['div', mergeAttributes({ 'data-note-image': '' }, HTMLAttributes)];
  },

  addNodeView() {
    return ReactNodeViewRenderer(NoteImageView);
  },
});
