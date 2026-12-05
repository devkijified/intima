import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { serviceDb } from '@/lib/supabase/service';
import { awardFanPoints } from '@/lib/live/access';
import { readFanPointSettings } from '@/lib/live/fanLevels';
import {
  markWeeklyTaskClaimed,
  weeklyTaskProgress,
} from '@/lib/live/weeklyTasks';

/**
 * POST /api/live/fan/weekly-claim { hostId, taskId }
 * Claim a completed weekly task (Phase 3, item 3.5). Progress is
 * recomputed on the server from the fan's own records, so a
 * claim can never pay for a task that is not done. The claim
 * marker is written before the points land, and the points ride
 * the weekly cap inside awardFanPoints, so a double claim or a
 * race can never pay twice.
 */
export async function POST(req: NextRequest) {
  try {
    const supabase = createClient();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) {
      return NextResponse.json({ error: 'Sign in required' }, { status: 401 });
    }
    const { hostId, taskId } = (await req.json().catch(() => ({}))) as {
      hostId?: string;
      taskId?: string;
    };
    if (!hostId || !taskId) {
      return NextResponse.json(
        { error: 'hostId and taskId required' },
        { status: 400 }
      );
    }

    const service = serviceDb();
    const { data: row } = await service
      .from('fan_points')
      .select('daily_missions')
      .eq('host_id', hostId)
      .eq('user_id', user.id)
      .maybeSingle();
    const missions =
      (row?.daily_missions as Record<string, unknown> | null) ?? {};
    const { weekKey, tasks } = await weeklyTaskProgress(
      service,
      hostId,
      user.id,
      missions
    );
    const task = tasks.find((t) => t.id === taskId);
    if (!task) {
      return NextResponse.json({ error: 'Unknown task' }, { status: 400 });
    }
    if (task.claimed) {
      return NextResponse.json({ ok: true, alreadyClaimed: true, awarded: 0 });
    }
    if (!task.done) {
      return NextResponse.json(
        { error: 'That task is not finished yet' },
        { status: 400 }
      );
    }

    await markWeeklyTaskClaimed(service, hostId, user.id, taskId, weekKey);
    const settings = await readFanPointSettings(service);
    const { awarded } = await awardFanPoints(
      service,
      hostId,
      user.id,
      'weekly',
      settings.weeklyTaskPoints
    );
    return NextResponse.json({ ok: true, awarded });
  } catch (e) {
    console.error('[live/fan/weekly-claim]', e);
    return NextResponse.json({ error: 'Claim failed' }, { status: 500 });
  }
}
