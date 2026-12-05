import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { serviceDb } from '@/lib/supabase/service';
import { scanForLeaksV2, leakWarning } from '@/lib/moderation/contactCheck';
import { readSnapThresholds } from '@/lib/snaps/rules';

/**
 * The vault (Phase 4): the Companion's one media store. Private
 * snaps became vault items in migration 115 (same rows, same
 * storage paths, same review state), and this route is the owner
 * surface over vault_items: list with used-in counts, register an
 * upload, edit tags and folder, and delete.
 *
 * GET:    the owner's items, each with usedIn { posts, messages }
 *         counted live: post_media rows that use the item, plus
 *         thread messages whose media path is the item's path.
 * POST:   register an upload she already put in her own folder,
 *         the same rules as /api/private-snaps (video minimum
 *         duration, caption scan, enters as pending review).
 * PATCH:  { id, tags?, folder?, caption? } owner edits.
 * DELETE: ?id=&confirm=1. An item used in a published pay to view
 *         post needs the explicit confirm, because deleting it
 *         pulls the media out of a post members paid to open.
 */

interface VaultRow {
  id: string;
  storage_path: string;
  bucket: string;
  kind: 'image' | 'video';
  caption: string | null;
  folder: string;
  tags: string[];
  duration_seconds: number | null;
  review_status: string;
  reject_reason: string | null;
  created_at: string;
  features_another_person: boolean;
}

const VAULT_COLS =
  'id, storage_path, bucket, kind, caption, folder, tags, duration_seconds, review_status, reject_reason, created_at, features_another_person';

async function usedInCounts(
  svc: ReturnType<typeof serviceDb>,
  ownerId: string,
  items: VaultRow[]
): Promise<Map<string, { posts: number; messages: number }>> {
  const counts = new Map<string, { posts: number; messages: number }>();
  for (const item of items) counts.set(item.id, { posts: 0, messages: 0 });
  if (items.length === 0) return counts;

  const ids = items.map((i) => i.id);
  const { data: mediaRows } = await svc
    .from('post_media')
    .select('vault_item_id')
    .in('vault_item_id', ids);
  for (const r of (mediaRows ?? []) as { vault_item_id: string | null }[]) {
    if (r.vault_item_id && counts.has(r.vault_item_id)) {
      counts.get(r.vault_item_id)!.posts += 1;
    }
  }

  // Thread messages carry the storage path itself (chat-media
  // uploads and vault uploads share the owner's folder layout).
  const paths = items.map((i) => i.storage_path);
  const { data: msgRows } = await svc
    .from('messages')
    .select('media_url')
    .eq('sender_id', ownerId)
    .in('media_url', paths);
  const byPath = new Map(items.map((i) => [i.storage_path, i.id]));
  for (const r of (msgRows ?? []) as { media_url: string | null }[]) {
    const id = r.media_url ? byPath.get(r.media_url) : undefined;
    if (id && counts.has(id)) counts.get(id)!.messages += 1;
  }
  return counts;
}

export async function GET() {
  try {
    const supabase = createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) {
      return NextResponse.json({ error: 'Sign in required' }, { status: 401 });
    }
    const svc = serviceDb();
    const { data, error } = await svc
      .from('vault_items')
      .select(VAULT_COLS)
      .eq('owner_id', user.id)
      .order('created_at', { ascending: false })
      .limit(300);
    if (error) throw error;
    const items = (data ?? []) as VaultRow[];
    const counts = await usedInCounts(svc, user.id, items);
    return NextResponse.json({
      items: items.map((i) => ({
        id: i.id,
        storagePath: i.storage_path,
        bucket: i.bucket,
        mediaType: i.kind,
        caption: i.caption,
        folder: i.folder,
        tags: i.tags ?? [],
        durationSeconds: i.duration_seconds,
        reviewStatus: i.review_status,
        rejectReason: i.reject_reason,
        createdAt: i.created_at,
        featuresAnotherPerson: i.features_another_person === true,
        usedIn: counts.get(i.id) ?? { posts: 0, messages: 0 },
      })),
    });
  } catch (e) {
    console.error('[vault GET]', e);
    return NextResponse.json({ error: 'Could not load your vault' }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  try {
    const supabase = createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) {
      return NextResponse.json({ error: 'Sign in required' }, { status: 401 });
    }
    const svc = serviceDb();
    const { data: profile } = await svc
      .from('profiles')
      .select('role')
      .eq('id', user.id)
      .maybeSingle();
    if (profile?.role !== 'model') {
      return NextResponse.json(
        { error: 'Only companions have a vault' },
        { status: 403 }
      );
    }

    const body = (await req.json().catch(() => null)) as {
      storagePath?: unknown;
      mediaType?: unknown;
      caption?: unknown;
      folder?: unknown;
      tags?: unknown;
      durationSeconds?: unknown;
      featuresAnotherPerson?: unknown;
    } | null;
    const storagePath = body?.storagePath;
    if (typeof storagePath !== 'string' || !storagePath.startsWith(`${user.id}/`)) {
      return NextResponse.json(
        { error: 'storagePath must be a file inside your own folder' },
        { status: 400 }
      );
    }
    if (body?.mediaType !== 'image' && body?.mediaType !== 'video') {
      return NextResponse.json(
        { error: 'mediaType must be image or video' },
        { status: 400 }
      );
    }
    const mediaType = body.mediaType;

    let durationSeconds: number | null = null;
    if (mediaType === 'video') {
      const t = await readSnapThresholds(svc);
      const raw = body?.durationSeconds;
      durationSeconds =
        typeof raw === 'number' && Number.isFinite(raw) ? Math.round(raw) : null;
      if (durationSeconds === null || durationSeconds < t.minVideoSeconds) {
        return NextResponse.json(
          { error: `Videos must be at least ${t.minVideoSeconds} seconds long.` },
          { status: 400 }
        );
      }
    }

    const caption =
      typeof body?.caption === 'string' && body.caption.trim()
        ? body.caption.trim().slice(0, 300)
        : null;
    if (caption) {
      const scan = scanForLeaksV2(caption);
      if (!scan.clean) {
        return NextResponse.json({ error: leakWarning(scan.leaks) }, { status: 400 });
      }
    }
    const folder =
      typeof body?.folder === 'string' && body.folder.trim()
        ? body.folder.trim().slice(0, 40)
        : 'Fans Only';
    const tags = Array.isArray(body?.tags)
      ? (body.tags as unknown[])
          .filter((t): t is string => typeof t === 'string')
          .map((t) => t.trim().slice(0, 24))
          .filter(Boolean)
          .slice(0, 8)
      : [];

    const { data: row, error } = await svc
      .from('vault_items')
      .insert({
        owner_id: user.id,
        storage_path: storagePath,
        kind: mediaType,
        caption,
        folder,
        tags,
        duration_seconds: durationSeconds,
        review_status: 'pending',
        features_another_person: body?.featuresAnotherPerson === true,
      })
      .select(VAULT_COLS)
      .single();
    if (error) throw error;
    const item = row as VaultRow;
    return NextResponse.json({
      ok: true,
      item: {
        id: item.id,
        storagePath: item.storage_path,
        mediaType: item.kind,
        caption: item.caption,
        folder: item.folder,
        tags: item.tags ?? [],
        durationSeconds: item.duration_seconds,
        reviewStatus: item.review_status,
        featuresAnotherPerson: item.features_another_person === true,
        createdAt: item.created_at,
        usedIn: { posts: 0, messages: 0 },
      },
    });
  } catch (e) {
    console.error('[vault POST]', e);
    return NextResponse.json({ error: 'Could not add that to your vault' }, { status: 500 });
  }
}

