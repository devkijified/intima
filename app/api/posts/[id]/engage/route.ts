import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { serviceDb } from '@/lib/supabase/service';
import { scanForLeaksV2 } from '@/lib/moderation/contactCheck';
import { requireAdult, ageRequiredResponse } from '@/lib/auth/adult';
import { canOpenPost, type PostRow } from '@/lib/content/posts';
import { POST_COPY } from '@/lib/content/copy';
import { notifyUsers } from '@/lib/push-server';

/**
 * Post engagement (Phase 4): unlock, likes, and comments.
 *
 * GET:  comments for one post. A locked post answers counts only,
 *       never comment bodies. The owner also sees hidden comments
 *       on her own post.
 * POST { action }:
 *   unlock:        the unlock_post function charges once and the
 *                  post stays open (402 when the coins fall short).
 *   like / unlike: a like row per member, counted live.
 *   comment:       scanned text; a member the Companion blocked
 *                  from commenting is refused.
 *   hide_comment:  the owner hides a comment on her post.
 *   block_commenter: the owner blocks the comment's author from
 *                  commenting on any of her posts.
 *   report_comment: any signed-in member reports a comment; the
 *                  report lands in post_comment_reports for the
 *                  admin team.
 */

const POST_COLS =
  'id, provider_id, caption, access, ppv_price_coins, tier_min, status, review_status, reject_reason, scheduled_for, published_at, created_at';

async function loadPost(svc: ReturnType<typeof serviceDb>, id: string) {
  const { data } = await svc
    .from('posts')
    .select(POST_COLS)
    .eq('id', id)
    .maybeSingle();
  return (data as PostRow | null) ?? null;
}

interface CommentRow {
  id: string;
  author_id: string;
  body: string;
  status: string;
  created_at: string;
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
    if (!user) {
      return NextResponse.json({ error: 'Sign in required' }, { status: 401 });
    }
    const svc = serviceDb();
    const post = await loadPost(svc, params.id);
    if (!post || post.status !== 'published') {
      return NextResponse.json({ error: 'Post not found' }, { status: 404 });
    }
    const isOwner = user.id === post.provider_id;
    const open = await canOpenPost(svc, post, user.id);
    const { count } = await svc
      .from('post_comments')
      .select('id', { count: 'exact', head: true })
      .eq('post_id', post.id)
      .eq('status', 'visible');
    if (!open && !isOwner) {
      // Counts only: a locked post never leaks its comments.
      return NextResponse.json({ locked: true, commentCount: count ?? 0, comments: [] });
    }

    let query = svc
      .from('post_comments')
      .select('id, author_id, body, status, created_at')
      .eq('post_id', post.id)
      .order('created_at', { ascending: true })
      .limit(200);
    if (!isOwner) query = query.eq('status', 'visible');
    const { data, error } = await query;
    if (error) throw error;
    const rows = (data ?? []) as CommentRow[];

    const authorIds = Array.from(new Set(rows.map((r) => r.author_id)));
    const names = new Map<string, string>();
    if (authorIds.length > 0) {
      const { data: profiles } = await svc
        .from('profiles')
        .select('id, display_name')
        .in('id', authorIds);
      for (const p of (profiles ?? []) as { id: string; display_name: string | null }[]) {
        names.set(p.id, p.display_name ?? 'Member');
      }
    }

    return NextResponse.json({
      locked: false,
      commentCount: count ?? 0,
      comments: rows.map((r) => ({
        id: r.id,
        authorId: r.author_id,
        authorName: names.get(r.author_id) ?? 'Member',
        body: r.body,
        status: r.status,
        createdAt: r.created_at,
        mine: r.author_id === user.id,
      })),
    });
  } catch (e) {
    console.error('[posts engage GET]', e);
    return NextResponse.json({ error: 'Could not load comments' }, { status: 500 });
  }
}

