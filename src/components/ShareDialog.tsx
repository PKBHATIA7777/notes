'use client';

// ============================================================
// src/components/ShareDialog.tsx
// Owner-only Share & Unshare dialog with confirmation prompts
// and client-side QR code.
// ============================================================

import { useState } from 'react';
import { X, Copy, Check, Link2Off, Share2 } from 'lucide-react';
import QrCodeBox from './QrCodeBox';
import { apiShareNote, apiUnshareNote } from '@/lib/api-client';

interface Props {
  noteId: string;
  ownerKey?: string | null;
  isShared: boolean;
  cachedShareToken?: string;
  onShared: (shareToken: string) => void;
  onUnshared: () => void;
  onClose: () => void;
}

export default function ShareDialog({
  noteId,
  ownerKey,
  isShared,
  cachedShareToken,
  onShared,
  onUnshared,
  onClose,
}: Props) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [confirmingUnshare, setConfirmingUnshare] = useState(false);

  const shareUrl =
    cachedShareToken && typeof window !== 'undefined'
      ? `${window.location.origin}/s/${cachedShareToken}`
      : '';

  const handleConfirmShare = async () => {
    setBusy(true);
    setError(null);
    const res = await apiShareNote({ id: noteId, ownerKey });
    setBusy(false);

    if (res.error || !res.data) {
      setError('Could not share note. Please try again.');
      return;
    }
    onShared(res.data.shareToken);
  };

  const handleConfirmUnshare = async () => {
    setBusy(true);
    setError(null);
    const res = await apiUnshareNote({ id: noteId, ownerKey });
    setBusy(false);

    if (res.error) {
      setError('Could not unshare note. Please try again.');
      return;
    }
    setConfirmingUnshare(false);
    onUnshared();
  };

  const handleCopy = async () => {
    if (!shareUrl) return;
    await navigator.clipboard.writeText(shareUrl);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-md rounded-xl border border-gray-200 bg-white p-5 shadow-2xl dark:border-gray-700 dark:bg-gray-900">
        <div className="mb-4 flex items-center justify-between">
          <h2 className="flex items-center gap-2 text-base font-semibold text-gray-900 dark:text-gray-100">
            <Share2 size={18} />
            Share note
          </h2>
          <button
            onClick={onClose}
            className="rounded p-1 text-gray-400 hover:bg-gray-100 hover:text-gray-700 dark:hover:bg-gray-800 dark:hover:text-gray-200"
          >
            <X size={18} />
          </button>
        </div>

        {error && (
          <p className="mb-3 rounded-lg bg-red-50 px-3 py-2 text-xs text-red-700 dark:bg-red-950 dark:text-red-300">
            {error}
          </p>
        )}

        {/* Not shared yet: confirmation prompt per Plan Step 3 */}
        {!isShared && (
          <div className="space-y-4">
            <p className="text-sm text-gray-600 dark:text-gray-300">
              Are you sure you want to share this note? Anyone with the link will be able to view
              and edit it.
            </p>
            <div className="flex justify-end gap-2">
              <button
                onClick={onClose}
                className="rounded-lg border border-gray-200 px-3 py-1.5 text-sm text-gray-700 hover:bg-gray-50 dark:border-gray-700 dark:text-gray-300 dark:hover:bg-gray-800"
              >
                Cancel
              </button>
              <button
                onClick={handleConfirmShare}
                disabled={busy}
                className="rounded-lg bg-blue-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50"
              >
                {busy ? 'Sharing…' : 'Share note'}
              </button>
            </div>
          </div>
        )}

        {/* Currently shared */}
        {isShared && !confirmingUnshare && (
          <div className="space-y-4">
            {shareUrl ? (
              <>
                <p className="text-xs text-gray-500 dark:text-gray-400">
                  Anyone with this link can view and edit this note.
                </p>

                <div className="flex items-center gap-2">
                  <input
                    readOnly
                    value={shareUrl}
                    onClick={(e) => (e.target as HTMLInputElement).select()}
                    className="min-w-0 flex-1 rounded-lg border border-gray-200 bg-gray-50 px-2.5 py-1.5 font-mono text-xs text-gray-800 dark:border-gray-700 dark:bg-gray-800 dark:text-gray-100"
                  />
                  <button
                    onClick={handleCopy}
                    className="flex shrink-0 items-center gap-1 rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-700"
                  >
                    {copied ? <Check size={14} /> : <Copy size={14} />}
                    {copied ? 'Copied' : 'Copy'}
                  </button>
                </div>

                <div className="flex justify-center py-2">
                  <QrCodeBox value={shareUrl} />
                </div>
              </>
            ) : (
              <p className="rounded-lg bg-amber-50 p-3 text-xs text-amber-800 dark:bg-amber-950/50 dark:text-amber-200">
                This note was shared before encrypted link backup was enabled, so the original link
                cannot be displayed on this device. Unshare below and share again to create a link
                you can view from any device that owns this note.
              </p>
            )}

            <div className="flex items-center justify-between border-t border-gray-200 pt-3 dark:border-gray-800">
              <button
                onClick={() => setConfirmingUnshare(true)}
                className="flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium text-red-600 hover:bg-red-50 dark:text-red-400 dark:hover:bg-red-950/40"
              >
                <Link2Off size={14} />
                Unshare
              </button>
              <button
                onClick={onClose}
                className="rounded-lg border border-gray-200 px-3 py-1.5 text-xs text-gray-700 hover:bg-gray-50 dark:border-gray-700 dark:text-gray-300 dark:hover:bg-gray-800"
              >
                Done
              </button>
            </div>
          </div>
        )}

        {/* Unshare confirmation */}
        {isShared && confirmingUnshare && (
          <div className="space-y-4">
            <p className="text-sm text-gray-700 dark:text-gray-200">
              Stop sharing this note? The existing share link will permanently stop working, and
              sharing again later will create a new link.
            </p>
            <div className="flex justify-end gap-2">
              <button
                onClick={() => setConfirmingUnshare(false)}
                className="rounded-lg border border-gray-200 px-3 py-1.5 text-sm text-gray-700 hover:bg-gray-50 dark:border-gray-700 dark:text-gray-300 dark:hover:bg-gray-800"
              >
                Keep shared
              </button>
              <button
                onClick={handleConfirmUnshare}
                disabled={busy}
                className="rounded-lg bg-red-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-red-700 disabled:opacity-50"
              >
                {busy ? 'Unsharing…' : 'Confirm unshare'}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
