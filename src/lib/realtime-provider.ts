'use client';

// ============================================================
// src/lib/realtime-provider.ts
// Custom Yjs Realtime provider over Supabase Realtime Broadcast.
//
// Features:
//  - Short-lived, note-scoped tickets via POST /realtime/ticket
//  - Unguessable epoch-rotated channel names
//  - Mutual SyncStep1/SyncStep2 catch-up on connect & reconnect
//  - Batched incremental Yjs updates (~40ms) + throttled awareness
//  - Immediate disconnect on 'revoked' (unshare / delete)
//  - Status events: 'live' | 'reconnecting' | 'offline'
// ============================================================

import type { RealtimeChannel, SupabaseClient } from '@supabase/supabase-js';
import * as Y from 'yjs';
import { Awareness, removeAwarenessStates } from 'y-protocols/awareness';
import { apiGetRealtimeTicket } from './api-client';
import { getBrowserSupabase } from './supabase-browser';
import {
  encodeSyncStep1,
  encodeSyncUpdate,
  handleIncomingSyncMessage,
  encodeAwarenessPayload,
  applyAwarenessPayload,
} from './yjs-sync-codec';

export type ConnectionStatus = 'live' | 'reconnecting' | 'offline';

export interface ProviderOptions {
  ydoc: Y.Doc;
  awareness?: Awareness;
  noteId: string;
  mode: 'owner' | 'shared';
  ownerKey?: string | null;
  shareToken?: string | null;
  onStatusChange?: (status: ConnectionStatus) => void;
  onRevoked?: (reason: string) => void;
  onRemoteRestored?: () => void;
}

const TICKET_REFRESH_MS = 240_000; // 4 minutes (before 5-minute TTL)
const UPDATE_BATCH_MS = 40;
const AWARENESS_THROTTLE_MS = 80;

export class SupabaseRealtimeProvider {
  public readonly ydoc: Y.Doc;
  public readonly awareness: Awareness;

  private readonly noteId: string;
  private readonly mode: 'owner' | 'shared';
  private readonly ownerKey?: string | null;
  private readonly shareToken?: string | null;
  private readonly onStatusChange?: (status: ConnectionStatus) => void;
  private readonly onRevoked?: (reason: string) => void;
  private readonly onRemoteRestored?: () => void;

  private readonly clientTag = Math.random().toString(36).slice(2, 10);
  private supabase: SupabaseClient | null = null;
  private channel: RealtimeChannel | null = null;
  private currentChannelName: string | null = null;
  private currentEpoch: number | null = null;

  private status: ConnectionStatus = 'reconnecting';
  private destroyed = false;
  private isSubscribed = false;

  private pendingUpdates: Uint8Array[] = [];
  private batchTimer: ReturnType<typeof setTimeout> | null = null;
  private awarenessTimer: ReturnType<typeof setTimeout> | null = null;
  private pendingAwarenessClients = new Set<number>();

  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private refreshTimer: ReturnType<typeof setTimeout> | null = null;
  private reconnectAttempt = 0;

  private readonly ownsAwareness: boolean;

  constructor(opts: ProviderOptions) {
    this.ydoc = opts.ydoc;
    this.ownsAwareness = !opts.awareness;
    this.awareness = opts.awareness ?? new Awareness(opts.ydoc);
    this.noteId = opts.noteId;
    this.mode = opts.mode;
    this.ownerKey = opts.ownerKey;
    this.shareToken = opts.shareToken;
    this.onStatusChange = opts.onStatusChange;
    this.onRevoked = opts.onRevoked;
    this.onRemoteRestored = opts.onRemoteRestored;

    this.ydoc.on('update', this.handleLocalDocUpdate);
    this.awareness.on('update', this.handleLocalAwarenessUpdate);

    if (typeof window !== 'undefined') {
      window.addEventListener('online', this.handleOnline);
      window.addEventListener('offline', this.handleOffline);
      window.addEventListener('beforeunload', this.handleBeforeUnload);
    }

    void this.connect();
  }

  public getStatus(): ConnectionStatus {
    return this.status;
  }

  private setStatus(next: ConnectionStatus) {
    if (this.status === next) return;
    this.status = next;
    this.onStatusChange?.(next);
  }

  public async connect(): Promise<void> {
    if (this.destroyed) return;

    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      this.setStatus('offline');
      return;
    }

    this.setStatus('reconnecting');

    const ticketRes = await apiGetRealtimeTicket({
      noteId: this.noteId,
      ownerKey: this.mode === 'owner' ? (this.ownerKey ?? undefined) : undefined,
      shareToken: this.mode === 'shared' ? (this.shareToken ?? undefined) : undefined,
    });

    if (this.destroyed) return;

    if (ticketRes.status === 404) {
      this.destroy();
      this.onRevoked?.('revoked');
      return;
    }

    if (ticketRes.error || !ticketRes.data) {
      this.setStatus(
        typeof navigator !== 'undefined' && !navigator.onLine ? 'offline' : 'reconnecting',
      );
      this.scheduleReconnect();
      return;
    }

