import { NextRequest, NextResponse } from 'next/server';
import { withCronRun } from '@/lib/cron/runs';
import { createClient as createServiceClient } from '@supabase/supabase-js';
import { notifyUsers } from '@/lib/push-server';
import { POST_COPY } from '@/lib/content/copy';

/**
 * /api/cron/posts
 * The scheduled posts sweep (Phase 4). A pg_cron job (migration
 * 115) posts here every 5 minutes. Each run looks at posts still
 * marked scheduled whose time has come:
 *
 *   review approved: the post publishes now, and the Companion
 *     is told with the post_published type.
 *   review not approved: the post moves to pending_review so it
 *     sits in the admin queue in its own right, and the
 *     Companion is told with the post_review type. Once a human
 *     approves it, the admin route publishes it at once (its
 *     scheduled time has already passed).
 *
 * Auth: Bearer CRON_SECRET or the platform_settings
 * reminder_cron_secret, same as the other cron routes.
 */

async function run() {
  const svc = createServiceClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!
  );
  const nowIso = new Date().toISOString();

  const { data, error } = await svc
    .from('posts')
    .select('id, provider_id, review_status, scheduled_for, features_another_person')
    .eq('status', 'scheduled')
    .lte('scheduled_for', nowIso)
    .order('scheduled_for', { ascending: true })
    .limit(100);
  if (error) throw error;
  const due = (data ?? []) as {
    id: string;
    provider_id: string;
    review_status: string;
    scheduled_for: string;
    features_another_person: boolean;
  }[];

  let published = 0;
  let sentToReview = 0;
  let waitingOnConsent = 0;
  for (const post of due) {
    if (post.review_status === 'approved') {
      // Standards Phase 5: a flagged post whose performers are
      // not all approved stays scheduled and waits; it publishes
      // on a later run once the consent records clear.
      if (post.features_another_person) {
        const { data: ready } = await svc.rpc('content_performers_ready', {
          p_target_type: 'post',
          p_target_id: post.id,
        });
        if (ready !== true) {
          waitingOnConsent += 1;
          continue;
        }
      }
      const { error: updErr } = await svc
        .from('posts')
        .update({ status: 'published', published_at: nowIso, updated_at: nowIso })
        .eq('id', post.id)
        .eq('status', 'scheduled');
      if (updErr) continue;
      await notifyUsers({
        userIds: [post.provider_id],
        type: 'post_published',
        title: POST_COPY.publishedTitle,
        body: POST_COPY.publishedBody,
        link: `/companion/${post.provider_id}`,
      }).catch(() => {});
      published += 1;
    } else if (post.review_status === 'pending') {
      const { error: updErr } = await svc
        .from('posts')
        .update({ status: 'pending_review', updated_at: nowIso })
        .eq('id', post.id)
        .eq('status', 'scheduled');
      if (updErr) continue;
      await notifyUsers({
        userIds: [post.provider_id],
        type: 'post_review',
        title: POST_COPY.reviewNeededTitle,
        body: POST_COPY.reviewNeededBody,
        link: `/companion/${post.provider_id}`,
      }).catch(() => {});
      sentToReview += 1;
    }
    // A rejected scheduled post was already returned to draft by
    // the admin route; nothing here should be rejected and still
    // scheduled, but if one is, it is left alone.
  }

  return NextResponse.json({ ok: true, published, sentToReview, waitingOnConsent });
}

async function authorized(req: NextRequest): Promise<boolean> {
  const auth = req.headers.get('authorization');
  if (!auth || !auth.startsWith('Bearer ')) return false;
  const token = auth.slice('Bearer '.length);
  if (process.env.CRON_SECRET && token === process.env.CRON_SECRET) return true;
  try {
    const svc = createServiceClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.SUPABASE_SERVICE_ROLE_KEY!
    );
    const { data } = await svc
      .from('platform_settings')
      .select('value')
      .eq('key', 'reminder_cron_secret')
      .maybeSingle();
    const stored = (data as { value?: unknown } | null)?.value;
    return typeof stored === 'string' && stored.length >= 16 && token === stored;
  } catch {
    return false;
  }
}

async function handle(req: NextRequest) {
  if (!(await authorized(req))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  }
  try {
    return await run();
  } catch (e) {
    console.error('[cron/posts]', e);
    return NextResponse.json({ error: 'Posts sweep failed' }, { status: 500 });
  }
}

// Cron health: every run is recorded in cron_runs (migration 112).
export const GET = (req: NextRequest) =>
  withCronRun('posts', req, () => handle(req));
export const POST = (req: NextRequest) =>
  withCronRun('posts', req, () => handle(req));
