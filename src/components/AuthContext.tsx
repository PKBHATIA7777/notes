'use client';

// ============================================================
// src/components/AuthContext.tsx
// Optional Google sign-in via Supabase Auth.
// Never blocks the editor; syncs sidebar & claims local notes on login.
// ============================================================

import { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { getBrowserSupabase } from '@/lib/supabase-browser';
import {
  apiClaimNotes,
  apiDeleteAccount,
  setSessionAccessToken,
} from '@/lib/api-client';
import { sidebarList, sidebarDelete, keyDelete, kvDelete } from '@/lib/local-db';

export interface AuthUser {
  id: string;
  email: string | null;
}

interface AuthContextValue {
  user: AuthUser | null;
  loading: boolean;
  syncVersion: number;
  signInWithGoogle: () => Promise<void>;
  signOut: () => Promise<void>;
  claimLocalNotes: () => Promise<void>;
  deleteAccount: () => Promise<{ ok: boolean; error?: string }>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [loading, setLoading] = useState(true);
  const [syncVersion, setSyncVersion] = useState(0);

  const claimLocalNotes = useCallback(async () => {
    try {
      const local = await sidebarList();
      const ownerItems = local
        .filter((e) => e.access !== 'shared' && Boolean(e.ownerKey))
        .map((e) => ({ id: e.id, ownerKey: e.ownerKey! }));

      if (ownerItems.length > 0) {
        await apiClaimNotes(ownerItems);
      }
      setSyncVersion((v) => v + 1);
    } catch {
      // Non-fatal
    }
  }, []);

  useEffect(() => {
    const supabase = getBrowserSupabase();
    let mounted = true;

    void supabase.auth.getSession().then(({ data }) => {
      if (!mounted) return;
      const sess = data.session;
      setSessionAccessToken(sess?.access_token ?? null);
      setUser(sess?.user ? { id: sess.user.id, email: sess.user.email ?? null } : null);
      setLoading(false);
      if (sess?.user) {
        void claimLocalNotes();
      }
    });

    const { data: listener } = supabase.auth.onAuthStateChange((event, sess) => {
      setSessionAccessToken(sess?.access_token ?? null);
      setUser(sess?.user ? { id: sess.user.id, email: sess.user.email ?? null } : null);
      if (event === 'SIGNED_IN' && sess?.user) {
        void claimLocalNotes();
      } else if (event === 'SIGNED_OUT') {
        setSyncVersion((v) => v + 1);
      }
    });

    return () => {
      mounted = false;
      listener.subscription.unsubscribe();
    };
  }, [claimLocalNotes]);

  const signInWithGoogle = useCallback(async () => {
    const supabase = getBrowserSupabase();
    const redirectOrigin =
      typeof window !== 'undefined'
        ? window.location.origin
        : (process.env.NEXT_PUBLIC_SITE_URL ?? 'http://localhost:3000');

    await supabase.auth.signInWithOAuth({
      provider: 'google',
      options: {
        redirectTo: `${redirectOrigin}/auth/callback`,
      },
    });
  }, []);

  const signOut = useCallback(async () => {
    const supabase = getBrowserSupabase();
    await supabase.auth.signOut();
    setSessionAccessToken(null);
    setUser(null);
    setSyncVersion((v) => v + 1);
  }, []);

  const deleteAccount = useCallback(async (): Promise<{ ok: boolean; error?: string }> => {
    const res = await apiDeleteAccount();
    if (res.error) {
      return { ok: false, error: res.error };
    }

    // Clear all local notes/keys owned by this browser as well
    try {
      const entries = await sidebarList();
      await Promise.all(
        entries.map(async (e) => {
          await sidebarDelete(e.id);
          await keyDelete(e.id);
          await kvDelete(`yjs:${e.id}`);
        }),
      );
      await kvDelete('current-note-id');
    } catch {
      // ignore
    }

    const supabase = getBrowserSupabase();
    await supabase.auth.signOut().catch(() => null);
    setSessionAccessToken(null);
    setUser(null);
    setSyncVersion((v) => v + 1);
    return { ok: true };
  }, []);

  return (
    <AuthContext.Provider
      value={{
        user,
        loading,
        syncVersion,
        signInWithGoogle,
        signOut,
        claimLocalNotes,
        deleteAccount,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used within AuthProvider');
  }
  return ctx;
}
