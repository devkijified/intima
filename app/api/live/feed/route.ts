import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { serviceDb } from '@/lib/supabase/service';
import { decayedScore } from '@/lib/live/affinity';

/**
 * GET /api/live/feed?cursor=&around=
 * The ranked live-room feed the LivePager swipes through.
 *
 * Ranking, in order: featured or actively boosted companions
 * first (boosts is the paid placement table from migration 027;
 * a boost whose window is running counts here), then rooms in a
 * live PK match, then the per-viewer ranking of Phase 2 (item
 * 2.2): affinity * 0.6 + freshness * 0.2 + viewers * 0.2, with
 * a 15 percent explore slot interleaved so new Companions get
 * seen. Affinity is the caller's stored score for the host
 * (live_affinity, migration 113), decayed at read with a 14 day
 * half life; a host the caller marked "not interested" drops out
 * of this section entirely. Only rooms the caller may at least look at
 * are listed: bans (live_bans, migration 092) and per-session
 * moderation blocks (stream_moderation action 'block') hide a
 * room entirely, while gated rooms (fans, ticket, paid) appear
 * as locked posters the caller can buy or join into from the
 * room page itself.
 *
 * Access kind and the locked flag mirror the token route and
 * lib/live/access exactly: a caller who has not confirmed 18
 * or over server side (profiles.age_confirmed_at, Phase 4.2)
 * holds no key at all, so every room but her own reads locked
 * and the pager never warms a preview for her. With that key
 * held: fans admits the host, an accepted
 * co-host, an appointed moderator, or an effective subscriber;
 * a ticketed room admits the host, a co-host, a moderator, a
 * ticket holder, or a subscriber when the host set fans_free
 * (a null fans_free counts as on); any other room admits the
 * host, a co-host, a subscriber, a ticket holder, anyone when
 * the session is public or free, or an active connection
 * holder.
 *
 * ?cursor= is an opaque offset into the ranked list. ?around=
 * returns the window that contains that session (deep links),
 * positioned a few rooms before it so swiping up and down both
 * have somewhere to go.
 */

const PAGE_SIZE = 20;
/** Ranking happens in code, so the candidate set is capped. */
const FETCH_CAP = 300;

type AccessKind = 'open' | 'ticket' | 'fans' | 'paid';

interface SessionRow {
  id: string;
  provider_id: string;
  title: string;
  is_public: boolean;
  price_ngn: number;
  access_mode: string | null;
  ticket_coins: number | null;
  fans_free: boolean | null;
  viewer_count: number;
  like_count: number | string;
  featured: boolean;
  teaser_url: string | null;
  created_at: string;
}

function encodeCursor(offset: number): string {
  return Buffer.from(String(offset), 'utf8').toString('base64url');
}

function decodeCursor(raw: string | null): number {
  if (!raw) return 0;
  try {
    const n = Number.parseInt(Buffer.from(raw, 'base64url').toString('utf8'), 10);
    return Number.isFinite(n) && n > 0 ? n : 0;
  } catch {
    return 0;
  }
}

