import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { serviceDb } from '@/lib/supabase/service';
import {
  fanProgressForPoints,
  readFanLevelThresholds,
} from '@/lib/live/fanLevels';
import { weeklyTaskProgress } from '@/lib/live/weeklyTasks';
import { lagosDateString, lagosWeekKey } from '@/lib/time/lagos';

/**
 * GET /api/live/fan?hostId=
 * The caller's own fan standing with one host, for the in-room
 * Fan Club sheet: points and ladder progress from their own
 * fan_points row (read with the USER client, so RLS keeps it to
 * their row), today's three missions, their fan club standing
 * (member since, or not a member), the club's own name and badge
 * colour, the daily check-in streak, and this week's three
 * rotating weekly tasks (Phase 3, items 3.1, 3.2, 3.5).
 *
 * The ladder follows the shared club rule: thresholds come from
 * platform_settings, and membership alone no longer sets the
 * level. Mission state lives in the row's daily_missions jsonb,
 * keyed '<kind>_YYYY-MM-DD' in UTC, the same keys awardFanPoints
 * and the webhook write: 'watch' counts points (1 per full 2
 * minutes watched, so 10 minutes is 5 points), 'comments' counts
 * comment points, and 'heart_me' is the stamp the gift route
 * writes when the fan sends a Heart Me.
 */

const WATCH_MISSION_POINTS = 5; // 10 minutes at 1 point per 2 minutes

export async function GET(req: NextRequest) {
  try {
    const supabase = createClient();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) {
      return NextResponse.json({ error: 'Sign in required' }, { status: 401 });
    }

    const hostId = req.nextUrl.searchParams.get('hostId');
    if (!hostId) {
      return NextResponse.json({ error: 'hostId required' }, { status: 400 });
    }

    const { data: row } = await supabase
      .from('fan_points')
      .select('points, daily_missions')
      .eq('host_id', hostId)
      .eq('user_id', user.id)
      .maybeSingle();

    // Membership is read with the service client after auth: the
    // effective rule matches /api/subscriptions (active, grace,
    // or cancelled with the paid period still running).
    const service = serviceDb();
    const { data: subs } = await service
      .from('subscriptions')
      .select('status, current_period_end, created_at')
      .eq('subscriber_id', user.id)
      .eq('provider_id', hostId)
      .order('created_at', { ascending: true })
      .limit(10);
    const nowMs = Date.now();
    const effective = (subs ?? []).filter(
      (s: { status: string; current_period_end: string }) =>
        s.status === 'active' ||
        s.status === 'grace' ||
        (s.status === 'cancelled' &&
          new Date(s.current_period_end).getTime() > nowMs)
    );
    const isMember = effective.length > 0;
    const memberSince = isMember
      ? (effective[0] as { created_at: string }).created_at
      : null;

    const points =
      (row as { points?: number } | null)?.points ?? 0;
    const missions =
      (row as { daily_missions?: Record<string, unknown> } | null)
        ?.daily_missions ?? {};
    const today = new Date().toISOString().slice(0, 10);
    const countFor = (kind: string): number => {
      const v = missions[`${kind}_${today}`];
      return typeof v === 'number' ? v : 0;
    };
    const watchPoints = countFor('watch');
    const comments = countFor('comments');

    const thresholds = await readFanLevelThresholds(service);
    const progress = fanProgressForPoints(points, thresholds);

    // Club identity, streak, and weekly tasks (Phase 3). All
    // best-effort reads beside the core standing: a failure in
    // any of them leaves the rest of the sheet intact.
    const [{ data: clubProfile }, { data: streakRow }, weekly] =
      await Promise.all([
        service
          .from('profiles')
          .select('club_name, club_badge_color')
          .eq('id', hostId)
          .maybeSingle(),
        service
          .from('fan_streaks')
          .select('current_streak, longest_streak, last_checkin_date, freeze_used_week')
          .eq('host_id', hostId)
          .eq('user_id', user.id)
          .maybeSingle(),
        weeklyTaskProgress(service, hostId, user.id, missions),
      ]);
    const todayLagos = lagosDateString();
    const streak = {
      current:
        (streakRow?.current_streak as number | undefined) ?? 0,
      longest:
        (streakRow?.longest_streak as number | undefined) ?? 0,
      checkedInToday:
        (streakRow?.last_checkin_date as string | null) === todayLagos,
      freezeAvailable:
        (streakRow?.freeze_used_week as string | null) !== lagosWeekKey(),
    };

    return NextResponse.json({
      points,
      level: progress.level,
      progress: {
        floor: progress.floor,
        nextAt: progress.nextAt,
        toNext: progress.toNext,
      },
      missions: {
        watch: {
          pointsToday: watchPoints,
          minutes: Math.min(10, watchPoints * 2),
          done: watchPoints >= WATCH_MISSION_POINTS,
        },
        heartMe: { done: countFor('heart_me') > 0 },
        comment: { countToday: comments, done: comments >= 1 },
      },
      member: { isMember, since: memberSince },
      club: {
        name: (clubProfile?.club_name as string | null) ?? null,
        badgeColor:
          (clubProfile?.club_badge_color as string | null) ?? null,
      },
      streak,
      weeklyTasks: weekly.tasks,
    });
  } catch (e) {
    console.error('[live/fan]', e);
    return NextResponse.json({ error: 'Could not load fan standing' }, { status: 500 });
  }
}
