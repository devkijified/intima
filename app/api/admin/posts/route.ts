import { NextRequest, NextResponse } from 'next/server';
import { createClient as createServiceClient } from '@supabase/supabase-js';
import { createClient } from '@/lib/supabase/server';
import { notifyUsers } from '@/lib/push-server';
import { POST_COPY } from '@/lib/content/copy';

/**
 * Admin human review for paid posts (Phase 4), the same queue
 * discipline as private snaps (migration 050): every post starts
 * review_status 'pending' and nothing publishes until a human
 * approves it here.
 *
 * GET:  the pending queue, oldest first, with creator names, the
 *       post's access and price, and signed preview URLs for the
 *       media (service role, 1 hour).
 * POST: { postId, decision: 'approved' | 'rejected', reason? }
 *       Approved: a post waiting as pending_review publishes at
 *       once; a scheduled post stays scheduled and the publish
 *       cron puts it out at its time. Rejected: the post returns
 *       to draft with the reason stored for the Companion.
 */

const SIGNED_URL_TTL_SECONDS = 3600;

async function requireAdmin() {
  const supabase = createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return null;
  const { data: profile } = await supabase
    .from('profiles')
    .select('role')
    .eq('id', user.id)
    .maybeSingle();
  return profile && ['admin', 'super_admin'].includes(profile.role) ? user : null;
}

function svc() {
  return createServiceClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!
  );
}

