// ============================================================
// src/lib/api-client.ts
// Browser-side HTTP client for the note API.
// Sends owner keys and share tokens in headers — NEVER in URLs.
// Uses browser-safe base64 helpers (no Node Buffer).
// ============================================================

import { uint8ToBase64 } from './b64';
import { getBrowserSupabase } from './supabase-browser';
import { getInvisibleTurnstileToken } from './turnstile-client';

const PREFIX = process.env.NEXT_PUBLIC_API_PREFIX ?? 'xn7q';
const NOTES_BASE = `/api/${PREFIX}/notes`;
const SHARED_BASE = `/api/${PREFIX}/shared`;
const REALTIME_BASE = `/api/${PREFIX}/realtime`;
const IMAGES_BASE = `/api/${PREFIX}/images`;
const ACCOUNT_BASE = `/api/${PREFIX}/account`;

const OWNER_KEY_HEADER = 'x-owner-key';
const SHARE_TOKEN_HEADER = 'x-share-token';
const TURNSTILE_HEADER = 'x-turnstile-token';

let _cachedAccessToken: string | null = null;

export function setSessionAccessToken(token: string | null): void {
  _cachedAccessToken = token;
}

async function resolveAccessToken(): Promise<string | null> {
  if (_cachedAccessToken) return _cachedAccessToken;
  if (typeof window === 'undefined') return null;
  try {
    const { data } = await getBrowserSupabase().auth.getSession();
    _cachedAccessToken = data.session?.access_token ?? null;
    return _cachedAccessToken;
  } catch {
    return null;
  }
}

export interface ApiResult<T> {
  data?: T;
  error?: string;
  status: number;
}

async function req<T>(
  path: string,
  opts: RequestInit & {
    ownerKey?: string | null;
    shareToken?: string | null;
    turnstileToken?: string | null;
  },
): Promise<ApiResult<T>> {
  const accessToken = await resolveAccessToken();
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(opts.ownerKey ? { [OWNER_KEY_HEADER]: opts.ownerKey } : {}),
    ...(opts.shareToken ? { [SHARE_TOKEN_HEADER]: opts.shareToken } : {}),
    ...(opts.turnstileToken ? { [TURNSTILE_HEADER]: opts.turnstileToken } : {}),
    ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
  };

  try {
    const res = await fetch(path, { ...opts, headers });
    const body = res.headers.get('content-type')?.includes('json')
      ? await res.json()
      : await res.text();

    // If the server flagged burst automation and requested invisible Turnstile,
    // obtain a token lazily and retry once without troubling normal users.
    if (
      res.status === 403 &&
      !opts.turnstileToken &&
      typeof body === 'object' &&
      body !== null &&
      (body as { requireTurnstile?: boolean }).requireTurnstile
    ) {
      const tsToken = await getInvisibleTurnstileToken();
      if (tsToken) {
        return req<T>(path, { ...opts, turnstileToken: tsToken });
      }
    }

    if (!res.ok) {
      return { status: res.status, error: (body as { error?: string })?.error ?? 'Error' };
    }
    return { status: res.status, data: body as T };
  } catch (e) {
    return { status: 0, error: (e as Error).message };
  }
}

// ---- Owner note API ----------------------------------------

export async function apiCreateNote(params: {
  ownerKey: string;
  yjsState: Uint8Array;
}): Promise<ApiResult<{ id: string }>> {
  return req(NOTES_BASE, {
    method: 'POST',
    ownerKey: params.ownerKey,
    body: JSON.stringify({
      ownerKey: params.ownerKey,
      yjsState: uint8ToBase64(params.yjsState),
    }),
  });
}

export async function apiLoadNote(params: {
  id: string;
  ownerKey?: string | null;
}): Promise<ApiResult<{
  id: string;
  title: string;
  yjsState: string;
  isShared: boolean;
  role?: 'owner' | 'shared';
  shareToken?: string;
  updatedAt: string;
}>> {
  return req(`${NOTES_BASE}/${params.id}`, {
    method: 'GET',
    ownerKey: params.ownerKey,
  });
}

