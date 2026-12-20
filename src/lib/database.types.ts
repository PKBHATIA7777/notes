// ============================================================
// src/lib/database.types.ts
// Hand-authored Supabase row types matching migration 0001.
// When you have a Supabase project connected, regenerate with:
//   npx supabase gen types typescript --project-id <id> > src/lib/database.types.ts
// ============================================================

export type Json = string | number | boolean | null | { [key: string]: Json } | Json[];

export interface Database {
  public: {
    Tables: {
      notes: {
        Row: {
          id: string;
          owner_key_hash: string | null;
          owner_user_id: string | null;
          title: string;
          content_enc: string | null;
          key_version: number;
          share_token_hmac: string | null;
          share_token_enc: string | null;
          is_shared: boolean;
          realtime_epoch: number;
          created_at: string;
          updated_at: string;
          last_activity_at: string;
          expires_at: string | null;
        };
        Insert: {
          id: string;
          owner_key_hash?: string | null;
          owner_user_id?: string | null;
          title?: string;
          content_enc?: string | null;
          key_version?: number;
          share_token_hmac?: string | null;
          share_token_enc?: string | null;
          is_shared?: boolean;
          realtime_epoch?: number;
          created_at?: string;
          updated_at?: string;
          last_activity_at?: string;
          expires_at?: string | null;
        };
        Update: {
          id?: string;
          owner_key_hash?: string | null;
          owner_user_id?: string | null;
          title?: string;
          content_enc?: string | null;
          key_version?: number;
          share_token_hmac?: string | null;
          share_token_enc?: string | null;
          is_shared?: boolean;
          realtime_epoch?: number;
          created_at?: string;
          updated_at?: string;
          last_activity_at?: string;
          expires_at?: string | null;
        };
        Relationships: [];
      };
      note_versions: {
        Row: {
          id: number;
          note_id: string;
          content_enc: string;
          key_version: number;
          created_at: string;
        };
        Insert: {
          id?: number;
          note_id: string;
          content_enc: string;
          key_version?: number;
          created_at?: string;
        };
        Update: {
          id?: number;
          note_id?: string;
          content_enc?: string;
          key_version?: number;
          created_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'note_versions_note_id_fkey';
            columns: ['note_id'];
            isOneToOne: false;
            referencedRelation: 'notes';
            referencedColumns: ['id'];
          },
        ];
      };
      note_images: {
        Row: {
          id: string;
          note_id: string;
          storage_path: string;
          size_bytes: number;
          mime: string;
          created_at: string;
        };
        Insert: {
          id?: string;
          note_id: string;
          storage_path: string;
          size_bytes: number;
          mime: string;
          created_at?: string;
        };
        Update: {
          id?: string;
          note_id?: string;
          storage_path?: string;
          size_bytes?: number;
          mime?: string;
          created_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'note_images_note_id_fkey';
            columns: ['note_id'];
            isOneToOne: false;
            referencedRelation: 'notes';
            referencedColumns: ['id'];
          },
        ];
      };
      user_notes: {
        Row: {
          user_id: string;
          note_id: string;
          added_at: string;
        };
        Insert: {
          user_id: string;
          note_id: string;
          added_at?: string;
        };
        Update: {
          user_id?: string;
          note_id?: string;
          added_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'user_notes_note_id_fkey';
            columns: ['note_id'];
            isOneToOne: false;
            referencedRelation: 'notes';
            referencedColumns: ['id'];
          },
        ];
      };
      reports: {
        Row: {
          id: number;
          note_id: string;
          reason: string;
          created_at: string;
        };
        Insert: {
          id?: number;
          note_id: string;
          reason: string;
          created_at?: string;
        };
        Update: {
          id?: number;
          note_id?: string;
          reason?: string;
          created_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'reports_note_id_fkey';
            columns: ['note_id'];
            isOneToOne: false;
            referencedRelation: 'notes';
            referencedColumns: ['id'];
          },
        ];
      };
    };
    Views: Record<string, never>;
    Functions: Record<string, never>;
    Enums: Record<string, never>;
    CompositeTypes: Record<string, never>;
  };
}
