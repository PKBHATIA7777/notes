'use client';

// ============================================================
// src/components/editor/NoteImageView.tsx
// React NodeView for <noteImage>:
//   - Upload placeholder with live progress bar
//   - Short-lived signed URL fetching + transparent refresh
//   - Lazy loading (<img loading="lazy">)
//   - Resize (drag handle + mobile-friendly S/M/L presets)
//   - Alignment (left / center / right)
//   - Optional inline caption
//   - Delete button (removes Storage file + DB row + node)
// ============================================================

import { NodeViewWrapper, type NodeViewProps } from '@tiptap/react';
import { useEffect, useRef, useState, useCallback, useSyncExternalStore } from 'react';
import { AlignLeft, AlignCenter, AlignRight, Trash2, ImageOff } from 'lucide-react';
import { useImageContext } from './ImageContext';
import { apiGetImageSignedUrl } from '@/lib/api-client';

type Align = 'left' | 'center' | 'right';

export default function NoteImageView({ node, updateAttributes, deleteNode, selected }: NodeViewProps) {
  const ctx = useImageContext();

  const imageId = (node.attrs.imageId as string | null) ?? null;
  const uploadId = (node.attrs.uploadId as string | null) ?? null;
  const width = (node.attrs.width as number | null) ?? null;
  const align = ((node.attrs.align as Align | undefined) ?? 'center');
  const caption = (node.attrs.caption as string | undefined) ?? '';

  const [signedUrl, setSignedUrl] = useState<string | null>(() => {
    if (!imageId || !ctx) return null;
    const cached = ctx.getCachedSignedUrl(imageId);
    if (cached && cached.expiresAtMs > Date.now() + 15_000) {
      return cached.url;
    }
    return null;
  });
  const [failed, setFailed] = useState(false);
  const [editingCaption, setEditingCaption] = useState(false);
  const refreshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const retriedOnErrorRef = useRef(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const fetchSignedUrlRef = useRef<() => Promise<void>>(async () => {});

  // Subscribe to upload progress updates when in placeholder mode
  const uploadSnapshot = useSyncExternalStore(
    (cb) => (ctx ? ctx.subscribeUpload(cb) : () => {}),
    () => (uploadId && ctx ? ctx.getUploadState(uploadId) : undefined),
    () => undefined,
  );

  const fetchSignedUrl = useCallback(async () => {
    if (!imageId || !ctx) return;
    const creds = ctx.getCredentials();
    const res = await apiGetImageSignedUrl({
      imageId,
      ownerKey: creds.ownerKey,
      shareToken: creds.shareToken,
    });

    if (res.data?.signedUrl) {
      ctx.setCachedSignedUrl(imageId, res.data.signedUrl, res.data.expiresIn);
      setSignedUrl(res.data.signedUrl);
      setFailed(false);
      retriedOnErrorRef.current = false;

      if (refreshTimerRef.current) clearTimeout(refreshTimerRef.current);
      // Transparently refresh at 75% of TTL
      const refreshMs = Math.max(30_000, res.data.expiresIn * 750);
      refreshTimerRef.current = setTimeout(() => {
        void fetchSignedUrlRef.current();
      }, refreshMs);
    } else {
      setFailed(true);
    }
  }, [imageId, ctx]);

  useEffect(() => {
    fetchSignedUrlRef.current = fetchSignedUrl;
  }, [fetchSignedUrl]);

  useEffect(() => {
    if (!imageId || !ctx) return;
    let cancelled = false;
    const cached = ctx.getCachedSignedUrl(imageId);
    if (cached && cached.expiresAtMs > Date.now() + 15_000) {
      const remainingMs = Math.max(30_000, (cached.expiresAtMs - Date.now()) * 0.75);
      refreshTimerRef.current = setTimeout(() => {
        if (!cancelled) void fetchSignedUrlRef.current();
      }, remainingMs);
    } else {
      refreshTimerRef.current = setTimeout(() => {
        if (!cancelled) void fetchSignedUrlRef.current();
      }, 0);
    }
    return () => {
      cancelled = true;
      if (refreshTimerRef.current) clearTimeout(refreshTimerRef.current);
    };
  }, [imageId, ctx]);

  // Horizontal drag-resize handler
  const startResize = (e: React.PointerEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const el = containerRef.current;
    const parent = el?.parentElement;
    if (!el || !parent) return;

    const startX = e.clientX;
    const startWidth = el.getBoundingClientRect().width;
    const parentWidth = parent.getBoundingClientRect().width || 1;

    const onMove = (ev: PointerEvent) => {
      const delta = ev.clientX - startX;
      const pct = Math.min(100, Math.max(20, Math.round(((startWidth + delta) / parentWidth) * 100)));
      updateAttributes({ width: pct });
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  const handleDelete = async () => {
    if (imageId && ctx) {
      await ctx.deleteImageRemote(imageId);
    }
    deleteNode();
  };

  const alignClass =
    align === 'left' ? 'mr-auto' : align === 'right' ? 'ml-auto' : 'mx-auto';

  // ---- Upload placeholder mode -----------------------------
  if (!imageId && uploadId) {
    return (
      <NodeViewWrapper className="my-4">
        <div
          className={`relative overflow-hidden rounded-lg border border-gray-200 bg-gray-50 p-3 dark:border-gray-800 dark:bg-gray-900 ${alignClass}`}
          style={{ width: width ? `${width}%` : '75%', maxWidth: '100%' }}
        >
          {uploadSnapshot?.previewUrl && (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={uploadSnapshot.previewUrl}
              alt="Uploading"
              className="max-h-64 w-full rounded object-contain opacity-60"
            />
          )}
          <div className="mt-2 space-y-1">
            <div className="flex justify-between text-xs text-gray-500 dark:text-gray-400">
              <span>
                {uploadSnapshot?.stage === 'compressing'
                  ? 'Compressing image…'
                  : `Uploading… ${uploadSnapshot?.progress ?? 0}%`}
              </span>
            </div>
            <div className="h-1.5 w-full overflow-hidden rounded-full bg-gray-200 dark:bg-gray-800">
              <div
                className="h-full bg-blue-500 transition-all duration-150"
                style={{
                  width: `${uploadSnapshot?.stage === 'compressing' ? 20 : (uploadSnapshot?.progress ?? 10)}%`,
                }}
              />
            </div>
          </div>
        </div>
      </NodeViewWrapper>
    );
  }

  // ---- Rendered image mode ---------------------------------
  return (
    <NodeViewWrapper className="my-4">
      <div
        ref={containerRef}
        className={`group relative flex flex-col ${alignClass}`}
        style={{ width: width ? `${width}%` : '100%', maxWidth: '100%' }}
      >
        {/* Floating controls toolbar (hover or selected) */}
        <div
          contentEditable={false}
          className={[
            'absolute right-2 top-2 z-10 flex items-center gap-0.5 rounded-lg border border-gray-200 bg-white/95 p-1 shadow-md backdrop-blur-sm transition-opacity dark:border-gray-700 dark:bg-gray-900/95',
            selected ? 'opacity-100' : 'opacity-0 group-hover:opacity-100',
          ].join(' ')}
        >
          <button
            type="button"
            title="Align left"
            onClick={() => updateAttributes({ align: 'left' })}
            className={`rounded p-1 ${align === 'left' ? 'bg-blue-100 text-blue-700 dark:bg-blue-900/50 dark:text-blue-300' : 'text-gray-600 hover:bg-gray-100 dark:text-gray-300 dark:hover:bg-gray-800'}`}
          >
            <AlignLeft size={13} />
          </button>
          <button
            type="button"
            title="Align center"
            onClick={() => updateAttributes({ align: 'center' })}
            className={`rounded p-1 ${align === 'center' ? 'bg-blue-100 text-blue-700 dark:bg-blue-900/50 dark:text-blue-300' : 'text-gray-600 hover:bg-gray-100 dark:text-gray-300 dark:hover:bg-gray-800'}`}
          >
            <AlignCenter size={13} />
          </button>
          <button
            type="button"
            title="Align right"
            onClick={() => updateAttributes({ align: 'right' })}
            className={`rounded p-1 ${align === 'right' ? 'bg-blue-100 text-blue-700 dark:bg-blue-900/50 dark:text-blue-300' : 'text-gray-600 hover:bg-gray-100 dark:text-gray-300 dark:hover:bg-gray-800'}`}
          >
            <AlignRight size={13} />
          </button>

          <span className="mx-0.5 h-4 w-px bg-gray-200 dark:bg-gray-700" />

          {[35, 65, 100].map((pct) => (
            <button
              key={pct}
              type="button"
              title={`Width ${pct}%`}
              onClick={() => updateAttributes({ width: pct })}
              className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${width === pct || (pct === 100 && width === null) ? 'bg-blue-100 text-blue-700 dark:bg-blue-900/50 dark:text-blue-300' : 'text-gray-600 hover:bg-gray-100 dark:text-gray-300 dark:hover:bg-gray-800'}`}
            >
              {pct === 35 ? 'S' : pct === 65 ? 'M' : 'L'}
            </button>
          ))}

          <span className="mx-0.5 h-4 w-px bg-gray-200 dark:bg-gray-700" />

          <button
            type="button"
            title="Delete image"
            onClick={() => void handleDelete()}
            className="rounded p-1 text-red-500 hover:bg-red-50 dark:hover:bg-red-950/50"
          >
            <Trash2 size={13} />
          </button>
        </div>

        {/* Image frame */}
        <div
          className={[
            'relative overflow-hidden rounded-lg border transition-shadow',
            selected
              ? 'border-blue-500 ring-2 ring-blue-500/20'
              : 'border-gray-200 dark:border-gray-800',
          ].join(' ')}
        >
          {failed ? (
            <div className="flex flex-col items-center justify-center gap-2 bg-gray-50 py-10 text-xs text-gray-500 dark:bg-gray-900 dark:text-gray-400">
              <ImageOff size={20} />
              <span>Image unavailable</span>
              <button
                type="button"
                onClick={() => void fetchSignedUrl()}
                className="rounded bg-gray-200 px-2 py-1 text-xs hover:bg-gray-300 dark:bg-gray-800 dark:hover:bg-gray-700"
              >
                Retry
              </button>
            </div>
          ) : !signedUrl ? (
            <div className="flex h-40 w-full items-center justify-center bg-gray-100 dark:bg-gray-900">
              <div className="h-5 w-5 animate-spin rounded-full border-2 border-gray-300 border-t-blue-500" />
            </div>
          ) : (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={signedUrl}
              alt={caption || 'Note image'}
              loading="lazy"
              onError={() => {
                // Transparently refresh expired signed URL once
                if (!retriedOnErrorRef.current) {
                  retriedOnErrorRef.current = true;
                  void fetchSignedUrl();
                } else {
                  setFailed(true);
                }
              }}
              className="block h-auto w-full select-none object-contain"
            />
          )}

          {/* Right-edge drag resize handle */}
          <div
            contentEditable={false}
            onPointerDown={startResize}
            title="Drag to resize"
            className="absolute bottom-2 right-1 top-2 w-2 cursor-ew-resize rounded-full bg-black/20 opacity-0 transition-opacity hover:bg-blue-500 group-hover:opacity-100 dark:bg-white/20"
          />
        </div>

        {/* Optional caption */}
        {caption || selected || editingCaption ? (
          <input
            type="text"
            value={caption}
            maxLength={200}
            onFocus={() => setEditingCaption(true)}
            onBlur={() => setEditingCaption(false)}
            onChange={(e) => updateAttributes({ caption: e.target.value })}
            placeholder="Write a caption… (optional)"
            className="mt-1.5 w-full bg-transparent text-center text-xs text-gray-500 outline-none placeholder:text-gray-400 focus:text-gray-800 dark:text-gray-400 dark:placeholder:text-gray-600 dark:focus:text-gray-200"
          />
        ) : (
          <button
            type="button"
            onClick={() => setEditingCaption(true)}
            className="mt-1 text-center text-[11px] text-gray-400 opacity-0 transition-opacity hover:text-gray-600 group-hover:opacity-100 dark:text-gray-600 dark:hover:text-gray-400"
          >
            + Add caption
          </button>
        )}
      </div>
    </NodeViewWrapper>
  );
}