export async function apiSaveNote(params: {
  id: string;
  ownerKey?: string | null;
  yjsState: Uint8Array;
  title?: string;
}): Promise<ApiResult<{ ok: boolean; yjsState?: string; title?: string }>> {
  return req(`${NOTES_BASE}/${params.id}`, {
    method: 'PATCH',
    ownerKey: params.ownerKey,
    body: JSON.stringify({
      yjsState: uint8ToBase64(params.yjsState),
      ...(params.title !== undefined ? { title: params.title } : {}),
    }),
  });
}

export async function apiDeleteNote(params: {
  id: string;
  ownerKey?: string | null;
}): Promise<ApiResult<{ ok: boolean }>> {
  return req(`${NOTES_BASE}/${params.id}`, {
    method: 'DELETE',
    ownerKey: params.ownerKey,
  });
}

export async function apiListNotes(
  items: Array<{ id: string; ownerKey: string }>,
  sharedItems: Array<{ id: string; shareToken: string }> = [],
): Promise<ApiResult<{
  notes: Array<{ id: string; title: string; updatedAt: string; isShared: boolean }>;
  sharedNotes: Array<{ id: string; title: string; updatedAt: string }>;
}>> {
  return req(`${NOTES_BASE}?action=list`, {
    method: 'POST',
    body: JSON.stringify({ items, sharedItems }),
  });
}

/** Verify an owner key (from /o#<ownerKey>) and get note metadata. */
export async function apiVerifyOwnerKey(ownerKey: string): Promise<ApiResult<{
  id: string;
  title: string;
  yjsState: string;
  isShared: boolean;
  shareToken?: string;
  updatedAt: string;
}>> {
  return req(`${NOTES_BASE}/owner`, {
    method: 'POST',
    ownerKey,
  });
}

// ---- Sharing API (owner-only) ------------------------------

export async function apiShareNote(params: {
  id: string;
  ownerKey?: string | null;
}): Promise<ApiResult<{ shareToken: string; isShared: boolean }>> {
  return req(`${NOTES_BASE}/${params.id}/share`, {
    method: 'POST',
    ownerKey: params.ownerKey,
  });
}

export async function apiUnshareNote(params: {
  id: string;
  ownerKey?: string | null;
}): Promise<ApiResult<{ isShared: boolean }>> {
  return req(`${NOTES_BASE}/${params.id}/share`, {
    method: 'DELETE',
    ownerKey: params.ownerKey,
  });
}

// ---- Shared visitor API (token in header) ------------------

export async function apiLoadSharedNote(shareToken: string): Promise<ApiResult<{
  id: string;
  title: string;
  yjsState: string;
  updatedAt: string;
}>> {
  return req(SHARED_BASE, {
    method: 'GET',
    shareToken,
  });
}

export async function apiSaveSharedNote(params: {
  shareToken: string;
  yjsState: Uint8Array;
  title?: string;
}): Promise<ApiResult<{ ok: boolean; yjsState?: string; title?: string }>> {
  return req(SHARED_BASE, {
    method: 'PATCH',
    shareToken: params.shareToken,
    body: JSON.stringify({
      yjsState: uint8ToBase64(params.yjsState),
      ...(params.title !== undefined ? { title: params.title } : {}),
    }),
  });
}

export async function apiReportAbuse(params: {
  shareToken: string;
  reason: string;
}): Promise<ApiResult<{ ok: boolean }>> {
  return req(`${SHARED_BASE}/report`, {
    method: 'POST',
    shareToken: params.shareToken,
    body: JSON.stringify({ reason: params.reason }),
  });
}

// ---- Realtime tickets (Step 4) -----------------------------

export interface RealtimeTicketResponse {
  ticket: string;
  channelName: string;
  noteId: string;
  role: 'owner' | 'shared';
  epoch: number;
  expiresAt: string;
}