export async function GET() {
  try {
    const admin = await requireAdmin();
    if (!admin) {
      return NextResponse.json({ error: 'Admin only' }, { status: 403 });
    }
    const service = svc();
    const { data: posts, error } = await service
      .from('posts')
      .select('id, provider_id, caption, access, ppv_price_coins, tier_min, status, scheduled_for, created_at, features_another_person')
      .eq('review_status', 'pending')
      .in('status', ['pending_review', 'scheduled'])
      .order('created_at', { ascending: true })
      .limit(100);
    if (error) throw error;
    const rows = (posts ?? []) as {
      id: string; provider_id: string; caption: string | null;
      access: string; ppv_price_coins: number | null; tier_min: number;
      status: string; scheduled_for: string | null; created_at: string;
      features_another_person: boolean;
    }[];

    const providerIds = Array.from(new Set(rows.map((r) => r.provider_id)));
    const names = new Map<string, { name: string | null; username: string | null }>();
    if (providerIds.length > 0) {
      const { data: profiles } = await service
        .from('profiles')
        .select('id, display_name, username')
        .in('id', providerIds);
      for (const p of (profiles ?? []) as { id: string; display_name: string | null; username: string | null }[]) {
        names.set(p.id, { name: p.display_name, username: p.username });
      }
    }

    const { data: mediaRows } = await service
      .from('post_media')
      .select('post_id, storage_path, bucket, media_type, position')
      .in('post_id', rows.map((r) => r.id))
      .order('position', { ascending: true });
    const mediaByPost = new Map<string, { storage_path: string; bucket: string; media_type: string }[]>();
    for (const m of (mediaRows ?? []) as { post_id: string; storage_path: string; bucket: string; media_type: string }[]) {
      const list = mediaByPost.get(m.post_id) ?? [];
      list.push(m);
      mediaByPost.set(m.post_id, list);
    }
    // Sign per bucket in one call each.
    const byBucket = new Map<string, string[]>();
    for (const list of Array.from(mediaByPost.values())) {
      for (const m of list) {
        const arr = byBucket.get(m.bucket) ?? [];
        arr.push(m.storage_path);
        byBucket.set(m.bucket, arr);
      }
    }
    const urlByPath = new Map<string, string>();
    for (const [bucket, paths] of Array.from(byBucket.entries())) {
      const { data: signed } = await service.storage
        .from(bucket)
        .createSignedUrls(paths, SIGNED_URL_TTL_SECONDS);
      for (const s of signed ?? []) {
        if (s.path && s.signedUrl && !s.error) urlByPath.set(s.path, s.signedUrl);
      }
    }

    return NextResponse.json({
      posts: rows.map((r) => ({
        id: r.id,
        providerId: r.provider_id,
        providerName: names.get(r.provider_id)?.name ?? null,
        providerUsername: names.get(r.provider_id)?.username ?? null,
        caption: r.caption,
        access: r.access,
        ppvPriceCoins: r.ppv_price_coins,
        tierMin: r.tier_min,
        status: r.status,
        scheduledFor: r.scheduled_for,
        createdAt: r.created_at,
        featuresAnotherPerson: r.features_another_person === true,
        media: (mediaByPost.get(r.id) ?? []).map((m) => ({
          mediaType: m.media_type,
          url: urlByPath.get(m.storage_path) ?? null,
        })),
      })),
    });
  } catch (e) {
    console.error('[admin/posts GET]', e);
    return NextResponse.json({ error: 'Could not load the review queue' }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  try {
    const admin = await requireAdmin();
    if (!admin) {
      return NextResponse.json({ error: 'Admin only' }, { status: 403 });
    }
    const body = (await req.json().catch(() => null)) as {
      postId?: unknown;
      decision?: unknown;
      reason?: unknown;
    } | null;
    const postId = body?.postId;
    const decision = body?.decision;
    if (typeof postId !== 'string' || (decision !== 'approved' && decision !== 'rejected')) {
      return NextResponse.json({ error: 'postId and a decision are required' }, { status: 400 });
    }
    const service = svc();
    const { data: post } = await service
      .from('posts')
      .select('id, provider_id, status, review_status, features_another_person')
      .eq('id', postId)
      .maybeSingle();
    if (!post) {
      return NextResponse.json({ error: 'Post not found' }, { status: 404 });
    }
    const row = post as {
      id: string; provider_id: string; status: string; review_status: string;
      features_another_person: boolean;
    };
    if (row.review_status !== 'pending') {
      return NextResponse.json({ error: 'This post has already been reviewed.' }, { status: 409 });
    }

    // Standards Phase 5: a post flagged as featuring another
    // person cannot be approved for publishing until every named
    // performer holds an approved consent record.
    if (decision === 'approved' && row.features_another_person) {
      const { data: ready } = await service.rpc('content_performers_ready', {
        p_target_type: 'post',
        p_target_id: postId,
      });
      if (ready !== true) {
        return NextResponse.json(
          {
            error:
              'This post is flagged as featuring another person, and not every named performer has an approved consent record yet. Review the consent queue first.',
            code: 'performers_not_ready',
          },
          { status: 409 }
        );
      }
    }

    const nowIso = new Date().toISOString();
    if (decision === 'approved') {
      const publishNow = row.status === 'pending_review';
      const { error } = await service
        .from('posts')
        .update({
          review_status: 'approved',
          reviewed_by: admin.id,
          reviewed_at: nowIso,
          reject_reason: null,
          ...(publishNow
            ? { status: 'published', published_at: nowIso }
            : {}),
          updated_at: nowIso,
        })
        .eq('id', postId);
      if (error) throw error;
      if (publishNow) {
        await notifyUsers({
          userIds: [row.provider_id],
          type: 'post_published',
          title: POST_COPY.approvedTitle,
          body: POST_COPY.approvedBody,
          link: `/companion/${row.provider_id}`,
        }).catch(() => {});
      }
      return NextResponse.json({ ok: true, published: publishNow });
    }

    const reason =
      typeof body?.reason === 'string' ? body.reason.trim().slice(0, 300) : null;
    const { error } = await service
      .from('posts')
      .update({
        review_status: 'rejected',
        reviewed_by: admin.id,
        reviewed_at: nowIso,
        reject_reason: reason,
        status: 'draft',
        updated_at: nowIso,
      })
      .eq('id', postId);
    if (error) throw error;
    await notifyUsers({
      userIds: [row.provider_id],
      type: 'post_review',
      title: POST_COPY.rejectedTitle,
      body: POST_COPY.rejectedBody,
      link: `/companion/${row.provider_id}`,
    }).catch(() => {});
    return NextResponse.json({ ok: true, published: false });
  } catch (e) {
    console.error('[admin/posts POST]', e);
    return NextResponse.json({ error: 'Could not record that decision' }, { status: 500 });
  }
}
