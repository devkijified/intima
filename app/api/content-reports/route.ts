import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { createClient as createServiceClient } from '@supabase/supabase-js';
import { scanForLeaksV2 } from '@/lib/moderation/contactCheck';

/**
 * POST /api/content-reports (Standards Phase 5)
 *
 * The one report path for content: posts, vault items, stories
 * and comments. Used by the in-app report actions (signed in) and
 * by the public /takedown page (signed out, with a contact email
 * instead of an account). Reports land in content_reports for the
 * admin content queue. Member-typed fields run the leak scan, and
 * the free-text fields are capped short: a report is a pointer
 * for the review team, not a message channel.
 *
 * Public hardening (owner decision, 2026-12-06): anonymous
 * filings carry a per IP rate limit (5 per hour, 20 per day,
 * counted in the rate_limits table, migration 118) and, when the
 * Turnstile keys are set, a Cloudflare Turnstile check. Signed
 * in members skip both: their reports are already accountable
 * through reporter_id. With no Turnstile keys set (local and
 * preview deploys) the check is skipped entirely.
 */

const RATE_BUCKET = 'content_reports';
const RATE_PER_HOUR = 5;
const RATE_PER_DAY = 20;

function clientIp(req: NextRequest): string {
  const forwardedFor = req.headers.get('x-forwarded-for');
  return (
    forwardedFor?.split(',')[0]?.trim() ||
    req.headers.get('x-real-ip')?.trim() ||
    'unknown'
  );
}

type ServiceClient = ReturnType<typeof service>;

/** Count this IP's accepted anonymous filings inside both windows. */
async function anonymousReportCounts(
  svc: ServiceClient,
  ip: string
): Promise<{ hour: number; day: number }> {
  const now = Date.now();
  const hourAgo = new Date(now - 60 * 60 * 1000).toISOString();
  const dayAgo = new Date(now - 24 * 60 * 60 * 1000).toISOString();
  const { count: day } = await svc
    .from('rate_limits')
    .select('id', { count: 'exact', head: true })
    .eq('bucket', RATE_BUCKET)
    .eq('identity', ip)
    .gte('created_at', dayAgo);
  const { count: hour } = await svc
    .from('rate_limits')
    .select('id', { count: 'exact', head: true })
    .eq('bucket', RATE_BUCKET)
    .eq('identity', ip)
    .gte('created_at', hourAgo);
  return { hour: hour ?? 0, day: day ?? 0 };
}

/** Record one accepted anonymous filing and prune stale rows. */
async function recordAnonymousReport(svc: ServiceClient, ip: string): Promise<void> {
  await svc.from('rate_limits').insert({ bucket: RATE_BUCKET, identity: ip });
  const stale = new Date(Date.now() - 25 * 60 * 60 * 1000).toISOString();
  await svc
    .from('rate_limits')
    .delete()
    .eq('bucket', RATE_BUCKET)
    .eq('identity', ip)
    .lt('created_at', stale);
}

/**
 * Verify a Turnstile token with Cloudflare. Returns true when
 * verification is not configured (no secret key), so deploys
 * without keys keep working; when the secret exists, a missing
 * or failed token is false.
 */
async function turnstileOk(token: unknown, ip: string): Promise<boolean> {
  const secret = process.env.TURNSTILE_SECRET_KEY;
  if (!secret) return true;
  if (typeof token !== 'string' || !token) return false;
  try {
    const form = new URLSearchParams();
    form.set('secret', secret);
    form.set('response', token);
    if (ip && ip !== 'unknown') form.set('remoteip', ip);
    const res = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: form.toString(),
    });
    if (!res.ok) return false;
    const j = (await res.json()) as { success?: boolean };
    return j.success === true;
  } catch {
    return false;
  }
}

const TARGET_TYPES = ['post', 'vault_item', 'story', 'comment'] as const;
type TargetType = (typeof TARGET_TYPES)[number];

const REASONS = [
  'posted_without_permission',
  'underage',
  'harassment',
  'contact_or_solicitation',
  'violence_or_self_harm',
  'spam',
  'other',
] as const;

function service() {
  return createServiceClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!
  );
}

const TARGET_TABLE: Record<TargetType, { table: string; ownerColumn: string }> = {
  post: { table: 'posts', ownerColumn: 'provider_id' },
  vault_item: { table: 'vault_items', ownerColumn: 'owner_id' },
  story: { table: 'stories', ownerColumn: 'provider_id' },
  comment: { table: 'post_comments', ownerColumn: 'author_id' },
};

