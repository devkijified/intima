import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { createClient as createServiceClient } from '@supabase/supabase-js';

/**
 * GET /api/subscriptions/subscribers?provider_id=
 * The user ids with an effective subscription to that provider:
 * status 'active', in renewal 'grace' (Phase 3), or 'cancelled'
 * with current_period_end still in the future. Used to render
 * fan badges in live chat and threads. The response also carries
 * each member's club level from fan_points, computed by the
 * shared club rule, for the level 5 gold perks.
 */
export async function GET(req: NextRequest) {
  try {
    const supabase = createClient();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) {
      return NextResponse.json({ error: 'Sign in required' }, { status: 401 });
    }
    const providerId = req.nextUrl.searchParams.get('provider_id');
    if (!providerId) {
      return NextResponse.json({ error: 'provider_id required' }, { status: 400 });
    }

    const svc = createServiceClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.SUPABASE_SERVICE_ROLE_KEY!
    );
    const { data: rows } = await svc
      .from('subscriptions')
      .select('subscriber_id, status, current_period_end')
      .eq('provider_id', providerId)
      .in('status', ['active', 'cancelled', 'grace']);

    // The subscriber list of a Companion is membership data, not
    // a public roster: only the Companion herself and her own
    // current members may read it. Anyone else gets a refusal,
    // and the badge surfaces that call this route treat a
    // refusal as best effort and carry on without badges.
    if (providerId !== user.id) {
      const mine = ((rows ?? []) as { subscriber_id: string; status: string; current_period_end: string }[]).some(
        (r) =>
          r.subscriber_id === user.id &&
          (r.status === 'active' ||
            r.status === 'grace' ||
            (r.status === 'cancelled' &&
              new Date(r.current_period_end).getTime() > Date.now()))
      );
      if (!mine) {
        return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
      }
    }

    const now = Date.now();
    const ids = new Set<string>();
    for (const r of rows ?? []) {
      if (
        r.status === 'active' ||
        r.status === 'grace' ||
        (r.status === 'cancelled' && new Date(r.current_period_end).getTime() > now)
      ) {
        ids.add(r.subscriber_id as string);
      }
    }

    // Club levels for the members, from fan_points (the shared
    // club rule writes the level column on every award).
    const fanLevels: Record<string, number> = {};
    if (ids.size > 0) {
      const { data: fanRows } = await svc
        .from('fan_points')
        .select('user_id, level')
        .eq('host_id', providerId)
        .in('user_id', [...ids]);
      for (const r of (fanRows ?? []) as { user_id: string; level: number }[]) {
        fanLevels[r.user_id] = r.level ?? 1;
      }
    }
    return NextResponse.json({ subscriberIds: [...ids], fanLevels });
  } catch (e) {
    console.error('[subscriptions/subscribers]', e);
    return NextResponse.json({ error: 'Could not load subscribers' }, { status: 500 });
  }
}
