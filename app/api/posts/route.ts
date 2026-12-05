import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { serviceDb } from '@/lib/supabase/service';
import { scanForLeaksV2, leakWarning } from '@/lib/moderation/contactCheck';
import { requireAdult, ageRequiredResponse } from '@/lib/auth/adult';
import { makeBlurDerivative } from '@/lib/content/blur';
import { shapePosts, type PostRow } from '@/lib/content/posts';
import { POST_COPY } from '@/lib/content/copy';

/**
 * Paid posts (Phase 4).
 *
 * GET  /api/posts?provider_id=: the Companion's post feed. Members
 *      see published posts shaped for them (locked posts carry
 *      only the server-made blurred preview and counts). The
 *      owner also sees her drafts, scheduled and in-review posts.
 * POST /api/posts: a Companion creates a post from vault items.
 *      The caption passes the leak scan. Each image gets its
 *      blurred derivative made here on the server, and each video
 *      gets a blurred still frame, so a locked post never ships
 *      its original file. New posts enter the human review queue
 *      (status pending_review, or scheduled when a future Lagos
 *      time is given) and only publish on approval.
 */

const POST_COLS =
  'id, provider_id, caption, access, ppv_price_coins, tier_min, status, review_status, reject_reason, scheduled_for, published_at, created_at, features_another_person';

