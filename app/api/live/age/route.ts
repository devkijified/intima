import { NextRequest, NextResponse } from 'next/server';
import { createHash } from 'node:crypto';
import { createClient } from '@/lib/supabase/server';
import { serviceDb } from '@/lib/supabase/service';
import { LIVE_COPY } from '@/lib/live/copy';

/**
 * Age assurance for live (Phase 4 wave 1, pack item 4.2).
 *
 * GET: the caller's standing, { confirmed, consented }.
 *   confirmed reads profiles.age_confirmed_at, the stamp
 *   migration 092 added; consented reads profiles.live_consent_at
 *   (migration 098). The room boot reads both: an unconfirmed
 *   viewer never gets a token (the token route refuses with
 *   age_required), and an unconsented member sees the one-time
 *   consent sheet over her first room.
 *
 * POST { dateOfBirth: 'YYYY-MM-DD' }: the one-time confirmation.
 *   The date must put the caller at 18 or over today, computed
 *   against the server date. Under 18 is refused and nothing is
 *   stored, no row, no stamp. On success the declaration is
 *   written to age_confirmations as evidence (declared date of
 *   birth, a SHA-256 hash of the request IP, the user agent)
 *   and profiles.age_confirmed_at is stamped, both through the
 *   service client after the caller's own auth check.
 *
 * POST { consent: true }: stamps profiles.live_consent_at the
 *   first time only, so the stored moment stays the first
 *   acknowledgement.
 */

function ageOn(dateOfBirth: string, today: Date): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateOfBirth);
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const dob = new Date(Date.UTC(year, month - 1, day));
  // Reject rolled-over dates like 2000-02-31.
  if (
    dob.getUTCFullYear() !== year ||
    dob.getUTCMonth() !== month - 1 ||
    dob.getUTCDate() !== day
  ) {
    return null;
  }
  let age = today.getUTCFullYear() - year;
  const monthDiff = today.getUTCMonth() - (month - 1);
  if (monthDiff < 0 || (monthDiff === 0 && today.getUTCDate() < day)) {
    age -= 1;
  }
  return age;
}

export async function GET() {
  const supabase = createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    return NextResponse.json({ error: 'Sign in required' }, { status: 401 });
  }
  const service = serviceDb();
  const { data: profile } = await service
    .from('profiles')
    .select('age_confirmed_at, live_consent_at')
    .eq('id', user.id)
    .maybeSingle();
  const p = profile as {
    age_confirmed_at?: string | null;
    live_consent_at?: string | null;
  } | null;
  return NextResponse.json({
    confirmed: !!p?.age_confirmed_at,
    consented: !!p?.live_consent_at,
  });
}

export async function POST(req: NextRequest) {
  const supabase = createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    return NextResponse.json({ error: 'Sign in required' }, { status: 401 });
  }
  const body = await req.json().catch(() => ({}));
  const service = serviceDb();

  if (body?.consent === true) {
    // First stamp wins: the conditional update leaves an
    // existing live_consent_at untouched.
    await service
      .from('profiles')
      .update({ live_consent_at: new Date().toISOString() })
      .eq('id', user.id)
      .is('live_consent_at', null);
    return NextResponse.json({ ok: true, consented: true });
  }

  const dateOfBirth =
    typeof body?.dateOfBirth === 'string' ? body.dateOfBirth.trim() : '';
  const age = dateOfBirth ? ageOn(dateOfBirth, new Date()) : null;
  if (age === null) {
    return NextResponse.json({ error: LIVE_COPY.ageBadDate }, { status: 400 });
  }
  if (age < 18) {
    // Refused, and nothing is stored: no evidence row, no stamp.
    return NextResponse.json({ error: LIVE_COPY.ageUnder18 }, { status: 400 });
  }

  const forwardedFor = req.headers.get('x-forwarded-for');
  const ip =
    forwardedFor?.split(',')[0]?.trim() || req.headers.get('x-real-ip')?.trim() || '';
  const ipHash = ip
    ? createHash('sha256').update(ip).digest('hex')
    : null;
  const userAgent = req.headers.get('user-agent')?.slice(0, 500) ?? null;

  const { error: insertError } = await service.from('age_confirmations').insert({
    user_id: user.id,
    date_of_birth: dateOfBirth,
    ip_hash: ipHash,
    user_agent: userAgent,
  });
  if (insertError) {
    console.error('[live/age] confirmation insert failed', insertError);
    return NextResponse.json({ error: LIVE_COPY.genericFailure }, { status: 500 });
  }
  const { error: stampError } = await service
    .from('profiles')
    .update({ age_confirmed_at: new Date().toISOString() })
    .eq('id', user.id);
  if (stampError) {
    console.error('[live/age] profile stamp failed', stampError);
    return NextResponse.json({ error: LIVE_COPY.genericFailure }, { status: 500 });
  }
  return NextResponse.json({ ok: true, confirmed: true });
}