export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => null);
  if (!body) {
    return NextResponse.json({ error: 'Invalid request' }, { status: 400 });
  }
  const targetType = body.targetType as TargetType;
  const targetId = typeof body.targetId === 'string' ? body.targetId : '';
  const targetRef =
    typeof body.targetRef === 'string' ? body.targetRef.trim().slice(0, 500) : '';
  const reason = typeof body.reason === 'string' ? body.reason : '';
  const details = typeof body.details === 'string' ? body.details.trim().slice(0, 1000) : '';
  const contactEmail =
    typeof body.contactEmail === 'string' ? body.contactEmail.trim().slice(0, 200) : '';
  if (!TARGET_TYPES.includes(targetType) || (!targetId && !targetRef)) {
    return NextResponse.json(
      { error: 'Tell us which content you are reporting.' },
      { status: 400 }
    );
  }
  if (!REASONS.includes(reason as (typeof REASONS)[number])) {
    return NextResponse.json(
      { error: 'Pick the reason that fits best.' },
      { status: 400 }
    );
  }
  for (const text of [details, contactEmail, targetRef]) {
    if (text) {
      const scan = scanForLeaksV2(text);
      if (!scan.clean) {
        return NextResponse.json(
          {
            error:
              'That text cannot be used. Please remove any contact details and try again.',
            code: 'scan_blocked',
          },
          { status: 400 }
        );
      }
    }
  }

  const supabase = createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  const svc = service();
  const ip = clientIp(req);
  if (!user) {
    // Anonymous (public takedown) filings: rate limit first,
    // then the Turnstile check when it is configured.
    const counts = await anonymousReportCounts(svc, ip);
    if (counts.hour >= RATE_PER_HOUR || counts.day >= RATE_PER_DAY) {
      return NextResponse.json(
        {
          error:
            'You have sent a lot of reports in a short time. Please wait a while and try again.',
          code: 'rate_limited',
        },
        { status: 429 }
      );
    }
    if (!(await turnstileOk(body.turnstileToken, ip))) {
      return NextResponse.json(
        {
          error: 'Please complete the quick check that you are a person, then send again.',
          code: 'turnstile_failed',
        },
        { status: 400 }
      );
    }
  }
  // Resolve the content owner so the admin queue can act without
  // a second lookup. A missing target is still recorded: the
  // report itself is the evidence pointer.
  const target = TARGET_TABLE[targetType];
  let providerId: string | null = null;
  if (targetId) {
    const { data: row } = await svc
      .from(target.table)
      .select(target.ownerColumn)
      .eq('id', targetId)
      .maybeSingle();
    if (row) {
      providerId = (row as unknown as Record<string, string | null>)[target.ownerColumn] ?? null;
    }
    if (targetType === 'comment' && row) {
      // A comment report also names the post's owner: she moderates
      // her own comment section. The comment row carries post_id.
      const { data: commentRow } = await svc
        .from('post_comments')
        .select('post_id')
        .eq('id', targetId)
        .maybeSingle();
      if (commentRow?.post_id) {
        const { data: postRow } = await svc
          .from('posts')
          .select('provider_id')
          .eq('id', commentRow.post_id)
          .maybeSingle();
        if (postRow?.provider_id) providerId = postRow.provider_id as string;
      }
    }
  }
  if (!providerId && targetRef) {
    // Public takedown reports often name the Companion by the
    // pasted profile link or username: resolve her so the queue
    // can group the report.
    const match = targetRef.match(/companion\/([A-Za-z0-9_]+)/);
    const username = (match?.[1] ?? targetRef).trim().toLowerCase();
    if (/^[a-z0-9_]{3,40}$/.test(username)) {
      const { data: prof } = await svc
        .from('profiles')
        .select('id')
        .eq('username', username)
        .maybeSingle();
      if (prof) providerId = prof.id as string;
    }
  }

  const { error } = await svc.from('content_reports').insert({
    reporter_id: user?.id ?? null,
    target_type: targetType,
    target_id: targetId || null,
    target_ref: targetRef || null,
    provider_id: providerId,
    reason,
    details: details || null,
    contact_email: contactEmail || null,
  });
  if (error) {
    console.error('content report insert failed', error.message);
    return NextResponse.json(
      { error: 'Your report could not be sent. Please try again.' },
      { status: 500 }
    );
  }
  if (!user) {
    // Count the filing against the anonymous rate limit. Best
    // effort: a counter write must not fail a report that landed.
    try {
      await recordAnonymousReport(svc, ip);
    } catch {
      // The report is filed; only the counter missed this one.
    }
  }
  return NextResponse.json({ ok: true });
}