export async function apiGetRealtimeTicket(params: {
  noteId?: string;
  ownerKey?: string;
  shareToken?: string;
}): Promise<ApiResult<RealtimeTicketResponse>> {
  return req(`${REALTIME_BASE}/ticket`, {
    method: 'POST',
    ownerKey: params.ownerKey,
    shareToken: params.shareToken,
    body: JSON.stringify(params.noteId ? { noteId: params.noteId } : {}),
  });
}

// ---- Version history (owner-only, Step 4) ------------------

export interface NoteVersionEntry {
  id: number;
  createdAt: string;
  previewText: string;
  yjsState: string;
}

export async function apiListVersions(params: {
  id: string;
  ownerKey?: string | null;
}): Promise<ApiResult<{ versions: NoteVersionEntry[] }>> {
  return req(`${NOTES_BASE}/${params.id}/versions`, {
    method: 'GET',
    ownerKey: params.ownerKey,
  });
}

export async function apiRestoreVersion(params: {
  id: string;
  ownerKey?: string | null;
  versionId: number;
}): Promise<ApiResult<{ ok: boolean; title: string; yjsState: string }>> {
  return req(`${NOTES_BASE}/${params.id}/versions`, {
    method: 'POST',
    ownerKey: params.ownerKey,
    body: JSON.stringify({ versionId: params.versionId }),
  });
}

// ---- Images (Step 5) ---------------------------------------

export interface UploadedImageResponse {
  id: string;
  mime: string;
  sizeBytes: number;
  signedUrl: string;
  expiresIn: number;
}

/**
 * Upload an image using XMLHttpRequest so the UI can show real upload progress.
 * Automatically solves an invisible Turnstile challenge and retries once if required.
 */
function uploadImageOnce(
  params: {
    file: File;
    noteId: string;
    ownerKey?: string | null;
    shareToken?: string | null;
    onProgress?: (percent: number) => void;
  },
  turnstileToken?: string | null,
): Promise<ApiResult<UploadedImageResponse>> {
  return new Promise((resolve) => {
    const form = new FormData();
    form.append('file', params.file);
    form.append('noteId', params.noteId);

    const xhr = new XMLHttpRequest();
    xhr.open('POST', IMAGES_BASE, true);

    if (params.ownerKey) xhr.setRequestHeader(OWNER_KEY_HEADER, params.ownerKey);
    if (params.shareToken) xhr.setRequestHeader(SHARE_TOKEN_HEADER, params.shareToken);
    if (turnstileToken) xhr.setRequestHeader(TURNSTILE_HEADER, turnstileToken);
    if (_cachedAccessToken) xhr.setRequestHeader('Authorization', `Bearer ${_cachedAccessToken}`);

    xhr.upload.onprogress = (ev) => {
      if (ev.lengthComputable && params.onProgress) {
        params.onProgress(Math.round((ev.loaded / ev.total) * 100));
      }
    };

    xhr.onload = async () => {
      let body: unknown = null;
      try {
        body = JSON.parse(xhr.responseText);
      } catch {
        body = null;
      }
      if (
        xhr.status === 403 &&
        !turnstileToken &&
        typeof body === 'object' &&
        body !== null &&
        (body as { requireTurnstile?: boolean }).requireTurnstile
      ) {
        const tsToken = await getInvisibleTurnstileToken();
        if (tsToken) {
          resolve(await uploadImageOnce(params, tsToken));
          return;
        }
      }
      if (xhr.status >= 200 && xhr.status < 300) {
        resolve({ status: xhr.status, data: body as UploadedImageResponse });
      } else {
        resolve({
          status: xhr.status,
          error: (body as { error?: string })?.error ?? 'Upload failed.',
        });
      }
    };

    xhr.onerror = () => {
      resolve({ status: 0, error: 'Network error during upload.' });
    };

    xhr.send(form);
  });
}

