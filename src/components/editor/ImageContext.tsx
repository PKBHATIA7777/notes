'use client';

// ============================================================
// src/components/editor/ImageContext.tsx
// Shares auth credentials, upload progress placeholders, and
// short-lived signed URL cache with NoteImageView NodeViews.
// ============================================================

import { createContext, useContext } from 'react';

export interface UploadProgressState {
  previewUrl: string;
  progress: number;
  stage: 'compressing' | 'uploading';
}

export interface SignedUrlCacheEntry {
  url: string;
  expiresAtMs: number;
}

export interface ImageContextValue {
  getCredentials: () => { ownerKey?: string | null; shareToken?: string | null };
  getUploadState: (uploadId: string) => UploadProgressState | undefined;
  subscribeUpload: (cb: () => void) => () => void;
  getCachedSignedUrl: (imageId: string) => SignedUrlCacheEntry | undefined;
  setCachedSignedUrl: (imageId: string, url: string, expiresInSecs: number) => void;
  deleteImageRemote: (imageId: string) => Promise<void>;
}

export const ImageContext = createContext<ImageContextValue | null>(null);

export function useImageContext(): ImageContextValue | null {
  return useContext(ImageContext);
}
