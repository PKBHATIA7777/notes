'use client';

// ============================================================
// src/components/editor/NoteEditor.tsx
//
// Supports:
//   - mode="owner" (on /): creates note on first keystroke,
//     saves/loads with ownerKey, supports version restore.
//   - mode="shared" (on /s/<token>): loads/saves via shareToken.
//   - Live Yjs sync + collaborator carets via SupabaseRealtimeProvider.
//   - Offline edits cached locally in IndexedDB and merged cleanly on reconnect.
// ============================================================

import { useEditor, EditorContent } from '@tiptap/react';
import { useEffect, useRef, useState, useCallback, useMemo } from 'react';
import * as Y from 'yjs';
import { Awareness } from 'y-protocols/awareness';
import { buildExtensions } from './extensions';
import Toolbar from './Toolbar';
import SlashMenu from './SlashMenu';
import EditorSkeleton from '@/components/EditorSkeleton';
import {
  ImageContext,
  type UploadProgressState,
  type SignedUrlCacheEntry,
  type ImageContextValue,
} from './ImageContext';
import {
  kvSet, kvGet,
  keySet, keyGet,
  sidebarUpsert, sidebarGet,
  generateOwnerKeyBrowser,
  type SidebarEntry,
} from '@/lib/local-db';
import {
  apiCreateNote,
  apiLoadNote,
  apiSaveNote,
  apiLoadSharedNote,
  apiSaveSharedNote,
  apiUploadImage,
  apiDeleteImage,
  buildKeepaliveSaveRequest,
} from '@/lib/api-client';
import { compressImageForUpload } from '@/lib/image-compress';
import { base64ToUint8 } from '@/lib/b64';
import {
  SupabaseRealtimeProvider,
  getCollaboratorIdentity,
  type ConnectionStatus,
} from '@/lib/realtime-provider';
import { useAuth } from '@/components/AuthContext';

const LOCAL_YJS_KEY = (id: string) => `yjs:${id}`;
const CURRENT_NOTE_KEY = 'current-note-id';
const AUTOSAVE_DEBOUNCE_MS = 1000;
const MIN_CONTENT_TO_CREATE = 2;

type SaveStatus = 'idle' | 'saving' | 'saved' | 'error';
type SlashState = { query: string; position: { top: number; left: number } } | null;

export interface RestoreRequest {
  seq: number;
  yjsState: string;
  title: string;
}

interface Props {
  mode?: 'owner' | 'shared';
  initialNoteId?: string | null;
  initialOwnerKey?: string | null;
  shareToken?: string | null;
  skipRemembered?: boolean;
  restoreRequest?: RestoreRequest | null;
  onNoteCreated?: (entry: SidebarEntry) => void;
  onNoteLoaded?: (entry: SidebarEntry) => void;
  onTitleChange?: (title: string) => void;
  onNotFound?: () => void;
}