export async function GET(req: NextRequest) {
  try {
    const supabase = createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) {
      return NextResponse.json({ error: 'Sign in required' }, { status: 401 });
    }

    const service = serviceDb();
    const around = req.nextUrl.searchParams.get('around');
    const cursorOffset = decodeCursor(req.nextUrl.searchParams.get('cursor'));
    const nowIso = new Date().toISOString();

    const [
      { data: sessionRows },
      { data: battleRows },
      { data: boostRows },
      { data: banRows },
      { data: modBlockRows },
      { data: affinityRows },
    ] = await Promise.all([
      service
        .from('live_sessions')
        .select(
          'id, provider_id, title, is_public, price_ngn, access_mode, ticket_coins, fans_free, viewer_count, like_count, featured, teaser_url, created_at'
        )
        .eq('status', 'live')
        .order('created_at', { ascending: false })
        .limit(FETCH_CAP),
      service
        .from('live_matches')
        .select('session_id')
        .eq('status', 'active')
        .gt('ends_at', nowIso),
      service
        .from('boosts')
        .select('provider_id')
        .lte('starts_at', nowIso)
        .gt('ends_at', nowIso),
      service
        .from('live_bans')
        .select('host_id, scope, session_id')
        .eq('user_id', user.id),
      service
        .from('stream_moderation')
        .select('session_id')
        .eq('user_id', user.id)
        .eq('action', 'block'),
      service
        .from('live_affinity')
        .select('host_id, score, not_interested, updated_at')
        .eq('viewer_id', user.id)
        .limit(1000),
    ]);

    const matchSessions = new Set<string>();
    for (const b of (battleRows ?? []) as { session_id: string }[]) {
      matchSessions.add(b.session_id);
    }
    const boostedHosts = new Set(
      (boostRows ?? []).map((r: { provider_id: string }) => r.provider_id)
    );
    const bannedHosts = new Set<string>();
    const bannedSessions = new Set<string>();
    for (const b of (banRows ?? []) as {
      host_id: string;
      scope: string;
      session_id: string | null;
    }[]) {
      if (b.scope === 'all') bannedHosts.add(b.host_id);
      else if (b.session_id) bannedSessions.add(b.session_id);
    }
    const modBlockedSessions = new Set(
      (modBlockRows ?? []).map((r: { session_id: string }) => r.session_id)
    );

    const visible = ((sessionRows ?? []) as SessionRow[]).filter(
      (s) =>
        !bannedHosts.has(s.provider_id) &&
        !bannedSessions.has(s.id) &&
        !modBlockedSessions.has(s.id)
    );

    // Per-viewer ranking (Phase 2, item 2.2). Paid placement and
    // spotlight (featured or boosted) and live matches keep their
    // places at the front, in that order. Everything else is
    // scored for this caller: affinity (decayed at read, half
    // life 14 days) at 0.6, freshness at 0.2, viewers at 0.2,
    // with a 15 percent explore slot interleaved from the newest
    // rooms so new Companions get seen. A host the caller marked
    // not interested drops out of the scored section.
    const nowMs0 = Date.now();
    const affinityByHost = new Map<
      string,
      { eff: number; notInterested: boolean }
    >();
    for (const row of (affinityRows ?? []) as {
      host_id: string;
      score: number;
      not_interested: boolean;
      updated_at: string;
    }[]) {
      affinityByHost.set(row.host_id, {
        eff: decayedScore(row.score, row.updated_at, nowMs0),
        notInterested: !!row.not_interested,
      });
    }

    const tierOf = (s: SessionRow): number =>
      s.featured || boostedHosts.has(s.provider_id)
        ? 0
        : matchSessions.has(s.id)
          ? 1
          : 2;

    const rankScore = (s: SessionRow): number => {
      const a = affinityByHost.get(s.provider_id);
      const affinity = a
        ? Math.min(Math.max(a.eff, 0), 100) / 100
        : 0;
      const ageMinutes = Math.max(
        0,
        (nowMs0 - new Date(s.created_at).getTime()) / 60_000
      );
      const freshness = 1 / (1 + ageMinutes / 240);
      const viewers =
        Math.log1p(Math.max(0, s.viewer_count)) / Math.log1p(1000);
      return affinity * 0.6 + freshness * 0.2 + Math.min(1, viewers) * 0.2;
    };

    const priority = visible
      .filter((s) => tierOf(s) < 2)
      .sort((a, b) => {
        if (tierOf(a) !== tierOf(b)) return tierOf(a) - tierOf(b);
        if (b.viewer_count !== a.viewer_count) {
          return b.viewer_count - a.viewer_count;
        }
        return b.created_at.localeCompare(a.created_at);
      });

    const scored = visible
      .filter(
        (s) =>
          tierOf(s) === 2 &&
          !affinityByHost.get(s.provider_id)?.notInterested
      )
      .sort(
        (a, b) =>
          rankScore(b) - rankScore(a) ||
          b.created_at.localeCompare(a.created_at)
      );

    // Explore slot: roughly every seventh scored place goes to
    // the newest rooms first, so a fresh Companion's room is seen
    // even before she has earned any affinity with this viewer.
    const explorePool = [...scored].sort((a, b) =>
      b.created_at.localeCompare(a.created_at)
    );
    const usedIds = new Set<string>();
    const interleaved: SessionRow[] = [];
    let exploreIdx = 0;
    scored.forEach((s, i) => {
      if ((i + 1) % 7 === 0) {
        while (
          exploreIdx < explorePool.length &&
          usedIds.has(explorePool[exploreIdx].id)
        ) {
          exploreIdx++;
        }
        if (exploreIdx < explorePool.length) {
          interleaved.push(explorePool[exploreIdx]);
          usedIds.add(explorePool[exploreIdx].id);
          exploreIdx++;
        }
      }
      if (!usedIds.has(s.id)) {
        interleaved.push(s);
        usedIds.add(s.id);
      }
    });

    const ranked = [...priority, ...interleaved];

    // The window: ?around= centres the deep-linked session a few
    // rooms in; otherwise the cursor offset rules.
    let start = cursorOffset;
    if (around) {
      const idx = ranked.findIndex((s) => s.id === around);
      if (idx >= 0) {
        start = Math.max(0, Math.min(idx - 4, ranked.length - PAGE_SIZE));
      }
    }
    if (start > ranked.length) start = Math.max(0, ranked.length - PAGE_SIZE);
    const page = ranked.slice(start, start + PAGE_SIZE);
    const nextCursor =
      start + PAGE_SIZE < ranked.length ? encodeCursor(start + PAGE_SIZE) : null;

    if (page.length === 0) {
      return NextResponse.json({ rooms: [], nextCursor: null });
    }

    // Host display + the caller's keys into just this page's
    // rooms, batched: profiles, effective subscriptions,
    // connections, tickets, co-host and moderator rows.
    const hostIds = [...new Set(page.map((s) => s.provider_id))];
    const pageIds = page.map((s) => s.id);
    const [
      { data: profiles },
      { data: subs },
      { data: conns },
      { data: tickets },
      { data: cohosts },
      { data: mods },
      { data: callerAge },
    ] = await Promise.all([
      service
        .from('profiles')
        .select('id, display_name, full_name, avatar_url')
        .in('id', hostIds),
      service
        .from('subscriptions')
        .select('provider_id, status, current_period_end')
        .eq('subscriber_id', user.id)
        .in('provider_id', hostIds),
      service
        .from('connections')
        .select('provider_id')
        .eq('client_id', user.id)
        .eq('status', 'active')
        .in('provider_id', hostIds),
      service
        .from('live_tickets')
        .select('session_id')
        .eq('user_id', user.id)
        .in('session_id', pageIds),
      service
        .from('live_cohosts')
        .select('session_id')
        .eq('cohost_id', user.id)
        .eq('status', 'accepted')
        .in('session_id', pageIds),
      service
        .from('live_moderators')
        .select('host_id')
        .eq('user_id', user.id)
        .in('host_id', hostIds),
      service
        .from('profiles')
        .select('age_confirmed_at')
        .eq('id', user.id)
        .maybeSingle(),
    ]);

    const profileById = new Map(
      (
        (profiles ?? []) as {
          id: string;
          display_name: string | null;
          full_name: string | null;
          avatar_url: string | null;
        }[]
      ).map((p) => [p.id, p])
    );
    const nowMs = Date.now();
    const subscriberHosts = new Set(
      (
        (subs ?? []) as {
          provider_id: string;
          status: string;
          current_period_end: string;
        }[]
      )
        .filter(
          (s) =>
            s.status === 'active' ||
            (s.status === 'cancelled' &&
              new Date(s.current_period_end).getTime() > nowMs)
        )
        .map((s) => s.provider_id)
    );
    const connectionHosts = new Set(
      (conns ?? []).map((c: { provider_id: string }) => c.provider_id)
    );
    const ticketSessions = new Set(
      (tickets ?? []).map((t: { session_id: string }) => t.session_id)
    );
    const cohostSessions = new Set(
      (cohosts ?? []).map((c: { session_id: string }) => c.session_id)
    );
    const moderatorHosts = new Set(
      (mods ?? []).map((m: { host_id: string }) => m.host_id)
    );

    const rooms = page.map((s) => {
      const profile = profileById.get(s.provider_id);
      const hostName = profile?.display_name || profile?.full_name || 'Companion';
      const hostAvatar = profile?.avatar_url ?? null;
      const ticketCoins = s.ticket_coins ?? 0;
      const access: AccessKind =
        s.access_mode === 'fans'
          ? 'fans'
          : ticketCoins > 0
            ? 'ticket'
            : !s.is_public && (s.price_ngn ?? 0) > 0
              ? 'paid'
              : 'open';
      const isHost = s.provider_id === user.id;
      const isSubscriber = subscriberHosts.has(s.provider_id);
      const ageConfirmed = !!(
        callerAge as { age_confirmed_at?: string | null } | null
      )?.age_confirmed_at;
      const entered =
        isHost ||
        (ageConfirmed &&
          (cohostSessions.has(s.id) ||
            (access === 'fans'
              ? moderatorHosts.has(s.provider_id) || isSubscriber
              : access === 'ticket'
                ? moderatorHosts.has(s.provider_id) ||
                  ticketSessions.has(s.id) ||
                  (s.fans_free !== false && isSubscriber)
                : isSubscriber ||
                  ticketSessions.has(s.id) ||
                  s.is_public ||
                  (s.price_ngn ?? 0) <= 0 ||
                  connectionHosts.has(s.provider_id))));
      return {
        id: s.id,
        title: s.title,
        hostId: s.provider_id,
        hostName,
        hostAvatar,
        viewerCount: s.viewer_count,
        likeCount: Number(s.like_count ?? 0) || 0,
        featured: s.featured,
        access,
        ticketCoins: access === 'ticket' ? ticketCoins : null,
        priceNgn: access === 'paid' ? s.price_ngn : null,
        locked: !entered,
        poster: s.teaser_url || hostAvatar,
        host: isHost,
      };
    });

    return NextResponse.json({ rooms, nextCursor });
  } catch (e) {
    console.error('[live/feed]', e);
    return NextResponse.json({ error: 'Could not load the live feed' }, { status: 500 });
  }
}
