'use client';

// ============================================================
// src/components/TransferDialog.tsx
// "Open on another device" (owner transfer).
// Generates /o#<ownerKey> — the URL fragment (#) is NEVER sent
// by browsers to servers. Separate from Share.
// ============================================================

import { useState } from 'react';
import { X, Copy, Check, Smartphone } from 'lucide-react';
import QrCodeBox from './QrCodeBox';

interface Props {
  ownerKey: string;
  onClose: () => void;
}

export default function TransferDialog({ ownerKey, onClose }: Props) {
  const [copied, setCopied] = useState(false);

  const transferUrl =
    typeof window !== 'undefined' ? `${window.location.origin}/o#${ownerKey}` : '';

  const handleCopy = async () => {
    if (!transferUrl) return;
    await navigator.clipboard.writeText(transferUrl);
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
        <div className="mb-3 flex items-center justify-between">
          <h2 className="flex items-center gap-2 text-base font-semibold text-gray-900 dark:text-gray-100">
            <Smartphone size={18} />
            Open on another device
          </h2>
          <button
            onClick={onClose}
            className="rounded p-1 text-gray-400 hover:bg-gray-100 hover:text-gray-700 dark:hover:bg-gray-800 dark:hover:text-gray-200"
          >
            <X size={18} />
          </button>
        </div>

        <p className="mb-3 text-xs text-gray-600 dark:text-gray-300">
          Scan this QR code or open the link on your phone or laptop to get full owner access
          without making this note public.
        </p>

        <div className="mb-3 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:bg-amber-950/50 dark:text-amber-200">
          Keep this private — anyone with this link gets owner permissions (including delete and
          unshare).
        </div>

        {transferUrl && (
          <>
            <div className="mb-3 flex justify-center py-2">
              <QrCodeBox value={transferUrl} />
            </div>

            <div className="flex items-center gap-2">
              <input
                readOnly
                value={transferUrl}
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
          </>
        )}
      </div>
    </div>
  );
}