    const { channelName, epoch } = ticketRes.data;

    // Already connected to this exact epoch channel — just reschedule refresh
    if (this.isSubscribed && this.currentChannelName === channelName && this.currentEpoch === epoch) {
      this.scheduleTicketRefresh();
      return;
    }

    await this.teardownChannel();
    if (this.destroyed) return;

    this.currentChannelName = channelName;
    this.currentEpoch = epoch;
    this.supabase = getBrowserSupabase();

    const ch = this.supabase.channel(channelName, {
      config: { broadcast: { self: false } },
    });
    this.channel = ch;

    ch.on('broadcast', { event: 'yjs-hello' }, ({ payload }) => {
      if (this.destroyed || !payload || payload.sender === this.clientTag) return;
      // Respond with our SyncStep1 so the joining peer gets any edits we hold
      void this.sendBroadcast('yjs-sync', { data: encodeSyncStep1(this.ydoc) });
      void this.sendBroadcast('yjs-awareness', {
        data: encodeAwarenessPayload(this.awareness, [this.ydoc.clientID]),
      });
    });

    ch.on('broadcast', { event: 'yjs-sync' }, ({ payload }) => {
      if (this.destroyed || !payload?.data) return;
      try {
        const reply = handleIncomingSyncMessage(this.ydoc, payload.data as string, this);
        if (reply) {
          void this.sendBroadcast('yjs-sync', { data: reply });
        }
      } catch {
        // Ignore malformed sync payload from peers
      }
    });

    ch.on('broadcast', { event: 'yjs-awareness' }, ({ payload }) => {
      if (this.destroyed || !payload?.data) return;
      try {
        applyAwarenessPayload(this.awareness, payload.data as string, this);
      } catch {
        // Ignore malformed awareness payload
      }
    });

    ch.on('broadcast', { event: 'revoked' }, ({ payload }) => {
      if (this.destroyed) return;
      const reason = (payload?.reason as string) ?? 'revoked';
      // Treat 'revoked' only as a hint: any peer can broadcast it on a public
      // channel. Re-verify access with the server and disconnect only on 404.
      void this.verifyAndHandleRevoked(reason);
    });

    ch.on('broadcast', { event: 'restored' }, () => {
      if (this.destroyed) return;
      this.onRemoteRestored?.();
    });

