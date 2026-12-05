import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { serviceDb } from '@/lib/supabase/service';
import {
  lagosDayStartUtc,
  lagosWeekKey,
  lagosWeekDateStrings,
  addDaysToDateString,
} from '@/lib/time/lagos';

/**
 * GET /api/live/fans-board?hostId=
 * The Top fans this week board for one club (Phase 3, item 3.7):
 * fan points earned inside this Companion's club during the
 * current Lagos week. Gift points count from gift_transactions
 * (1 point per coin, the send_live_gift rule); watch and comment
 * points count from each fan's daily_missions record. A fan
 * whose week is entirely anonymous gifts never shows a name:
 * anonymous patronage stays masked here exactly as it does on
 * the gift boards. Reaching club level 10 is the fans board
 * perk (item 3.4): level 10 fans carry the gold marker.
 */

const FAN_CAP = 200;

interface BoardEntry {
  userId: string;
  name: string;
  avatar: string | null;
  points: number;
  level: number;
}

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

    const service = serviceDb();
    const weekKey = lagosWeekKey();
    const weekStart = lagosDayStartUtc(weekKey).toISOString();
    const weekEnd = lagosDayStartUtc(
      addDaysToDateString(weekKey, 7)
    ).toISOString();
    const dates = new Set(lagosWeekDateStrings(weekKey));

    const [{ data: txs }, { data: fanRows }] = await Promise.all([
      service
        .from('gift_transactions')
        .select('sender_id, coin_cost, anonymous')
        .eq('host_id', hostId)
        .gte('created_at', weekStart)
        .lt('created_at', weekEnd)
        .limit(20000),
      service
        .from('fan_points')
        .select('user_id, level, daily_missions')
        .eq('host_id', hostId)
        .order('points', { ascending: false })
        .limit(FAN_CAP),
    ]);

    // Points per fan: named gifts by name; mission points always
    // belong to a named fan (watching and commenting are public
    // acts in the room). Anonymous-only gifters are skipped.
    const totals = new Map<string, number>();
    const namedGifters = new Set<string>();
    for (const t of (txs ?? []) as {
      sender_id: string;
      coin_cost: number;
      anonymous?: boolean | null;
    }[]) {
      if (t.anonymous) continue;
      namedGifters.add(t.sender_id);
      totals.set(t.sender_id, (totals.get(t.sender_id) ?? 0) + t.coin_cost);
    }
    const levels = new Map<string, number>();
    for (const r of (fanRows ?? []) as {
      user_id: string;
      level: number;
      daily_missions: Record<string, unknown> | null;
    }[]) {
      levels.set(r.user_id, r.level ?? 1);
      const missions = r.daily_missions ?? {};
      let missionPoints = 0;
      for (const [key, value] of Object.entries(missions)) {
        if (typeof value !== 'number') continue;
        const m = /^(watch|comments)_(\d{4}-\d{2}-\d{2})$/.exec(key);
        if (m && dates.has(m[2])) missionPoints += value;
      }
      if (missionPoints > 0) {
        totals.set(r.user_id, (totals.get(r.user_id) ?? 0) + missionPoints);
      }
    }

    const ranked = [...totals.entries()]
      .filter(([id, pts]) => pts > 0 && (namedGifters.has(id) || levels.has(id)))
      .sort((a, b) => b[1] - a[1])
      .slice(0, 10);
    if (ranked.length === 0) {
      return NextResponse.json({ fans: [] as BoardEntry[] });
    }

    const ids = ranked.map(([id]) => id);
    const { data: profs } = await service
      .from('profiles')
      .select('id, display_name, avatar_url')
      .in('id', ids);
    const byId = new Map(
      ((profs ?? []) as {
        id: string;
        display_name: string | null;
        avatar_url: string | null;
      }[]).map((p) => [p.id, p])
    );
    const fans: BoardEntry[] = ranked.map(([id, points]) => ({
      userId: id,
      name: byId.get(id)?.display_name ?? 'Someone',
      avatar: byId.get(id)?.avatar_url ?? null,
      points,
      level: levels.get(id) ?? 1,
    }));
    return NextResponse.json(
      { fans },
      { headers: { 'Cache-Control': 'private, max-age=30' } }
    );
  } catch (e) {
    console.error('[live/fans-board]', e);
    return NextResponse.json({ error: 'Could not load the fans board' }, { status: 500 });
  }
}
