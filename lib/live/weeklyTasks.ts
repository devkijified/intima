import type { ServiceClient } from '@/lib/live/access';
import {
  lagosWeekKey,
  lagosWeekDateStrings,
  lagosDayStartUtc,
  addDaysToDateString,
} from '@/lib/time/lagos';

/**
 * Weekly fan tasks (Phase 3, item 3.5): three tasks rotate each
 * Lagos week from this pool of five, chosen deterministically by
 * the week number so every member of a club sees the same three.
 * Progress is computed from records that already exist: watch and
 * comment points in the fan_points daily_missions jsonb, and gift
 * sends in gift_transactions inside the Lagos week window. A
 * completed task pays its points once, claimed through
 * /api/live/fan/weekly-claim; the claim marker lives in the same
 * jsonb under 'weekly_claimed_<taskId>_<monday>'.
 */
export interface WeeklyTaskDef {
  id: string;
  label: string;
  target: number;
  unit: string;
}

export const WEEKLY_TASK_POOL: WeeklyTaskDef[] = [
  { id: 'watch30', label: 'Watch 30 minutes of live', target: 30, unit: 'minutes watched' },
  { id: 'comments10', label: 'Send 10 comments in live chat', target: 10, unit: 'comments' },
  { id: 'gifts5', label: 'Send 5 gifts', target: 5, unit: 'gifts sent' },
  { id: 'watchdays3', label: 'Watch live on 3 different days', target: 3, unit: 'days watched' },
  { id: 'heartme3', label: 'Send a Heart Me on 3 different days', target: 3, unit: 'days' },
];

/** The three tasks for a Lagos week key (its Monday date string). */
export function weeklyTasksForWeek(weekKey: string): WeeklyTaskDef[] {
  // Whole weeks since a fixed epoch Monday (2024-01-01 was one).
  const epoch = new Date('2024-01-01T12:00:00.000Z').getTime();
  const monday = new Date(`${weekKey}T12:00:00.000Z`).getTime();
  const weekNo = Math.max(0, Math.floor((monday - epoch) / (7 * 24 * 3600 * 1000)));
  const picks: WeeklyTaskDef[] = [];
  for (let i = 0; i < 3; i++) {
    picks.push(WEEKLY_TASK_POOL[(weekNo + i) % WEEKLY_TASK_POOL.length]);
  }
  return picks;
}

export interface WeeklyTaskProgress extends WeeklyTaskDef {
  progress: number;
  done: boolean;
  claimed: boolean;
}

function missionCount(
  missions: Record<string, unknown>,
  key: string
): number {
  const v = missions[key];
  return typeof v === 'number' ? v : 0;
}

/**
 * Progress for every task of the current Lagos week for one fan
 * with one host. Watch points convert to minutes at the mission
 * rule (1 point per full 2 minutes watched, so points times 2).
 */
export async function weeklyTaskProgress(
  service: ServiceClient,
  hostId: string,
  userId: string,
  missions: Record<string, unknown>
): Promise<{ weekKey: string; tasks: WeeklyTaskProgress[] }> {
  const weekKey = lagosWeekKey();
  const dates = lagosWeekDateStrings(weekKey);
  const defs = weeklyTasksForWeek(weekKey);

  let watchPoints = 0;
  let comments = 0;
  let watchDays = 0;
  let heartMeDays = 0;
  for (const d of dates) {
    const w = missionCount(missions, `watch_${d}`);
    watchPoints += w;
    if (w > 0) watchDays += 1;
    comments += missionCount(missions, `comments_${d}`);
    if (missionCount(missions, `heart_me_${d}`) > 0) heartMeDays += 1;
  }

  let gifts = 0;
  const weekStart = lagosDayStartUtc(weekKey).toISOString();
  const weekEnd = lagosDayStartUtc(addDaysToDateString(weekKey, 7)).toISOString();
  const { count } = await service
    .from('gift_transactions')
    .select('id', { count: 'exact', head: true })
    .eq('host_id', hostId)
    .eq('sender_id', userId)
    .gte('created_at', weekStart)
    .lt('created_at', weekEnd);
  gifts = count ?? 0;

  const progressById: Record<string, number> = {
    watch30: watchPoints * 2,
    comments10: comments,
    gifts5: gifts,
    watchdays3: watchDays,
    heartme3: heartMeDays,
  };

  return {
    weekKey,
    tasks: defs.map((def) => {
      const progress = Math.min(def.target, progressById[def.id] ?? 0);
      return {
        ...def,
        progress,
        done: progress >= def.target,
        claimed: missions[`weekly_claimed_${def.id}_${weekKey}`] === 1,
      };
    }),
  };
}

/** Mark a weekly task claimed in the fan's missions jsonb. */
export async function markWeeklyTaskClaimed(
  service: ServiceClient,
  hostId: string,
  userId: string,
  taskId: string,
  weekKey: string
): Promise<void> {
  const { data: row } = await service
    .from('fan_points')
    .select('points, level, daily_missions')
    .eq('host_id', hostId)
    .eq('user_id', userId)
    .maybeSingle();
  const missions =
    (row?.daily_missions as Record<string, unknown> | null) ?? {};
  const { error } = await service.from('fan_points').upsert(
    {
      host_id: hostId,
      user_id: userId,
      points: (row?.points as number | undefined) ?? 0,
      level: (row?.level as number | undefined) ?? 1,
      daily_missions: {
        ...missions,
        [`weekly_claimed_${taskId}_${weekKey}`]: 1,
      },
      updated_at: new Date().toISOString(),
    },
    { onConflict: 'host_id,user_id' }
  );
  if (error) throw error;
}
