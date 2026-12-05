import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { serviceDb } from '@/lib/supabase/service';
import { scanForLeaksV2, leakWarning } from '@/lib/moderation/contactCheck';
import { requireAdult, ageRequiredResponse } from '@/lib/auth/adult';
import { shapePosts, type PostRow } from '@/lib/content/posts';

/**
 * One post (Phase 4).
 *
 * GET:    the post shaped for the viewer (locked posts carry the
 *         blurred preview and counts only).
 * PATCH:  the owner edits the caption (scanned), the access, the
 *         price or the lowest tier, resubmits a draft or a
 *         rejected post for review, schedules it, or removes it.
 *         Any edit to a live or reviewed post sends it back
 *         through review, the same bar as private snaps.
 * DELETE: the owner deletes the post and its media rows.
 */

const POST_COLS =
  'id, provider_id, caption, access, ppv_price_coins, tier_min, status, review_status, reject_reason, scheduled_for, published_at, created_at';

async function loadPost(id: string) {
  const svc = serviceDb();
  const { data } = await svc
    .from('posts')
    .select(POST_COLS)
    .eq('id', id)
    .maybeSingle();
  return { svc, post: (data as PostRow | null) ?? null };
}

export async function GET(
  req: NextRequest,
  { params }: { params: { id: string } }
) {
  try {
    const supabase = createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();
    const { svc, post } = await loadPost(params.id);
    if (!post) {
      return NextResponse.json({ error: 'Post not found' }, { status: 404 });
    }
    const isOwner = !!user && user.id === post.provider_id;
    if (post.status !== 'published' && !isOwner) {
      return NextResponse.json({ error: 'Post not found' }, { status: 404 });
    }
    const shaped = await shapePosts(svc, [post], user?.id ?? null);
    const adult = user ? await requireAdult(user.id) : false;
    if (!adult && shaped[0]) {
      for (const m of shaped[0].media) {
        m.url = null;
        m.blurUrl = null;
      }
    }
    return NextResponse.json({ post: shaped[0] ?? null });
  } catch (e) {
    console.error('[posts/[id] GET]', e);
    return NextResponse.json({ error: 'Could not load the post' }, { status: 500 });
  }
}

export async function PATCH(
  req: NextRequest,
  { params }: { params: { id: string } }
) {
  try {
    const supabase = createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) {
      return NextResponse.json({ error: 'Sign in required' }, { status: 401 });
    }
    const { svc, post } = await loadPost(params.id);
    if (!post) {
      return NextResponse.json({ error: 'Post not found' }, { status: 404 });
    }
    if (post.provider_id !== user.id) {
      return NextResponse.json(
        { error: 'You can only edit your own posts' },
        { status: 403 }
      );
    }

    const body = (await req.json().catch(() => null)) as {
      caption?: unknown;
      access?: unknown;
      ppvPriceCoins?: unknown;
      tierMin?: unknown;
      scheduledFor?: unknown;
      action?: unknown;
    } | null;

    if (body?.action === 'remove') {
      const { error } = await svc
        .from('posts')
        .update({ status: 'removed' })
        .eq('id', post.id);
      if (error) throw error;
      return NextResponse.json({ ok: true, status: 'removed' });
    }

    const update: Record<string, unknown> = {};
    let touched = false;

    if (typeof body?.caption === 'string') {
      const caption = body.caption.trim().slice(0, 1000) || null;
      if (caption) {
        const scan = scanForLeaksV2(caption);
        if (!scan.clean) {
          return NextResponse.json(
            { error: leakWarning(scan.leaks) },
            { status: 400 }
          );
        }
      }
      update.caption = caption;
      touched = true;
    }
    if (body?.access === 'free' || body?.access === 'subscribers' || body?.access === 'ppv') {
      update.access = body.access;
      touched = true;
    }
    if (typeof body?.ppvPriceCoins === 'number' && body.ppvPriceCoins > 0) {
      update.ppv_price_coins = Math.round(body.ppvPriceCoins);
      touched = true;
    }
    if (typeof body?.tierMin === 'number' && body.tierMin >= 1 && body.tierMin <= 3) {
      update.tier_min = Math.round(body.tierMin);
      touched = true;
    }

    let scheduledFor: string | null | undefined;
    if (typeof body?.scheduledFor === 'string') {
      const when = new Date(body.scheduledFor);
      if (!Number.isNaN(when.getTime()) && when.getTime() > Date.now()) {
        scheduledFor = when.toISOString();
      }
    } else if (body?.scheduledFor === null) {
      scheduledFor = null;
    }

    if (scheduledFor !== undefined) {
      update.scheduled_for = scheduledFor;
      touched = true;
    }

    if (!touched && body?.action !== 'submit') {
      return NextResponse.json({ error: 'Nothing to save' }, { status: 400 });
    }

    // Any real edit, and any explicit resubmit, goes back through
    // review. A post with a future schedule waits as scheduled;
    // everything else waits as pending_review.
    const nextStatus =
      (scheduledFor ?? post.scheduled_for) &&
      new Date((scheduledFor ?? post.scheduled_for) as string).getTime() > Date.now()
        ? 'scheduled'
        : 'pending_review';
    update.status = nextStatus;
    update.review_status = 'pending';
    update.reject_reason = null;
    update.updated_at = new Date().toISOString();

    const { data, error } = await svc
      .from('posts')
      .update(update)
      .eq('id', post.id)
      .select(POST_COLS)
      .single();
    if (error) throw error;
    const shaped = await shapePosts(svc, [data as PostRow], user.id);
    return NextResponse.json({ ok: true, post: shaped[0] ?? null });
  } catch (e) {
    console.error('[posts/[id] PATCH]', e);
    return NextResponse.json({ error: 'Could not save the post' }, { status: 500 });
  }
}

export async function DELETE(
  req: NextRequest,
  { params }: { params: { id: string } }
) {
  try {
    const supabase = createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) {
      return NextResponse.json({ error: 'Sign in required' }, { status: 401 });
    }
    const { svc, post } = await loadPost(params.id);
    if (!post) {
      return NextResponse.json({ error: 'Post not found' }, { status: 404 });
    }
    if (post.provider_id !== user.id) {
      return NextResponse.json(
        { error: 'You can only delete your own posts' },
        { status: 403 }
      );
    }
    // Media rows cascade. The vault items themselves stay in the
    // vault; only the post and its use of them go.
    const { error } = await svc.from('posts').delete().eq('id', post.id);
    if (error) throw error;
    return NextResponse.json({ ok: true });
  } catch (e) {
    console.error('[posts/[id] DELETE]', e);
    return NextResponse.json({ error: 'Could not delete the post' }, { status: 500 });
  }
}