export async function PATCH(req: NextRequest) {
  try {
    const supabase = createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) {
      return NextResponse.json({ error: 'Sign in required' }, { status: 401 });
    }
    const body = (await req.json().catch(() => null)) as {
      id?: unknown;
      tags?: unknown;
      folder?: unknown;
      caption?: unknown;
    } | null;
    if (typeof body?.id !== 'string') {
      return NextResponse.json({ error: 'id required' }, { status: 400 });
    }
    const update: Record<string, unknown> = {};
    if (Array.isArray(body.tags)) {
      update.tags = (body.tags as unknown[])
        .filter((t): t is string => typeof t === 'string')
        .map((t) => t.trim().slice(0, 24))
        .filter(Boolean)
        .slice(0, 8);
    }
    if (typeof body.folder === 'string' && body.folder.trim()) {
      update.folder = body.folder.trim().slice(0, 40);
    }
    if (typeof body.caption === 'string') {
      const caption = body.caption.trim().slice(0, 300) || null;
      if (caption) {
        const scan = scanForLeaksV2(caption);
        if (!scan.clean) {
          return NextResponse.json({ error: leakWarning(scan.leaks) }, { status: 400 });
        }
      }
      update.caption = caption;
    }
    if (Object.keys(update).length === 0) {
      return NextResponse.json({ error: 'Nothing to save' }, { status: 400 });
    }
    const svc = serviceDb();
    const { error } = await svc
      .from('vault_items')
      .update(update)
      .eq('id', body.id)
      .eq('owner_id', user.id);
    if (error) throw error;
    return NextResponse.json({ ok: true });
  } catch (e) {
    console.error('[vault PATCH]', e);
    return NextResponse.json({ error: 'Could not save that' }, { status: 500 });
  }
}

export async function DELETE(req: NextRequest) {
  try {
    const supabase = createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) {
      return NextResponse.json({ error: 'Sign in required' }, { status: 401 });
    }
    const id = req.nextUrl.searchParams.get('id');
    const confirm = req.nextUrl.searchParams.get('confirm') === '1';
    if (!id) {
      return NextResponse.json({ error: 'id required' }, { status: 400 });
    }
    const svc = serviceDb();
    const { data: row } = await svc
      .from('vault_items')
      .select('id, owner_id, storage_path, bucket')
      .eq('id', id)
      .maybeSingle();
    if (!row) {
      return NextResponse.json({ error: 'Item not found' }, { status: 404 });
    }
    const item = row as { id: string; owner_id: string; storage_path: string; bucket: string };
    if (item.owner_id !== user.id) {
      return NextResponse.json(
        { error: 'You can only delete your own items' },
        { status: 403 }
      );
    }

    // The confirm gate: an item inside a published pay to view
    // post is media members already paid to open.
    if (!confirm) {
      const { data: uses } = await svc
        .from('post_media')
        .select('post_id, posts!inner(status, access)')
        .eq('vault_item_id', id);
      const inLivePpv = ((uses ?? []) as unknown as {
        posts: { status: string; access: string };
      }[]).some((u) => u.posts.status === 'published' && u.posts.access === 'ppv');
      if (inLivePpv) {
        return NextResponse.json(
          { error: 'needs_confirm', needsConfirm: true },
          { status: 409 }
        );
      }
    }

    const { error } = await svc.from('vault_items').delete().eq('id', id);
    if (error) throw error;
    await svc.storage.from(item.bucket).remove([item.storage_path]).catch(() => {});
    return NextResponse.json({ ok: true });
  } catch (e) {
    console.error('[vault DELETE]', e);
    return NextResponse.json({ error: 'Could not delete that item' }, { status: 500 });
  }
}