export default function NoteEditor({
  mode = 'owner',
  initialNoteId = null,
  initialOwnerKey = null,
  shareToken = null,
  skipRemembered = false,
  restoreRequest = null,
  onNoteCreated,
  onNoteLoaded,
  onTitleChange,
  onNotFound,
}: Props) {
  const [ydoc] = useState(() => new Y.Doc());
  const [awareness] = useState(() => new Awareness(ydoc));
  const [collabUser] = useState(() => getCollaboratorIdentity(mode));
  const { user } = useAuth();
  const isSignedInRef = useRef(Boolean(user));
  useEffect(() => {
    isSignedInRef.current = Boolean(user);
  }, [user]);

  const noteIdRef = useRef<string | null>(initialNoteId);
  const ownerKeyRef = useRef<string | null>(initialOwnerKey);
  const shareTokenRef = useRef<string | null>(shareToken);

  const [realtimeTarget, setRealtimeTarget] = useState<{
    noteId: string;
    ownerKey?: string | null;
    shareToken?: string | null;
  } | null>(
    initialNoteId
      ? { noteId: initialNoteId, ownerKey: initialOwnerKey, shareToken }
      : null,
  );

  const [saveStatus, setSaveStatus] = useState<SaveStatus>('idle');
  const [connStatus, setConnStatus] = useState<ConnectionStatus | null>(null);
  const [slashState, setSlashState] = useState<SlashState>(null);
  const [imageError, setImageError] = useState<string | null>(null);
  const [loading, setLoading] = useState(
    mode === 'shared' ? true : Boolean(initialNoteId) || !skipRemembered,
  );

  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const retryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const retryAttemptRef = useRef(0);
  const pendingSaveRef = useRef(false);
  const isReadyRef = useRef(false);
  const latestTextLenRef = useRef(0);
  const saveToCloudRef = useRef<() => Promise<void>>(async () => {});
  const providerRef = useRef<SupabaseRealtimeProvider | null>(null);

  // Image upload placeholders & signed-URL cache
  const uploadMapRef = useRef(new Map<string, UploadProgressState>());
  const uploadListenersRef = useRef(new Set<() => void>());
  const signedUrlCacheRef = useRef(new Map<string, SignedUrlCacheEntry>());
  const slashFileInputRef = useRef<HTMLInputElement>(null);
  const handleImageFilesRef = useRef<(files: File[]) => void>(() => {});
  const editorRef = useRef<ReturnType<typeof useEditor>>(null);

  // ---- Save to cloud ---------------------------------------

  const saveToCloud = useCallback(async () => {
    const yjsState = Y.encodeStateAsUpdate(ydoc);

    // Cache locally even while offline so edits survive reload
    if (noteIdRef.current) {
      void kvSet(LOCAL_YJS_KEY(noteIdRef.current), Array.from(yjsState));
    }

    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      pendingSaveRef.current = true;
      return;
    }

    setSaveStatus('saving');

    try {
      if (mode === 'shared') {
        const token = shareTokenRef.current;
        if (!token) {
          setSaveStatus('error');
          return;
        }
        const result = await apiSaveSharedNote({ shareToken: token, yjsState });
        if (result.status === 404) {
          providerRef.current?.destroy();
          onNotFound?.();
          return;
        }
        if (result.error) {
          throw new Error(result.error);
        }

        // Apply server-merged state with origin 'load' so concurrent edits converge
        if (result.data?.yjsState) {
          try {
            Y.applyUpdate(ydoc, base64ToUint8(result.data.yjsState), 'load');
            if (noteIdRef.current) {
              void kvSet(LOCAL_YJS_KEY(noteIdRef.current), Array.from(Y.encodeStateAsUpdate(ydoc)));
            }
          } catch {
            // ignore
          }
        }

        const title = result.data?.title ?? getTitle(ydoc);
        const id = noteIdRef.current;
        if (id) {
          const existing = await sidebarGet(id);
          if (!existing || existing.access === 'shared') {
            await sidebarUpsert({
              id,
              access: 'shared',
              shareToken: token,
              title,
              updatedAt: new Date().toISOString(),
            });
          }
        }

        retryAttemptRef.current = 0;
        onTitleChange?.(title);
        setSaveStatus('saved');
        return;
      }

      // ---- Owner / account-synced mode ---------------------
      const noteId = noteIdRef.current;
      const ownerKey = ownerKeyRef.current;

      if (!noteId || (!ownerKey && !isSignedInRef.current)) {
        if (latestTextLenRef.current < MIN_CONTENT_TO_CREATE) {
          setSaveStatus('idle');
          return;
        }
        const newKey = await generateOwnerKeyBrowser();
        ownerKeyRef.current = newKey;

        const result = await apiCreateNote({ ownerKey: newKey, yjsState });
        if (result.error || !result.data) {
          throw new Error(result.error ?? 'Create failed');
        }

        const newId = result.data.id;
        noteIdRef.current = newId;

        await keySet(newId, newKey);
        const title = getTitle(ydoc);
        const entry: SidebarEntry = {
          id: newId,
          access: 'owner',
          ownerKey: newKey,
          isShared: false,
          title,
          updatedAt: new Date().toISOString(),
        };
        await sidebarUpsert(entry);
        await kvSet(CURRENT_NOTE_KEY, newId);
        await kvSet(LOCAL_YJS_KEY(newId), Array.from(yjsState));

        setRealtimeTarget({ noteId: newId, ownerKey: newKey });
        retryAttemptRef.current = 0;
        onNoteCreated?.(entry);
        onTitleChange?.(title);
        setSaveStatus('saved');
        return;
      }

      const result = await apiSaveNote({ id: noteId, ownerKey, yjsState });
      if (result.status === 404) {
        providerRef.current?.destroy();
        onNotFound?.();
        return;
      }
      if (result.error) {
        throw new Error(result.error);
      }

      // Apply server-merged state with origin 'load' so concurrent edits converge
      if (result.data?.yjsState) {
        try {
          Y.applyUpdate(ydoc, base64ToUint8(result.data.yjsState), 'load');
          void kvSet(LOCAL_YJS_KEY(noteId), Array.from(Y.encodeStateAsUpdate(ydoc)));
        } catch {
          // ignore
        }
      }

      const existing = await sidebarGet(noteId);
      const title = result.data?.title ?? getTitle(ydoc);
      const updatedAt = new Date().toISOString();
      if (existing || ownerKey) {
        await sidebarUpsert({
          ...existing,
          id: noteId,
          access: existing?.access ?? 'owner',
          ...(ownerKey ? { ownerKey } : {}),
          title,
          updatedAt,
        });
      }
      await kvSet(CURRENT_NOTE_KEY, noteId);

      retryAttemptRef.current = 0;
      onTitleChange?.(title);
      setSaveStatus('saved');
    } catch {
      setSaveStatus('error');
      const attempt = Math.min(retryAttemptRef.current, 2);
      const delayMs = 3000 * Math.pow(2, attempt);
      retryAttemptRef.current += 1;
      if (retryTimerRef.current) clearTimeout(retryTimerRef.current);
      retryTimerRef.current = setTimeout(() => {
        void saveToCloudRef.current();
      }, delayMs);
    }
  }, [mode, onNotFound, onNoteCreated, onTitleChange, ydoc]);

  useEffect(() => {
    saveToCloudRef.current = saveToCloud;
  }, [saveToCloud]);

  // ---- Debounced save trigger ------------------------------

  const scheduleSave = useCallback(() => {
    pendingSaveRef.current = true;
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    if (retryTimerRef.current) clearTimeout(retryTimerRef.current);
    saveTimerRef.current = setTimeout(() => {
      pendingSaveRef.current = false;
      void saveToCloud();
    }, AUTOSAVE_DEBOUNCE_MS);
  }, [saveToCloud]);

  // Listen to Yjs document updates
  useEffect(() => {
    const onYjsUpdate = (_update: Uint8Array, origin: unknown) => {
      if (origin === 'load' || !isReadyRef.current) return;

      // Always keep local IndexedDB up to date even when offline
      if (noteIdRef.current) {
        void kvSet(LOCAL_YJS_KEY(noteIdRef.current), Array.from(Y.encodeStateAsUpdate(ydoc)));
      }

      // Only persist to cloud from this device if the edit originated locally
      // (or on merge after reconnect so the merged state reaches the DB)
      scheduleSave();
    };
    ydoc.on('update', onYjsUpdate);
    return () => {
      ydoc.off('update', onYjsUpdate);
    };
  }, [ydoc, scheduleSave]);

  // Flush pending cloud save when coming back online
  useEffect(() => {
    const onOnline = () => {
      if (pendingSaveRef.current) {
        pendingSaveRef.current = false;
        void saveToCloudRef.current();
      }
    };
    window.addEventListener('online', onOnline);
    return () => window.removeEventListener('online', onOnline);
  }, []);

  useEffect(() => {
    return () => {
      if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
      if (retryTimerRef.current) clearTimeout(retryTimerRef.current);
    };
  }, []);

  // ---- Connect Supabase Realtime provider once noteId exists ----

  useEffect(() => {
    if (!realtimeTarget) return;

    const provider = new SupabaseRealtimeProvider({
      ydoc,
      awareness,
      noteId: realtimeTarget.noteId,
      mode,
      ownerKey: realtimeTarget.ownerKey,
      shareToken: realtimeTarget.shareToken,
      onStatusChange: (status) => {
        setConnStatus(status);
        if (status === 'live' && pendingSaveRef.current) {
          pendingSaveRef.current = false;
          void saveToCloudRef.current();
        }
      },
      onRevoked: () => {
        onNotFound?.();
      },
      onRemoteRestored: () => {
        // Reload authoritative tombstoned restore state from cloud on ALL live clients
        const cancelQueuedSave = () => {
          pendingSaveRef.current = false;
          if (saveTimerRef.current) {
            clearTimeout(saveTimerRef.current);
            saveTimerRef.current = null;
          }
          if (retryTimerRef.current) {
            clearTimeout(retryTimerRef.current);
            retryTimerRef.current = null;
          }
        };

        const applyRestored = (yjsB64?: string, restoredTitle?: string) => {
          if (!yjsB64) return;
          cancelQueuedSave();
          try {
            Y.applyUpdate(ydoc, base64ToUint8(yjsB64), 'load');
            if (noteIdRef.current) {
              void kvSet(LOCAL_YJS_KEY(noteIdRef.current), Array.from(Y.encodeStateAsUpdate(ydoc)));
            }
            if (restoredTitle !== undefined) {
              onTitleChange?.(restoredTitle);
            }
          } catch {
            // ignore
          }
        };

        if (mode === 'shared' && realtimeTarget.shareToken) {
          void apiLoadSharedNote(realtimeTarget.shareToken).then((res) => {
            applyRestored(res.data?.yjsState, res.data?.title);
          });
        } else if (mode === 'owner' && realtimeTarget.noteId) {
          void apiLoadNote({ id: realtimeTarget.noteId, ownerKey: realtimeTarget.ownerKey }).then(
            (res) => {
              applyRestored(res.data?.yjsState, res.data?.title);
            },
          );
        }
      },
    });

    providerRef.current = provider;
    return () => {
      providerRef.current = null;
      provider.destroy();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [realtimeTarget?.noteId, realtimeTarget?.ownerKey, realtimeTarget?.shareToken, mode, ydoc, awareness]);

  // ---- Flush on tab-close (beforeunload) -------------------

  useEffect(() => {
    const handler = () => {
      if (!pendingSaveRef.current) return;
      const state = Y.encodeStateAsUpdate(ydoc);

      if (mode === 'owner' && noteIdRef.current && ownerKeyRef.current) {
        void buildKeepaliveSaveRequest({
          mode: 'owner',
          id: noteIdRef.current,
          ownerKey: ownerKeyRef.current,
          yjsState: state,
        });
      } else if (mode === 'shared' && shareTokenRef.current) {
        void buildKeepaliveSaveRequest({
          mode: 'shared',
          shareToken: shareTokenRef.current,
          yjsState: state,
        });
      }

      const id = noteIdRef.current;
      if (id) {
        const req = indexedDB.open('hyper-notepad', 2);
        req.onsuccess = () => {
          const db = req.result;
          const tx = db.transaction('kv', 'readwrite');
          tx.objectStore('kv').put(Array.from(state), LOCAL_YJS_KEY(id));
        };
      }
    };
    window.addEventListener('beforeunload', handler);
    return () => window.removeEventListener('beforeunload', handler);
  }, [mode, ydoc]);

  // ---- Load note on mount ----------------------------------

  useEffect(() => {
    let cancelled = false;

    const loadOwnerNote = async (noteId: string, ownerKey: string | null) => {
      const localState = await kvGet<number[]>(LOCAL_YJS_KEY(noteId));
      if (localState && localState.length > 0 && !cancelled) {
        try {
          Y.applyUpdate(ydoc, new Uint8Array(localState), 'load');
        } catch {
          // ignore
        }
      }

      const result = await apiLoadNote({ id: noteId, ownerKey });
      if (cancelled) return;

      if (result.data) {
        if (result.data.yjsState) {
          try {
            const bytes = base64ToUint8(result.data.yjsState);
            Y.applyUpdate(ydoc, bytes, 'load');
            await kvSet(LOCAL_YJS_KEY(noteId), Array.from(Y.encodeStateAsUpdate(ydoc)));
          } catch {
            // ignore
          }
        }
        const existing = await sidebarGet(noteId);
        const entryAccess = result.data.role === 'shared' ? 'shared' : 'owner';
        const resolvedShareToken =
          entryAccess === 'owner' && result.data.isShared
            ? (result.data.shareToken ?? existing?.shareToken)
            : entryAccess === 'shared'
              ? existing?.shareToken
              : undefined;
        const entry: SidebarEntry = {
          ...existing,
          id: noteId,
          access: entryAccess,
          ...(ownerKey ? { ownerKey } : {}),
          isShared: result.data.isShared,
          title: result.data.title || getTitle(ydoc),
          updatedAt: result.data.updatedAt,
        };
        if (resolvedShareToken) {
          entry.shareToken = resolvedShareToken;
        } else if (entryAccess === 'owner' && !result.data.isShared) {
          delete entry.shareToken;
        }
        if (ownerKey || existing) {
          await sidebarUpsert(entry);
        }
        await kvSet(CURRENT_NOTE_KEY, noteId);
        setRealtimeTarget({ noteId, ownerKey });
        onNoteLoaded?.(entry);
        onTitleChange?.(entry.title);
      } else if (result.status === 404) {
        onNotFound?.();
      } else {
        setRealtimeTarget({ noteId, ownerKey });
      }
    };

    const loadSharedNote = async (token: string) => {
      const result = await apiLoadSharedNote(token);
      if (cancelled) return;

      if (result.status === 404 || !result.data) {
        onNotFound?.();
        return;
      }

      noteIdRef.current = result.data.id;
      if (result.data.yjsState) {
        try {
          const bytes = base64ToUint8(result.data.yjsState);
          Y.applyUpdate(ydoc, bytes, 'load');
          await kvSet(LOCAL_YJS_KEY(result.data.id), Array.from(Y.encodeStateAsUpdate(ydoc)));
        } catch {
          // ignore
        }
      }

      const existing = await sidebarGet(result.data.id);
      const isAlreadyOwner = existing?.access !== 'shared' && Boolean(existing?.ownerKey);
      const title = result.data.title || getTitle(ydoc);

      if (!isAlreadyOwner) {
        const sharedEntry: SidebarEntry = {
          id: result.data.id,
          access: 'shared',
          shareToken: token,
          title,
          updatedAt: result.data.updatedAt,
        };
        await sidebarUpsert(sharedEntry);
        onNoteLoaded?.(sharedEntry);
      } else if (existing) {
        onNoteLoaded?.(existing);
      }

      setRealtimeTarget({ noteId: result.data.id, shareToken: token });
      onTitleChange?.(title);
    };

    (async () => {
      try {
        if (mode === 'shared') {
          if (!shareToken) {
            onNotFound?.();
            return;
          }
          await loadSharedNote(shareToken);
          return;
        }

        if (initialNoteId) {
          await loadOwnerNote(initialNoteId, initialOwnerKey);
          return;
        }

        if (!skipRemembered) {
          const rememberedId = await kvGet<string>(CURRENT_NOTE_KEY);
          if (rememberedId) {
            const key = await keyGet(rememberedId);
            if (key || isSignedInRef.current) {
              noteIdRef.current = rememberedId;
              ownerKeyRef.current = key ?? null;
              await loadOwnerNote(rememberedId, key ?? null);
            }
          }
        } else {
          await kvDeleteSafe(CURRENT_NOTE_KEY);
        }
      } finally {
        if (!cancelled) {
          isReadyRef.current = true;
          setLoading(false);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ---- Image upload helpers (Step 5) -----------------------

  const notifyUploadListeners = useCallback(() => {
    uploadListenersRef.current.forEach((cb) => cb());
  }, []);

  const ensureNoteForImage = useCallback(async (): Promise<{
    noteId: string;
    ownerKey: string | null;
    shareToken: string | null;
  } | null> => {
    if (mode === 'shared') {
      if (!noteIdRef.current || !shareTokenRef.current) return null;
      return {
        noteId: noteIdRef.current,
        ownerKey: null,
        shareToken: shareTokenRef.current,
      };
    }

    if (noteIdRef.current && (ownerKeyRef.current || isSignedInRef.current)) {
      return {
        noteId: noteIdRef.current,
        ownerKey: ownerKeyRef.current,
        shareToken: null,
      };
    }

    const newKey = await generateOwnerKeyBrowser();
    ownerKeyRef.current = newKey;
    const yjsState = Y.encodeStateAsUpdate(ydoc);
    const created = await apiCreateNote({ ownerKey: newKey, yjsState });
    if (created.error || !created.data) {
      ownerKeyRef.current = null;
      return null;
    }

    const newId = created.data.id;
    noteIdRef.current = newId;
    await keySet(newId, newKey);
    const title = getTitle(ydoc);
    const entry: SidebarEntry = {
      id: newId,
      access: 'owner',
      ownerKey: newKey,
      isShared: false,
      title,
      updatedAt: new Date().toISOString(),
    };
    await sidebarUpsert(entry);
    await kvSet(CURRENT_NOTE_KEY, newId);
    await kvSet(LOCAL_YJS_KEY(newId), Array.from(yjsState));
    setRealtimeTarget({ noteId: newId, ownerKey: newKey });
    onNoteCreated?.(entry);
    return { noteId: newId, ownerKey: newKey, shareToken: null };
  }, [mode, onNoteCreated, ydoc]);

  const updatePlaceholderNode = useCallback(
    (uploadId: string, attrs: { imageId?: string; uploadId?: null } | null) => {
      const ed = editorRef.current;
      if (!ed) return;
      const { state, view } = ed;
      let targetPos: number | null = null;
      let targetSize = 0;

      state.doc.descendants((node, pos) => {
        if (node.type.name === 'noteImage' && node.attrs.uploadId === uploadId) {
          targetPos = pos;
          targetSize = node.nodeSize;
          return false;
        }
        return true;
      });

      if (targetPos === null) return;
      const tr = state.tr;
      if (attrs === null) {
        tr.delete(targetPos, targetPos + targetSize);
      } else {
        const currentNode = state.doc.nodeAt(targetPos);
        if (currentNode) {
          tr.setNodeMarkup(targetPos, undefined, {
            ...currentNode.attrs,
            ...attrs,
          });
        }
      }
      view.dispatch(tr);
    },
    [],
  );

  const handleImageFiles = useCallback(
    async (files: File[]) => {
      const ed = editorRef.current;
      if (!ed || files.length === 0) return;

      setImageError(null);

      for (const file of files) {
        const uploadId = `up-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
        const previewUrl = URL.createObjectURL(file);

        uploadMapRef.current.set(uploadId, {
          previewUrl,
          progress: 5,
          stage: 'compressing',
        });
        notifyUploadListeners();

        // Insert transient placeholder block at cursor
        ed.chain()
          .focus()
          .insertContent({ type: 'noteImage', attrs: { uploadId } })
          .run();

        try {
          const compressed = await compressImageForUpload(file);

          const target = await ensureNoteForImage();
          if (!target) {
            throw new Error('Could not prepare note for image upload.');
          }

          uploadMapRef.current.set(uploadId, {
            previewUrl,
            progress: 15,
            stage: 'uploading',
          });
          notifyUploadListeners();

          const res = await apiUploadImage({
            file: compressed,
            noteId: target.noteId,
            ownerKey: target.ownerKey,
            shareToken: target.shareToken,
            onProgress: (pct) => {
              uploadMapRef.current.set(uploadId, {
                previewUrl,
                progress: Math.max(15, pct),
                stage: 'uploading',
              });
              notifyUploadListeners();
            },
          });

          if (res.error || !res.data) {
            throw new Error(res.error ?? 'Image upload failed.');
          }

          signedUrlCacheRef.current.set(res.data.id, {
            url: res.data.signedUrl,
            expiresAtMs: Date.now() + res.data.expiresIn * 1000,
          });

          updatePlaceholderNode(uploadId, {
            imageId: res.data.id,
            uploadId: null,
          });
        } catch (err) {
          updatePlaceholderNode(uploadId, null);
          setImageError((err as Error).message || 'Could not upload image.');
        } finally {
          uploadMapRef.current.delete(uploadId);
          URL.revokeObjectURL(previewUrl);
          notifyUploadListeners();
        }
      }
    },
    [ensureNoteForImage, notifyUploadListeners, updatePlaceholderNode],
  );

  useEffect(() => {
    handleImageFilesRef.current = handleImageFiles;
  }, [handleImageFiles]);

  const imageContextValue = useMemo<ImageContextValue>(
    () => ({
      getCredentials: () => ({
        ownerKey: mode === 'owner' ? ownerKeyRef.current : null,
        shareToken: mode === 'shared' ? shareTokenRef.current : null,
      }),
      getUploadState: (id) => uploadMapRef.current.get(id),
      subscribeUpload: (cb) => {
        uploadListenersRef.current.add(cb);
        return () => {
          uploadListenersRef.current.delete(cb);
        };
      },
      getCachedSignedUrl: (id) => signedUrlCacheRef.current.get(id),
      setCachedSignedUrl: (id, url, expiresInSecs) => {
        signedUrlCacheRef.current.set(id, {
          url,
          expiresAtMs: Date.now() + expiresInSecs * 1000,
        });
      },
      deleteImageRemote: async (imageId) => {
        signedUrlCacheRef.current.delete(imageId);
        await apiDeleteImage({
          imageId,
          ownerKey: mode === 'owner' ? ownerKeyRef.current : null,
          shareToken: mode === 'shared' ? shareTokenRef.current : null,
        });
      },
    }),
    [mode],
  );

  // ---- Tiptap editor init ----------------------------------

  const editor = useEditor({
    immediatelyRender: false,
    extensions: buildExtensions(ydoc, awareness, collabUser),
    editorProps: {
      attributes: { class: 'outline-none min-h-screen' },
      handlePaste(_view, event) {
        const files = Array.from(event.clipboardData?.files ?? []);
        if (files.length === 0) return false;
        event.preventDefault();
        void handleImageFilesRef.current(files);
        return true;
      },
      handleDrop(_view, event, _slice, moved) {
        if (moved) return false;
        const files = Array.from(event.dataTransfer?.files ?? []);
        if (files.length === 0) return false;
        event.preventDefault();
        void handleImageFilesRef.current(files);
        return true;
      },
    },
    onUpdate({ editor: e }) {
      latestTextLenRef.current = e.state.doc.textContent.trim().length;

      const { selection } = e.state;
      const { $from } = selection;
      const textBefore = $from.parent.textContent.slice(0, $from.parentOffset);
      const slashMatch = textBefore.match(/\/([a-zA-Z0-9 ]*)$/);

      if (slashMatch) {
        const coords = e.view.coordsAtPos($from.pos);
        setSlashState({
          query: slashMatch[1],
          position: { top: coords.bottom + 4, left: coords.left },
        });
      } else {
        setSlashState(null);
      }
    },
  });

  // Keep editorRef synced for async image upload callbacks
  useEffect(() => {
    editorRef.current = editor;
  }, [editor]);

  // Apply authoritative tombstoned restore update into the live Yjs doc
  const lastRestoreSeqRef = useRef<number>(0);
  useEffect(() => {
    if (!editor || !restoreRequest || restoreRequest.seq === lastRestoreSeqRef.current) return;
    lastRestoreSeqRef.current = restoreRequest.seq;

    pendingSaveRef.current = false;
    if (saveTimerRef.current) {
      clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    if (retryTimerRef.current) {
      clearTimeout(retryTimerRef.current);
      retryTimerRef.current = null;
    }

    try {
      Y.applyUpdate(ydoc, base64ToUint8(restoreRequest.yjsState), 'load');
      if (noteIdRef.current) {
        void kvSet(LOCAL_YJS_KEY(noteIdRef.current), Array.from(Y.encodeStateAsUpdate(ydoc)));
      }
    } catch {
      // ignore
    }
    onTitleChange?.(restoreRequest.title);
  }, [editor, restoreRequest, onTitleChange, ydoc]);

  useEffect(() => {
    if (!editor) return;
    const handler = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setSlashState(null);
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [editor]);

  // ---- Render ----------------------------------------------

  if (loading) {
    return <EditorSkeleton />;
  }

  return (
    <div className="flex min-h-full flex-col bg-white dark:bg-gray-950">
      {editor && (
        <Toolbar
          editor={editor}
          onInsertImages={(files) => void handleImageFiles(files)}
        />
      )}

      {/* Hidden file picker used by the "/" slash menu Image option */}
      <input
        ref={slashFileInputRef}
        type="file"
        accept="image/jpeg,image/png,image/webp,image/gif"
        multiple
        className="hidden"
        onChange={(e) => {
          const files = Array.from(e.target.files ?? []);
          e.target.value = '';
          if (files.length > 0) void handleImageFiles(files);
        }}
      />

      {imageError && (
        <div className="mx-auto mt-2 flex w-full max-w-3xl items-center justify-between rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700 dark:border-red-900/50 dark:bg-red-950/60 dark:text-red-300">
          <span>{imageError}</span>
          <button
            type="button"
            onClick={() => setImageError(null)}
            className="ml-3 font-medium underline"
          >
            Dismiss
          </button>
        </div>
      )}

      <div className="flex items-center justify-end gap-3 px-4 pt-1.5">
        <ConnectionIndicator status={connStatus} />
        <SaveIndicator status={saveStatus} />
      </div>

      <div className="mx-auto w-full max-w-3xl flex-1 px-4 py-6 sm:px-6 lg:px-8">
        <ImageContext.Provider value={imageContextValue}>
          <EditorContent
            editor={editor}
            className="prose prose-gray max-w-none dark:prose-invert prose-headings:font-semibold prose-code:before:content-none prose-code:after:content-none focus:outline-none"
          />
        </ImageContext.Provider>
      </div>

      {editor && slashState && (
        <SlashMenu
          editor={editor}
          query={slashState.query}
          position={slashState.position}
          onPickImage={() => slashFileInputRef.current?.click()}
          onSelect={() => {
            const { selection } = editor.state;
            const { $from } = selection;
            const textBefore = $from.parent.textContent.slice(0, $from.parentOffset);
            const slashMatch = textBefore.match(/\/([a-zA-Z0-9 ]*)$/);
            if (slashMatch) {
              editor
                .chain()
                .focus()
                .deleteRange({
                  from: $from.pos - slashMatch[0].length,
                  to: $from.pos,
                })
                .run();
            }
            setSlashState(null);
          }}
          onDismiss={() => setSlashState(null)}
        />
      )}
    </div>
  );
}

// ---- Sub-components ----------------------------------------

function ConnectionIndicator({ status }: { status: ConnectionStatus | null }) {
  if (!status) return null;
  const cfg: Record<ConnectionStatus, { label: string; dot: string; text: string }> = {
    live: {
      label: 'Live',
      dot: 'bg-emerald-500',
      text: 'text-emerald-600 dark:text-emerald-400',
    },
    reconnecting: {
      label: 'Reconnecting…',
      dot: 'bg-amber-500 animate-pulse',
      text: 'text-amber-600 dark:text-amber-400',
    },
    offline: {
      label: 'Offline, changes will sync',
      dot: 'bg-gray-400',
      text: 'text-gray-500 dark:text-gray-400',
    },
  };
  const { label, dot, text } = cfg[status];
  return (
    <span className={`flex items-center gap-1.5 text-xs ${text}`}>
      <span className={`h-2 w-2 rounded-full ${dot}`} />
      {label}
    </span>
  );
}

function SaveIndicator({ status }: { status: SaveStatus }) {
  if (status === 'idle') return <span className="h-4" />;
  const cfg: Record<SaveStatus, { text: string; cls: string }> = {
    idle:   { text: '', cls: '' },
    saving: { text: 'Saving…', cls: 'text-gray-400 dark:text-gray-500' },
    saved:  { text: 'Saved ✓', cls: 'text-green-600 dark:text-green-400' },
    error:  { text: 'Save failed — retrying…', cls: 'text-red-500 dark:text-red-400' },
  };
  const { text, cls } = cfg[status];
  return <span className={`text-xs transition-opacity ${cls}`}>{text}</span>;
}

// ---- Helpers -----------------------------------------------

async function kvDeleteSafe(key: string) {
  try {
    const { kvDelete } = await import('@/lib/local-db');
    await kvDelete(key);
  } catch {
    // ignore
  }
}

function getTitle(doc: Y.Doc): string {
  try {
    const xml = doc.getXmlFragment('default');
    const withLines = xml
      .toString()
      .replace(/<\/(paragraph|heading|blockquote|codeBlock|listItem|taskItem)>/gi, '\n')
      .replace(/<[^>]+>/g, '');
    const firstLine =
      withLines
        .split('\n')
        .map((line) => line.trim())
        .find((line) => line.length > 0) ?? '';
    return firstLine.slice(0, 200);
  } catch {
    return '';
  }
}
