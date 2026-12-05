import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { serviceDb } from '@/lib/supabase/service';
import { rankGifters, sessionLeaders, type GiftTxRow } from '@/lib/live/leaders';
import { rankingsWindowStart } from '@/lib/time/lagos';

/**
 * GET /api/live/rankings
 * Gift rankings beyond the current room, all summed from
 * gift_transactions on the coin_cost column (the burst total;
 * quantity is already multiplied in, so the sums tie to the
 * ledger rows exactly).
 *
 * ?scope=session&sessionId=  this live's top gifters, the same
 *                            aggregation as /api/live/leaders.
 * ?scope=today               since the start of the Lagos day.
 * ?scope=week                the last 7 Lagos days including today.
 * ?scope=month               since the start of the Lagos month.
 * ?scope=all                 no window: every gift on record.
 * Day, week, and month windows anchor to Africa/Lagos (Phase 3,
 * item 3.7), so a board rolls over at Lagos midnight, not UTC's.
 * Windowed scopes return two lists: gifters (top gifters for one
 * host, when ?hostId= is given) and companions (the Companions
 * who received the most gift coins platform-wide, each with her
 * live session id when she is live now, for the Watch button).
 *
 * Anonymous gifters are masked by the shared aggregation in
 * lib/live/leaders, exactly as the session board masks them.
 * Auth required; reads run on the service client because
 * gift_transactions is parties-only since migration 093.
 */

const ROW_CAP = 20000;

interface RankedCompanion {
  userId: string;
  name: string;
  avatar: string | null;
  username: string | null;
  coins: number;
  liveSessionId: string | null;
}

type WindowScope = 'today' | 'week' | 'month' | 'all';

export async function GET(req: NextRequest) {
  try {
    const supabase = createClient();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) {
      return NextResponse.json({ error: 'Sign in required' }, { status: 401 });
    }

    const params = req.nextUrl.searchParams;
    const scope = params.get('scope') ?? 'today';
    const service = serviceDb();

    if (scope === 'session') {
      const sessionId = params.get('sessionId');
      if (!sessionId) {
        return NextResponse.json({ error: 'sessionId required' }, { status: 400 });
      }
      const gifters = await sessionLeaders(service, sessionId);
      return NextResponse.json(
        { scope, gifters },
        { headers: { 'Cache-Control': 'private, max-age=2' } }
      );
    }

    if (
      scope !== 'today' &&
      scope !== 'week' &&
      scope !== 'month' &&
      scope !== 'all'
    ) {
      return NextResponse.json({ error: 'Unknown scope' }, { status: 400 });
    }
    const since = rankingsWindowStart(scope as WindowScope);
    const hostId = params.get('hostId');

    // Top gifters for one host in the window (only when a host
    // is named: the audience sheet always names the room's host).
    let gifters: Awaited<ReturnType<typeof rankGifters>> = [];
    if (hostId) {
      let giftQuery = service
        .from('gift_transactions')
        .select('sender_id, coin_cost, anonymous')
        .eq('host_id', hostId)
        .order('created_at', { ascending: false })
        .limit(ROW_CAP);
      if (since) giftQuery = giftQuery.gte('created_at', since);
      const { data: txs, error } = await giftQuery;
      if (error) throw error;
      gifters = await rankGifters(service, (txs ?? []) as GiftTxRow[]);
    }

    // Top Companions platform-wide: gift coins received, summed
    // per host, then profiles and who is live right now.
    let hostQuery = service
      .from('gift_transactions')
      .select('host_id, coin_cost')
      .order('created_at', { ascending: false })
      .limit(ROW_CAP);
    if (since) hostQuery = hostQuery.gte('created_at', since);
    const { data: hostTxs, error: hostErr } = await hostQuery;
    if (hostErr) throw hostErr;
    const hostTotals = new Map<string, number>();
    for (const t of (hostTxs ?? []) as { host_id: string; coin_cost: number }[]) {
      hostTotals.set(t.host_id, (hostTotals.get(t.host_id) ?? 0) + t.coin_cost);
    }
    const topHosts = [...hostTotals.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 10);

    let companions: RankedCompanion[] = [];
    if (topHosts.length > 0) {
      const ids = topHosts.map(([id]) => id);
      const [{ data: profs }, { data: liveRows }] = await Promise.all([
        service
          .from('profiles')
          .select('id, display_name, avatar_url, username')
          .in('id', ids),
        service
          .from('live_sessions')
          .select('id, provider_id')
          .eq('status', 'live')
          .in('provider_id', ids),
      ]);
      const profileById = new Map(
        (
          (profs ?? []) as {
            id: string;
            display_name: string | null;
            avatar_url: string | null;
            username: string | null;
          }[]
        ).map((p) => [p.id, p])
      );
      const liveByHost = new Map(
        ((liveRows ?? []) as { id: string; provider_id: string }[]).map((r) => [
          r.provider_id,
          r.id,
        ])
      );
      companions = topHosts.map(([id, coins]) => {
        const p = profileById.get(id);
        return {
          userId: id,
          name: p?.display_name ?? 'Companion',
          avatar: p?.avatar_url ?? null,
          username: p?.username ?? null,
          coins,
          liveSessionId: liveByHost.get(id) ?? null,
        };
      });
    }

    return NextResponse.json(
      { scope, gifters, companions },
      { headers: { 'Cache-Control': 'private, max-age=15' } }
    );
  } catch (e) {
    console.error('[live/rankings]', e);
    return NextResponse.json({ error: 'Could not load rankings' }, { status: 500 });
  }
}
