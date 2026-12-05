import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { serviceDb } from '@/lib/supabase/service';
import { requireAdult, ageRequiredResponse } from '@/lib/auth/adult';
import { CHAT_COPY } from '@/lib/content/copy';

const BUCKET = 'story-media';
const SIGNED_URL_TTL_SECONDS = 60;

/**
 * GET /api/stories/media?storyId=
 * The only door to story media stored in the private
 * story-media bucket. The check repeats the stories read
 * policy on the server: the story must be unexpired, and a
 * subscribers-only story additionally needs the owner or an
 * effective subscription (active, or cancelled with the paid
 * period still running), plus the adult check. Only then is a
 * signed URL minted, with a 60 second TTL.
 *
 * Stories whose media still lives at an outside URL keep
 * working: a public one returns its URL, a locked one returns
 * it only after the same checks pass.
 */
export async function GET(req: NextRequest) {
  const storyId = req.nextUrl.searchParams.get('storyId');
  if (!storyId) {
    return NextResponse.json({ error: CHAT_COPY.storyUnavailable }, { status: 400 });
  }

  const svc = serviceDb();
  const { data: story } = await svc
    .from('stories')
    .select('id, provider_id, media_url, is_subscribers_only, expires_at')
    .eq('id', storyId)
    .maybeSingle();
  if (!story) {
    return NextResponse.json({ error: CHAT_COPY.storyUnavailable }, { status: 404 });
  }
  const row = story as {
    id: string;
    provider_id: string;
    media_url: string;
    is_subscribers_only: boolean;
    expires_at: string;
  };
  if (new Date(row.expires_at).getTime() <= Date.now()) {
    return NextResponse.json({ error: CHAT_COPY.storyExpired }, { status: 410 });
  }

  if (row.is_subscribers_only) {
    const supabase = createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) {
      return NextResponse.json({ error: CHAT_COPY.storyLocked }, { status: 403 });
    }
    if (user.id !== row.provider_id) {
      const { data: subs } = await svc
        .from('subscriptions')
        .select('status, current_period_end')
        .eq('subscriber_id', user.id)
        .eq('provider_id', row.provider_id);
      const nowMs = Date.now();
      const effective = (subs ?? []).some(
        (s: { status: string; current_period_end: string }) =>
          s.status === 'active' ||
          (s.status === 'cancelled' &&
            new Date(s.current_period_end).getTime() > nowMs),
      );
      if (!effective) {
        return NextResponse.json({ error: CHAT_COPY.storyLocked }, { status: 403 });
      }
    }
    if (!(await requireAdult(user.id))) return ageRequiredResponse();
  }

  const media = row.media_url ?? '';
  if (media.startsWith('http://') || media.startsWith('https://')) {
    return NextResponse.json({ url: media });
  }

  const { data: signed, error } = await svc.storage
    .from(BUCKET)
    .createSignedUrl(media, SIGNED_URL_TTL_SECONDS);
  if (error || !signed?.signedUrl) {
    return NextResponse.json({ error: CHAT_COPY.storyUnavailable }, { status: 404 });
  }
  return NextResponse.json({ url: signed.signedUrl });
}
