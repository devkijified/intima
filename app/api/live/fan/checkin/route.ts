import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { serviceDb } from '@/lib/supabase/service';
import { awardFanPoints } from '@/lib/live/access';
import { readFanPointSettings } from '@/lib/live/fanLevels';
import {
  addDaysToDateString,
  lagosDateString,
  lagosWeekKey,
} from '@/lib/time/lagos';

/**
 * POST /api/live/fan/checkin { hostId }
 * The daily club check-in (Phase 3, item 3.5). Days are Lagos
 * days. Checking in on consecutive days grows the streak; a gap
 * of exactly one missed day is covered by the week's streak
 * freeze (one per Lagos week) when one is still available, and
 * a longer gap restarts the streak at 1. The check-in awards its
 * points once per day through awardFanPoints (the 'checkin'
 * kind's cap is the check-in value itself, from
 * platform_settings).
 */
export async function POST(req: NextRequest) {
  try {
    const supabase = createClient();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) {
      return NextResponse.json({ error: 'Sign in required' }, { status: 401 });
    }
    const { hostId } = (await req.json().catch(() => ({}))) as {
      hostId?: string;
    };
    if (!hostId) {
      return NextResponse.json({ error: 'hostId required' }, { status: 400 });
    }
    if (hostId === user.id) {
      return NextResponse.json(
        { error: 'You cannot check in to your own club' },
        { status: 400 }
      );
    }

    const service = serviceDb();
    const today = lagosDateString();
    const weekKey = lagosWeekKey();
    const { data: row } = await service
      .from('fan_streaks')
      .select('current_streak, longest_streak, last_checkin_date, freeze_used_week')
      .eq('host_id', hostId)
      .eq('user_id', user.id)
      .maybeSingle();

    const last = (row?.last_checkin_date as string | null) ?? null;
    if (last === today) {
      return NextResponse.json({
        ok: true,
        alreadyCheckedIn: true,
        streak: {
          current: (row?.current_streak as number | undefined) ?? 0,
          longest: (row?.longest_streak as number | undefined) ?? 0,
          checkedInToday: true,
          freezeAvailable:
            (row?.freeze_used_week as string | null) !== weekKey,
          freezeUsedNow: false,
        },
      });
    }

    const yesterday = addDaysToDateString(today, -1);
    const dayBefore = addDaysToDateString(today, -2);
    let current = 1;
    let freezeUsedWeek = (row?.freeze_used_week as string | null) ?? null;
    let freezeUsedNow = false;
    if (last === yesterday) {
      current = ((row?.current_streak as number | undefined) ?? 0) + 1;
    } else if (last === dayBefore && freezeUsedWeek !== weekKey) {
      // One missed day, and this week's freeze is still in hand:
      // the freeze covers the gap and the streak keeps growing.
      current = ((row?.current_streak as number | undefined) ?? 0) + 1;
      freezeUsedWeek = weekKey;
      freezeUsedNow = true;
    }
    const longest = Math.max(
      current,
      (row?.longest_streak as number | undefined) ?? 0
    );

    const { error } = await service.from('fan_streaks').upsert(
      {
        user_id: user.id,
        host_id: hostId,
        current_streak: current,
        longest_streak: longest,
        last_checkin_date: today,
        freeze_used_week: freezeUsedWeek,
        updated_at: new Date().toISOString(),
      },
      { onConflict: 'user_id,host_id' }
    );
    if (error) throw error;

    const settings = await readFanPointSettings(service);
    let awarded = 0;
    try {
      const res = await awardFanPoints(
        service,
        hostId,
        user.id,
        'checkin',
        settings.checkinPoints
      );
      awarded = res.awarded;
    } catch (e) {
      // Points never fail a check-in; the streak already landed.
      console.error('[live/fan/checkin] points failed', e);
    }

    return NextResponse.json({
      ok: true,
      awarded,
      streak: {
        current,
        longest,
        checkedInToday: true,
        freezeAvailable: freezeUsedWeek !== weekKey,
        freezeUsedNow,
      },
    });
  } catch (e) {
    console.error('[live/fan/checkin]', e);
    return NextResponse.json({ error: 'Check-in failed' }, { status: 500 });
  }
}