    ch.subscribe((subStatus) => {
      if (this.destroyed || this.channel !== ch) return;

      if (subStatus === 'SUBSCRIBED') {
        this.isSubscribed = true;
        this.reconnectAttempt = 0;
        this.setStatus('live');
        this.scheduleTicketRefresh();

        // Announce presence & initiate mutual SyncStep1 catch-up
        void this.sendBroadcast('yjs-hello', { sender: this.clientTag });
        void this.sendBroadcast('yjs-sync', { data: encodeSyncStep1(this.ydoc) });
        void this.sendBroadcast('yjs-awareness', {
          data: encodeAwarenessPayload(this.awareness, [this.ydoc.clientID]),
        });
      } else if (subStatus === 'CHANNEL_ERROR' || subStatus === 'TIMED_OUT' || subStatus === 'CLOSED') {
        this.isSubscribed = false;
        this.setStatus(
          typeof navigator !== 'undefined' && !navigator.onLine ? 'offline' : 'reconnecting',
        );
        this.scheduleReconnect();
      }
    });
  }

  private async verifyAndHandleRevoked(reason: string): Promise<void> {
    if (this.destroyed) return;

    const ticketRes = await apiGetRealtimeTicket({
      noteId: this.noteId,
      ownerKey: this.mode === 'owner' ? (this.ownerKey ?? undefined) : undefined,
      shareToken: this.mode === 'shared' ? (this.shareToken ?? undefined) : undefined,
    });

    if (this.destroyed) return;

    if (ticketRes.status === 404) {
      this.destroy();
      this.onRevoked?.(reason);
      return;
    }

    if (ticketRes.data) {
      // Ticket is still valid — ignore forged 'revoked' hints on the current channel.
      // If the server rotated the epoch (e.g., owner after unshare), switch channels.
      if (
        ticketRes.data.channelName !== this.currentChannelName ||
        ticketRes.data.epoch !== this.currentEpoch
      ) {
        this.isSubscribed = false;
        void this.connect();
      }
      return;
    }

    // Transient error verifying revocation: do not kick out a potentially valid client.
    this.scheduleReconnect();
  }

  private async sendBroadcast(event: string, payload: Record<string, unknown>): Promise<void> {
    if (this.destroyed || !this.channel || !this.isSubscribed) return;
    try {
      await this.channel.send({
        type: 'broadcast',
        event,
        payload,
      });
    } catch {
      // Transient send failure — reconnect handler covers catch-up
    }
  }

  private handleLocalDocUpdate = (update: Uint8Array, origin: unknown) => {
    // Ignore updates applied by this provider itself or initial hydration
    if (origin === this || origin === 'load' || this.destroyed) return;

    this.pendingUpdates.push(update);
    if (this.batchTimer) return;

    this.batchTimer = setTimeout(() => {
      this.batchTimer = null;
      if (this.pendingUpdates.length === 0 || this.destroyed) return;

      const merged =
        this.pendingUpdates.length === 1
          ? this.pendingUpdates[0]
          : Y.mergeUpdates(this.pendingUpdates);
      this.pendingUpdates = [];

      if (this.isSubscribed) {
        void this.sendBroadcast('yjs-sync', { data: encodeSyncUpdate(merged) });
      }
    }, UPDATE_BATCH_MS);
  };

  private handleLocalAwarenessUpdate = (
    { added, updated, removed }: { added: number[]; updated: number[]; removed: number[] },
    origin: unknown,
  ) => {
    if (origin === this || this.destroyed) return;
    for (const id of [...added, ...updated, ...removed]) {
      this.pendingAwarenessClients.add(id);
    }
    if (this.awarenessTimer) return;

    this.awarenessTimer = setTimeout(() => {
      this.awarenessTimer = null;
      if (this.pendingAwarenessClients.size === 0 || this.destroyed) return;
      const clients = Array.from(this.pendingAwarenessClients);
      this.pendingAwarenessClients.clear();

      if (this.isSubscribed) {
        void this.sendBroadcast('yjs-awareness', {
          data: encodeAwarenessPayload(this.awareness, clients),
        });
      }
    }, AWARENESS_THROTTLE_MS);
  };

  private handleOnline = () => {
    if (this.destroyed) return;
    this.reconnectAttempt = 0;
    void this.connect();
  };

  private handleOffline = () => {
    if (this.destroyed) return;
    this.isSubscribed = false;
    this.setStatus('offline');
  };

  private handleBeforeUnload = () => {
    if (this.destroyed) return;
    removeAwarenessStates(this.awareness, [this.ydoc.clientID], 'local');
  };

  private scheduleReconnect() {
    if (this.destroyed || this.reconnectTimer) return;
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      this.setStatus('offline');
      return;
    }
    const attempt = Math.min(this.reconnectAttempt, 3);
    const delay = 2000 * Math.pow(2, attempt); // 2s → 4s → 8s → 16s
    this.reconnectAttempt += 1;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      void this.connect();
    }, delay);
  }

  private scheduleTicketRefresh() {
    if (this.refreshTimer) clearTimeout(this.refreshTimer);
    this.refreshTimer = setTimeout(() => {
      void this.connect();
    }, TICKET_REFRESH_MS);
  }

  private async teardownChannel() {
    this.isSubscribed = false;
    if (this.channel && this.supabase) {
      const ch = this.channel;
      this.channel = null;
      try {
        await this.supabase.removeChannel(ch);
      } catch {
        // ignore
      }
    }
  }

  public destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;

    if (this.batchTimer) clearTimeout(this.batchTimer);
    if (this.awarenessTimer) clearTimeout(this.awarenessTimer);
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    if (this.refreshTimer) clearTimeout(this.refreshTimer);

    this.ydoc.off('update', this.handleLocalDocUpdate);
    this.awareness.off('update', this.handleLocalAwarenessUpdate);

    if (typeof window !== 'undefined') {
      window.removeEventListener('online', this.handleOnline);
      window.removeEventListener('offline', this.handleOffline);
      window.removeEventListener('beforeunload', this.handleBeforeUnload);
    }

    try {
      removeAwarenessStates(this.awareness, [this.ydoc.clientID], 'local');
      if (this.ownsAwareness) {
        this.awareness.destroy();
      }
    } catch {
      // ignore
    }

    void this.teardownChannel();
  }
}

// ---- Ephemeral collaborator name + color -------------------

const PALETTE = [
  '#2563eb', '#dc2626', '#059669', '#d97706',
  '#7c3aed', '#db2777', '#0891b2', '#65a30d',
];
const ADJECTIVES = ['Swift', 'Calm', 'Bright', 'Clever', 'Kind', 'Bold', 'Nimble', 'Warm'];
const ANIMALS = ['Fox', 'Otter', 'Owl', 'Panda', 'Lynx', 'Falcon', 'Koala', 'Deer'];

export function getCollaboratorIdentity(role: 'owner' | 'shared'): { name: string; color: string } {
  if (typeof window === 'undefined') {
    return { name: role === 'owner' ? 'Owner' : 'Guest', color: PALETTE[0] };
  }
  const key = 'notepad-collab-identity';
  try {
    const cached = sessionStorage.getItem(key);
    if (cached) {
      const parsed = JSON.parse(cached) as { name: string; color: string };
      if (parsed.name && parsed.color) return parsed;
    }
  } catch {
    // ignore
  }
  const pick = <T,>(arr: T[]) => arr[Math.floor(Math.random() * arr.length)];
  const identity = {
    name: `${pick(ADJECTIVES)} ${pick(ANIMALS)}`,
    color: pick(PALETTE),
  };
  try {
    sessionStorage.setItem(key, JSON.stringify(identity));
  } catch {
    // ignore
  }
  return identity;
}