export function apiUploadImage(params: {
  file: File;
  noteId: string;
  ownerKey?: string | null;
  shareToken?: string | null;
  onProgress?: (percent: number) => void;
}): Promise<ApiResult<UploadedImageResponse>> {
  return uploadImageOnce(params);
}

export async function apiGetImageSignedUrl(params: {
  imageId: string;
  ownerKey?: string | null;
  shareToken?: string | null;
}): Promise<ApiResult<{ signedUrl: string; expiresIn: number; mime: string }>> {
  return req(`${IMAGES_BASE}/${params.imageId}`, {
    method: 'GET',
    ownerKey: params.ownerKey ?? undefined,
    shareToken: params.shareToken ?? undefined,
  });
}

export async function apiDeleteImage(params: {
  imageId: string;
  ownerKey?: string | null;
  shareToken?: string | null;
}): Promise<ApiResult<{ ok: boolean }>> {
  return req(`${IMAGES_BASE}/${params.imageId}`, {
    method: 'DELETE',
    ownerKey: params.ownerKey ?? undefined,
    shareToken: params.shareToken ?? undefined,
  });
}

/** Keepalive save helper for beforeunload */
export function buildKeepaliveSaveRequest(params: {
  mode: 'owner' | 'shared';
  id?: string;
  ownerKey?: string | null;
  shareToken?: string | null;
  yjsState: Uint8Array;
}) {
  const body = JSON.stringify({ yjsState: uint8ToBase64(params.yjsState) });
  if (params.mode === 'owner' && params.id && (params.ownerKey || _cachedAccessToken)) {
    return fetch(`${NOTES_BASE}/${params.id}`, {
      method: 'PATCH',
      keepalive: true,
      headers: {
        'Content-Type': 'application/json',
        ...(params.ownerKey ? { [OWNER_KEY_HEADER]: params.ownerKey } : {}),
        ...(_cachedAccessToken ? { Authorization: `Bearer ${_cachedAccessToken}` } : {}),
      },
      body,
    });
  }
  if (params.mode === 'shared' && params.shareToken) {
    return fetch(SHARED_BASE, {
      method: 'PATCH',
      keepalive: true,
      headers: {
        'Content-Type': 'application/json',
        [SHARE_TOKEN_HEADER]: params.shareToken,
      },
      body,
    });
  }
  return null;
}

// ---- Account & sync (Step 6) -------------------------------

export async function apiClaimNotes(
  items: Array<{ id: string; ownerKey: string }>,
): Promise<ApiResult<{ claimedIds: string[] }>> {
  return req(`${ACCOUNT_BASE}/claim`, {
    method: 'POST',
    body: JSON.stringify({ items }),
  });
}

export async function apiGetAccountNotes(): Promise<ApiResult<{
  notes: Array<{ id: string; title: string; updatedAt: string; isShared: boolean }>;
  savedSharedNotes: Array<{ id: string; title: string; updatedAt: string }>;
}>> {
  return req(`${ACCOUNT_BASE}/notes`, {
    method: 'GET',
  });
}

export async function apiSaveSharedToAccount(params: {
  noteId: string;
  shareToken: string;
}): Promise<ApiResult<{ ok: boolean }>> {
  return req(`${ACCOUNT_BASE}/saved-shared`, {
    method: 'POST',
    shareToken: params.shareToken,
    body: JSON.stringify({ noteId: params.noteId }),
  });
}

export async function apiRemoveSavedSharedFromAccount(
  noteId: string,
): Promise<ApiResult<{ ok: boolean }>> {
  return req(`${ACCOUNT_BASE}/saved-shared`, {
    method: 'DELETE',
    body: JSON.stringify({ noteId }),
  });
}

export async function apiDeleteAccount(): Promise<ApiResult<{ ok: boolean }>> {
  return req(ACCOUNT_BASE, {
    method: 'DELETE',
  });
}