export async function POST(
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
    if (!(await requireAdult(user.id))) return ageRequiredResponse();

    const svc = serviceDb();
    const post = await loadPost(svc, params.id);
    if (!post || post.status !== 'published') {
      return NextResponse.json({ error: 'Post not found' }, { status: 404 });
    }
    const isOwner = user.id === post.provider_id;

    const body = (await req.json().catch(() => null)) as {
      action?: unknown;
      body?: unknown;
      commentId?: unknown;
      reason?: unknown;
    } | null;
    const action = body?.action;

    if (action === 'unlock') {
      if (isOwner) {
        return NextResponse.json({ ok: true, result: 'already_unlocked' });
      }
      // unlock_post reads auth.uid() itself; call it on the
      // caller's own client so the function sees the member.
      const { data, error } = await supabase.rpc('unlock_post', {
        p_post: post.id,
      });
      if (error) {
        if (/insufficient_balance/.test(error.message)) {
          return NextResponse.json({ error: 'Not enough coins' }, { status: 402 });
        }
        if (/not_locked/.test(error.message)) {
          return NextResponse.json(
            { error: 'This post is not a paid post.' },
            { status: 400 }
          );
        }
        throw error;
      }
      return NextResponse.json({ ok: true, result: data as string });
    }

    if (action === 'like' || action === 'unlike') {
      if (action === 'like') {
        const { error } = await svc
          .from('post_likes')
          .upsert(
            { post_id: post.id, user_id: user.id },
            { onConflict: 'post_id,user_id', ignoreDuplicates: true }
          );
        if (error) throw error;
      } else {
        const { error } = await svc
          .from('post_likes')
          .delete()
          .eq('post_id', post.id)
          .eq('user_id', user.id);
        if (error) throw error;
      }
      const { count } = await svc
        .from('post_likes')
        .select('post_id', { count: 'exact', head: true })
        .eq('post_id', post.id);
      return NextResponse.json({ ok: true, likeCount: count ?? 0, liked: action === 'like' });
    }

    if (action === 'comment') {
      const open = await canOpenPost(svc, post, user.id);
      if (!open && !isOwner) {
        return NextResponse.json(
          { error: POST_COPY.commentNotAllowed },
          { status: 403 }
        );
      }
      const { data: blockedRow } = await svc
        .from('post_comment_blocks')
        .select('member_id')
        .eq('provider_id', post.provider_id)
        .eq('member_id', user.id)
        .maybeSingle();
      if (blockedRow) {
        return NextResponse.json(
          { error: POST_COPY.commentNotAllowed },
          { status: 403 }
        );
      }
      const text =
        typeof body?.body === 'string' ? body.body.trim().slice(0, 500) : '';
      if (!text) {
        return NextResponse.json({ error: 'Write a comment first.' }, { status: 400 });
      }
      const scan = scanForLeaksV2(text);
      if (!scan.clean) {
        return NextResponse.json(
          { error: POST_COPY.commentBlocked },
          { status: 400 }
        );
      }
      const { data: row, error } = await svc
        .from('post_comments')
        .insert({ post_id: post.id, author_id: user.id, body: text })
        .select('id, author_id, body, status, created_at')
        .single();
      if (error) throw error;
      if (!isOwner) {
        await notifyUsers({
          userIds: [post.provider_id],
          type: 'system',
          title: 'New comment on your post',
          body: 'A member commented on one of your posts.',
          link: `/companion/${post.provider_id}`,
        }).catch(() => {});
      }
      const r = row as CommentRow;
      return NextResponse.json({
        ok: true,
        comment: {
          id: r.id,
          authorId: r.author_id,
          authorName: 'You',
          body: r.body,
          status: r.status,
          createdAt: r.created_at,
          mine: true,
        },
      });
    }

    if (action === 'hide_comment' || action === 'block_commenter') {
      if (!isOwner) {
        return NextResponse.json(
          { error: 'Only the post owner can do that.' },
          { status: 403 }
        );
      }
      const commentId = typeof body?.commentId === 'string' ? body.commentId : '';
      const { data: comment } = await svc
        .from('post_comments')
        .select('id, author_id, post_id')
        .eq('id', commentId)
        .maybeSingle();
      if (!comment || (comment as { post_id: string }).post_id !== post.id) {
        return NextResponse.json({ error: 'Comment not found' }, { status: 404 });
      }
      if (action === 'hide_comment') {
        const { error } = await svc
          .from('post_comments')
          .update({ status: 'hidden' })
          .eq('id', commentId);
        if (error) throw error;
        return NextResponse.json({ ok: true, hidden: true });
      }
      const authorId = (comment as { author_id: string }).author_id;
      const { error } = await svc
        .from('post_comment_blocks')
        .upsert(
          { provider_id: post.provider_id, member_id: authorId },
          { onConflict: 'provider_id,member_id', ignoreDuplicates: true }
        );
      if (error) throw error;
      return NextResponse.json({ ok: true, blocked: true });
    }

    if (action === 'report_comment') {
      const commentId = typeof body?.commentId === 'string' ? body.commentId : '';
      const { data: comment } = await svc
        .from('post_comments')
        .select('id, post_id')
        .eq('id', commentId)
        .maybeSingle();
      if (!comment || (comment as { post_id: string }).post_id !== post.id) {
        return NextResponse.json({ error: 'Comment not found' }, { status: 404 });
      }
      const reason =
        typeof body?.reason === 'string' ? body.reason.trim().slice(0, 300) : null;
      const { error } = await svc.from('post_comment_reports').insert({
        comment_id: commentId,
        reporter_id: user.id,
        reason,
      });
      if (error) throw error;
      // Standards Phase 5: comment reports also land in the one
      // content_reports queue, so the admin content page sees
      // posts, vault items, stories and comments together. The
      // Phase 4 table stays as the detailed record.
      await svc.from('content_reports').insert({
        reporter_id: user.id,
        target_type: 'comment',
        target_id: commentId,
        provider_id: post.provider_id,
        reason: 'other',
        details: reason,
      });
      return NextResponse.json({ ok: true, reported: true });
    }

    return NextResponse.json({ error: 'Unknown action' }, { status: 400 });
  } catch (e) {
    console.error('[posts engage POST]', e);
    return NextResponse.json({ error: 'That did not work. Please try again.' }, { status: 500 });
  }
}
