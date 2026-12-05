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
 */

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
  return NextResponse.json({ ok: true });
}