export async function GET(req: NextRequest) {
  try {
    const providerId = req.nextUrl.searchParams.get('provider_id');
    if (!providerId) {
      return NextResponse.json({ error: 'provider_id required' }, { status: 400 });
    }
    const supabase = createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();

    const svc = serviceDb();
    const isOwner = !!user && user.id === providerId;
    let query = svc
      .from('posts')
      .select(POST_COLS)
      .eq('provider_id', providerId)
      .order('created_at', { ascending: false })
      .limit(60);
    if (!isOwner) query = query.eq('status', 'published');
    const { data, error } = await query;
    if (error) throw error;
    const posts = (data ?? []) as PostRow[];

    // The media of a locked post is still adult content behind a
    // blur; the feed only shapes media URLs for adults. Everyone
    // else gets the post rows with counts and no media URLs.
    const adult = user ? await requireAdult(user.id) : false;
    const shaped = await shapePosts(svc, posts, user?.id ?? null);
    if (!adult) {
      for (const p of shaped) {
        for (const m of p.media) {
          m.url = null;
          m.blurUrl = null;
        }
      }
    }
    return NextResponse.json({ posts: shaped, isOwner });
  } catch (e) {
    console.error('[posts GET]', e);
    return NextResponse.json({ error: 'Could not load posts' }, { status: 500 });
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
    if (!(await requireAdult(user.id))) return ageRequiredResponse();

    const svc = serviceDb();
    const { data: profile } = await svc
      .from('profiles')
      .select('role')
      .eq('id', user.id)
      .maybeSingle();
    if (profile?.role !== 'model') {
      return NextResponse.json(
        { error: 'Only companions can post' },
        { status: 403 }
      );
    }

    const body = (await req.json().catch(() => null)) as {
      itemIds?: unknown;
      caption?: unknown;
      access?: unknown;
      ppvPriceCoins?: unknown;
      tierMin?: unknown;
      scheduledFor?: unknown;
      featuresAnotherPerson?: unknown;
    } | null;

    const itemIds = Array.isArray(body?.itemIds)
      ? (body.itemIds as unknown[]).filter(
          (x): x is string => typeof x === 'string'
        )
      : [];
    if (itemIds.length === 0 || itemIds.length > 10) {
      return NextResponse.json(
        { error: 'Choose between 1 and 10 photos or videos from your vault.' },
        { status: 400 }
      );
    }

    const caption =
      typeof body?.caption === 'string' && body.caption.trim()
        ? body.caption.trim().slice(0, 1000)
        : null;
    if (caption) {
      const scan = scanForLeaksV2(caption);
      if (!scan.clean) {
        return NextResponse.json(
          { error: leakWarning(scan.leaks) },
          { status: 400 }
        );
      }
    }

    const access =
      body?.access === 'free' || body?.access === 'ppv'
        ? body.access
        : 'subscribers';
    let ppvPriceCoins: number | null = null;
    if (access === 'ppv') {
      const raw = body?.ppvPriceCoins;
      if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0) {
        return NextResponse.json(
          { error: 'Set a price in coins for a pay to view post.' },
          { status: 400 }
        );
      }
      ppvPriceCoins = Math.round(raw);
    }
    const tierMinRaw = body?.tierMin;
    const tierMin =
      typeof tierMinRaw === 'number' && tierMinRaw >= 1 && tierMinRaw <= 3
        ? Math.round(tierMinRaw)
        : 1;

    // The schedule arrives as a Lagos wall time the composer
    // built; it must be in the future to count as a schedule.
    let scheduledFor: string | null = null;
    if (typeof body?.scheduledFor === 'string' && body.scheduledFor) {
      const when = new Date(body.scheduledFor);
      if (!Number.isNaN(when.getTime()) && when.getTime() > Date.now()) {
        scheduledFor = when.toISOString();
      }
    }

    // The items must be hers, and approved: pending or rejected
    // vault items cannot anchor a post (the same human review
    // bar as private snaps).
    const { data: items, error: itemErr } = await svc
      .from('vault_items')
      .select('id, storage_path, bucket, kind, duration_seconds, review_status')
      .eq('owner_id', user.id)
      .in('id', itemIds);
    if (itemErr) throw itemErr;
    const itemRows = (items ?? []) as {
      id: string;
      storage_path: string;
      bucket: string;
      kind: 'image' | 'video';
      duration_seconds: number | null;
      review_status: string;
    }[];
    if (itemRows.length !== itemIds.length) {
      return NextResponse.json(
        { error: 'One of those items is not in your vault.' },
        { status: 400 }
      );
    }
    if (itemRows.some((i) => i.review_status !== 'approved')) {
      return NextResponse.json(
        { error: 'Only approved vault items can go into a post. Items still in review need to pass first.' },
        { status: 400 }
      );
    }
    const byId = new Map(itemRows.map((i) => [i.id, i]));

    const featuresAnotherPerson = body?.featuresAnotherPerson === true;

    const { data: post, error: postErr } = await svc
      .from('posts')
      .insert({
        provider_id: user.id,
        caption,
        access,
        ppv_price_coins: ppvPriceCoins,
        tier_min: access === 'subscribers' ? tierMin : 1,
        status: scheduledFor ? 'scheduled' : 'pending_review',
        review_status: 'pending',
        scheduled_for: scheduledFor,
        features_another_person: featuresAnotherPerson,
      })
      .select(POST_COLS)
      .single();
    if (postErr) throw postErr;

    // Media rows, each with its blurred derivative. A derivative
    // that fails to build stores null: the locked tile then shows
    // a plain locked panel, never the original.
    const mediaRows = [];
    for (let idx = 0; idx < itemIds.length; idx++) {
      const item = byId.get(itemIds[idx]);
      if (!item) continue;
      const blurPath = await makeBlurDerivative(svc, {
        bucket: item.bucket,
        ownerId: user.id,
        itemKey: item.id,
        storagePath: item.storage_path,
        mediaType: item.kind,
      });
      mediaRows.push({
        post_id: post.id,
        vault_item_id: item.id,
        storage_path: item.storage_path,
        bucket: item.bucket,
        media_type: item.kind,
        blur_path: blurPath,
        position: idx,
        duration_seconds: item.duration_seconds,
      });
    }
    const { error: mediaErr } = await svc.from('post_media').insert(mediaRows);
    if (mediaErr) {
      await svc.from('posts').delete().eq('id', post.id);
      throw mediaErr;
    }

    const shaped = await shapePosts(svc, [post as PostRow], user.id);
    return NextResponse.json({
      ok: true,
      post: shaped[0] ?? null,
      note: scheduledFor ? POST_COPY.postPendingReview : POST_COPY.postPendingReview,
    });
  } catch (e) {
    console.error('[posts POST]', e);
    return NextResponse.json({ error: 'Could not create the post' }, { status: 500 });
  }
}
