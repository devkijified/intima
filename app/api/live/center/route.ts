import { NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { serviceDb } from '@/lib/supabase/service';
import { sessionMoney, companionWeekRank, type SessionRow } from '@/lib/live/summary';
import { shapeHostSettings } from '@/lib/live/hostSettings';
import { normalizeModPerms, type ModPerms } from '@/lib/live/modPerms';

/**
 * GET /api/live/center
 * Everything the Live Center renders, in one read: her past
 * lives with the same per-session money the summary route
 * computes (lib/live/summary sessionMoney, shared so the two
 * surfaces cannot drift), her week ranking, her scheduled
 * lives, her moderators and bans, her standing settings, and
 * her private show standing.
 *
 * Companions only. Reads run on the service client after the
 * role check: gift_transactions, live_bans and the ledger are
 * not readable across accounts under RLS, and every row here
 * is scoped to the caller before it leaves the server.
 */

const HOST_ROLES = ['model', 'admin', 'super_admin'];
const PAST_CAP = 20;

interface ProfileLite {
  display_name: string | null;
  avatar_url: string | null;
}

export async function GET() {
  try {
    const supabase = createClient();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) {
      return NextResponse.json({ error: 'Sign in required' }, { status: 401 });
    }
    const { data: profile } = await supabase
      .from('profiles')
      .select('role, private_shows_enabled, private_show_rate_coins')
      .eq('id', user.id)
      .maybeSingle();
    if (!HOST_ROLES.includes(profile?.role ?? '')) {
      return NextResponse.json({ error: 'Only companions have a Live Center' }, { status: 403 });
    }

    const service = serviceDb();
    const hostId = user.id;

    const [pastRes, scheduledRes, anySessionRes, liveRes, modsRes, bansRes, settingsRes, weekRank] =
      await Promise.all([
        service
          .from('live_sessions')
          .select('id, provider_id, title, status, started_at, ended_at, peak_viewers, like_count')
          .eq('provider_id', hostId)
          .eq('status', 'ended')
          .order('started_at', { ascending: false })
          .limit(PAST_CAP),
        service
          .from('live_sessions')
          .select('id, title, scheduled_for, access_mode, ticket_coins')
          .eq('provider_id', hostId)
          .eq('status', 'scheduled')
          .gte('scheduled_for', new Date(Date.now() - 60 * 60 * 1000).toISOString())
          .order('scheduled_for', { ascending: true })
          .limit(20),
        service
          .from('live_sessions')
          .select('id')
          .eq('provider_id', hostId)
          .order('started_at', { ascending: false })
          .limit(1),
        service
          .from('live_sessions')
          .select('id')
          .eq('provider_id', hostId)
          .eq('status', 'live')
          .limit(1),
        service
          .from('live_moderators')
          .select('user_id, perms, created_at')
          .eq('host_id', hostId)
          .order('created_at', { ascending: true }),
        service
          .from('live_bans')
          .select('id, user_id, scope, session_id, reason, created_at')
          .eq('host_id', hostId)
          .order('created_at', { ascending: false })
          .limit(100),
        service
          .from('live_host_settings')
          .select('goal_presets, guest_policy_default, replay_mode, replay_coins')
          .eq('host_id', hostId)
          .maybeSingle(),
        companionWeekRank(service, hostId),
      ]);

    const pastRows = (pastRes.data ?? []) as SessionRow[];
    const pastLives = await Promise.all(
      pastRows.map(async (s) => {
        const money = await sessionMoney(service, s.id, hostId);
        return {
          id: s.id,
          title: s.title,
          startedAt: s.started_at,
          endedAt: s.ended_at,
          durationSeconds:
            s.ended_at
              ? Math.max(
                  0,
                  Math.round(
                    (new Date(s.ended_at).getTime() - new Date(s.started_at).getTime()) / 1000
                  )
                )
              : null,
          peakViewers: s.peak_viewers ?? 0,
          giftCount: money.giftCount,
          grossCoins: money.grossCoins,
          hostNetCoins: money.hostNetCoins,
        };
      })
    );

    // Names and avatars for the moderator and ban lists, one read.
    const peopleIds = [
      ...new Set([
        ...((modsRes.data ?? []) as { user_id: string }[]).map((m) => m.user_id),
        ...((bansRes.data ?? []) as { user_id: string }[]).map((b) => b.user_id),
      ]),
    ];
    const people = new Map<string, ProfileLite>();
    if (peopleIds.length > 0) {
      const { data: profs } = await service
        .from('profiles')
        .select('id, display_name, avatar_url')
        .in('id', peopleIds);
      for (const p of (profs ?? []) as ({ id: string } & ProfileLite)[]) {
        people.set(p.id, { display_name: p.display_name, avatar_url: p.avatar_url });
      }
    }

    const moderators = ((modsRes.data ?? []) as {
      user_id: string;
      perms: unknown;
      created_at: string;
    }[]).map((m) => ({
      userId: m.user_id,
      name: people.get(m.user_id)?.display_name ?? 'Companion',
      avatar: people.get(m.user_id)?.avatar_url ?? null,
      perms: normalizeModPerms(m.perms) as ModPerms,
      appointedAt: m.created_at,
    }));

    const bans = ((bansRes.data ?? []) as {
      id: string;
      user_id: string;
      scope: string;
      session_id: string | null;
      reason: string | null;
      created_at: string;
    }[]).map((b) => ({
      id: b.id,
      userId: b.user_id,
      name: people.get(b.user_id)?.display_name ?? 'Companion',
      avatar: people.get(b.user_id)?.avatar_url ?? null,
      scope: b.scope === 'all' ? ('all' as const) : ('session' as const),
      sessionId: b.session_id,
      reason: b.reason,
      createdAt: b.created_at,
    }));

    return NextResponse.json({
      // A session of hers for the moderate route's host check:
      // unban and remove_mod ride that route, which keys its
      // host proof off any one of her sessions.
      hostSessionId:
        ((anySessionRes.data ?? []) as { id: string }[])[0]?.id ?? null,
      currentLiveSessionId:
        ((liveRes.data ?? []) as { id: string }[])[0]?.id ?? null,
      pastLives,
      weekRank,
      scheduled: ((scheduledRes.data ?? []) as {
        id: string;
        title: string;
        scheduled_for: string;
        access_mode: string;
        ticket_coins: number | null;
      }[]).map((s) => ({
        id: s.id,
        title: s.title,
        scheduledFor: s.scheduled_for,
        accessMode: s.access_mode,
        ticketCoins: s.ticket_coins ?? 0,
      })),
      moderators,
      bans,
      settings: shapeHostSettings(settingsRes.data),
      privateShows: {
        enabled: profile?.private_shows_enabled === true,
        rateCoins: profile?.private_show_rate_coins ?? null,
      },
    });
  } catch (e) {
    console.error('[live/center]', e);
    return NextResponse.json({ error: 'Could not load your Live Center' }, { status: 500 });
  }
}
