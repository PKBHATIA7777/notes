// ============================================================
// src/app/api/[prefix]/notes/[id]/versions/route.ts
//
// GET  /api/<prefix>/notes/<id>/versions  — list up to 20 snapshots (owner only)
// POST /api/<prefix>/notes/<id>/versions  — restore a snapshot (owner only)
// ============================================================

import { NextRequest } from 'next/server';
import { z } from 'zod';
import {
  notFound, tooManyRequests, serverError, payloadTooLarge,
  parseBody, getIp, getOwnerKey, isValidNoteId,
} from '@/lib/api-helpers';
import { rateLimit, LIMITS_RL } from '@/lib/ratelimit';
import { encryptContent, decryptContent, currentKeyVersion } from '@/lib/crypto';
import {
  encodeBytea,
  decodeBytea,
  extractPreviewFromYjsBytes,
  extractTitleFromYjsBytes,
  snapshotVersion,
  buildRestoredYjsState,
  decryptNoteShareToken,
} from '@/lib/note-utils';
import { verifyOwnerAccess } from '@/lib/access';
import { getAuthSession } from '@/lib/auth';
import { broadcastNoteEvent } from '@/lib/realtime';
import { getDb } from '@/lib/db';
import { isPrefixValid } from '@/lib/prefix';
import { LIMITS } from '@/config/limits';

const RestoreSchema = z.object({
  versionId: z.number().int().positive(),
}).strict();

type RouteParams = { params: Promise<{ prefix: string; id: string }> };

// ---- GET — list version snapshots (owner only) -------------

export async function GET(req: NextRequest, { params }: RouteParams) {
  const { prefix, id } = await params;
  if (!isPrefixValid(prefix)) return notFound();
  if (!isValidNoteId(id)) return notFound();

  const ip = getIp(req);
  const rl = await rateLimit(`versions-list:ip:${ip}`, LIMITS_RL.versions);
  if (!rl.allowed) return tooManyRequests();

  const ownerKey = getOwnerKey(req);
  const session = await getAuthSession(req);
  if (!ownerKey && !session) return notFound();

  const db = getDb();
  const note = await verifyOwnerAccess(id, { ownerKey, userId: session?.userId }, db);
  if (!note) return notFound();

  const { data: rows, error: dbErr } = await db
    .from('note_versions')
    .select('id, content_enc, key_version, created_at')
    .eq('note_id', id)
    .order('created_at', { ascending: false })
    .limit(LIMITS.MAX_VERSIONS_PER_NOTE);

  if (dbErr) {
    console.error('[versions-list] db error', dbErr.message);
    return serverError();
  }

  const versions = await Promise.all(
    (rows ?? []).map(async (row) => {
      try {
        const decrypted = await decryptContent(decodeBytea(row.content_enc), row.key_version);
        return {
          id: row.id,
          createdAt: row.created_at,
          previewText: extractPreviewFromYjsBytes(decrypted),
          yjsState: Buffer.from(decrypted).toString('base64'),
        };
      } catch {
        return null;
      }
    }),
  );

  return Response.json({
    versions: versions.filter((v): v is NonNullable<typeof v> => v !== null),
  });
}

// ---- POST — restore a version snapshot (owner only) --------

export async function POST(req: NextRequest, { params }: RouteParams) {
  const { prefix, id } = await params;
  if (!isPrefixValid(prefix)) return notFound();
  if (!isValidNoteId(id)) return notFound();

  const ip = getIp(req);
  const rl = await rateLimit(`versions-restore:ip:${ip}`, LIMITS_RL.versions);
  if (!rl.allowed) return tooManyRequests();

  const ownerKey = getOwnerKey(req);
  const session = await getAuthSession(req);
  if (!ownerKey && !session) return notFound();

  const { data, error: parseErr } = await parseBody(req, RestoreSchema);
  if (parseErr) return parseErr;

  const db = getDb();
  const note = await verifyOwnerAccess(id, { ownerKey, userId: session?.userId }, db);
  if (!note) return notFound();

  const { data: version, error: verErr } = await db
    .from('note_versions')
    .select('id, content_enc, key_version')
    .eq('id', data.versionId)
    .eq('note_id', id)
    .maybeSingle();

  if (verErr) {
    console.error('[versions-restore] db error', verErr.message);
    return serverError();
  }
  if (!version) return notFound();

  let currentBytes: Uint8Array = new Uint8Array(0);
  let targetBytes: Uint8Array;
  try {
    if (note.content_enc) {
      currentBytes = await decryptContent(decodeBytea(note.content_enc), note.key_version);
    }
    targetBytes = await decryptContent(decodeBytea(version.content_enc), version.key_version);
  } catch (e) {
    console.error('[versions-restore] decrypt failed', e);
    return serverError();
  }

  // Build an authoritative Yjs restore state containing tombstones for all
  // post-snapshot content so merge-on-save and live peers never resurrect it.
  const restoredBytes = buildRestoredYjsState(currentBytes, targetBytes);
  if (restoredBytes.length > LIMITS.MAX_NOTE_BYTES) {
    return payloadTooLarge();
  }

  // Snapshot the current state first (forced) so a restore can be undone
  if (note.content_enc) {
    await snapshotVersion(id, note.content_enc, note.key_version, db, true).catch((e) =>
      console.warn('[snapshot] restore pre-save failed', e),
    );
  }

  const keyVersion = currentKeyVersion();
  let restoredEncHex: string;
  let reencryptedShareTokenHex: string | undefined;
  try {
    restoredEncHex = encodeBytea(await encryptContent(restoredBytes, keyVersion));
    if (note.is_shared && note.share_token_enc && note.key_version !== keyVersion) {
      const existingToken = await decryptNoteShareToken(note);
      if (existingToken) {
        reencryptedShareTokenHex = encodeBytea(
          await encryptContent(Buffer.from(existingToken, 'utf8'), keyVersion),
        );
      }
    }
  } catch (e) {
    console.error('[versions-restore] encrypt failed', e);
    return serverError();
  }

  const title = extractTitleFromYjsBytes(restoredBytes);

  const { error: updateErr } = await db
    .from('notes')
    .update({
      content_enc: restoredEncHex,
      key_version: keyVersion,
      ...(reencryptedShareTokenHex !== undefined ? { share_token_enc: reencryptedShareTokenHex } : {}),
      title,
      last_activity_at: new Date().toISOString(),
    })
    .eq('id', id);

  if (updateErr) {
    console.error('[versions-restore] update failed', updateErr.message);
    return serverError();
  }

  await broadcastNoteEvent(id, note.realtime_epoch ?? 1, 'restored', {
    versionId: version.id,
  });

  return Response.json({
    ok: true,
    title,
    yjsState: Buffer.from(restoredBytes).toString('base64'),
  });
}
