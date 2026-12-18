'use client';

// ============================================================
// src/components/QrCodeBox.tsx
// Generates a QR code client-side using `qrcode`.
// Never sends the URL/secret to any external QR service.
// ============================================================

import { useEffect, useState } from 'react';
import QRCode from 'qrcode';

interface Props {
  value: string;
  size?: number;
}

export default function QrCodeBox({ value, size = 192 }: Props) {
  const [dataUrl, setDataUrl] = useState<string>('');

  useEffect(() => {
    let cancelled = false;
    QRCode.toDataURL(value, {
      width: size,
      margin: 2,
      color: { dark: '#111827', light: '#ffffff' },
    })
      .then((url) => {
        if (!cancelled) setDataUrl(url);
      })
      .catch(() => {
        if (!cancelled) setDataUrl('');
      });
    return () => {
      cancelled = true;
    };
  }, [value, size]);

  if (!dataUrl) {
    return (
      <div
        style={{ width: size, height: size }}
        className="flex items-center justify-center rounded-lg border border-gray-200 bg-white text-xs text-gray-400"
      >
        Generating QR…
      </div>
    );
  }

  return (
    <div className="inline-block rounded-lg border border-gray-200 bg-white p-2 dark:border-gray-700">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={dataUrl} alt="QR code" width={size} height={size} className="block" />
    </div>
  );
}
