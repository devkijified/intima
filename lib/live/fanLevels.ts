import type { ServiceClient } from '@/lib/live/access';

/**
 * Club level rule (Phase 3, item 3.1): one shared ladder for every
 * surface. A member's club level with a Companion is 1 to 10,
 * counted from the points earned inside that Companion's club
 * alone (the fan_points row for that host). The thresholds live in
 * platform_settings ('fan_level_thresholds', a JSON array of the
 * 10 points floors); the defaults below apply only when the row
 * is missing or unreadable, the same defensive pattern the money
 * functions use. There is no subscriber floor: membership no
 * longer lifts anyone's level by itself.
 *
 * The SQL twin of this rule is public.club_level_for_points in
 * migration 114, used by send_live_gift. Keep the two in step.
 */
export const FAN_LEVEL_THRESHOLDS_DEFAULT: number[] = [
  0, 100, 500, 2000, 5000, 15000, 40000, 100000, 250000, 500000,
];

export function parseFanLevelThresholds(raw: unknown): number[] {
  if (!Array.isArray(raw) || raw.length === 0) {
    return [...FAN_LEVEL_THRESHOLDS_DEFAULT];
  }
  const nums = raw
    .map((v) => (typeof v === 'number' ? v : Number(v)))
    .filter((n) => Number.isFinite(n) && n >= 0)
    .sort((a, b) => a - b);
  if (nums.length === 0) return [...FAN_LEVEL_THRESHOLDS_DEFAULT];
  // The ladder always starts at 0 and never exceeds 10 levels.
  const withZero = nums[0] === 0 ? nums : [0, ...nums];
  return withZero.slice(0, 10);
}

/** Club level for a points total: how many thresholds it reaches. */
export function clubLevelForPoints(
  points: number,
  thresholds: number[] = FAN_LEVEL_THRESHOLDS_DEFAULT
): number {
  let level = 0;
  for (const t of thresholds) {
    if (points >= t) level += 1;
  }
  return Math.min(10, Math.max(1, level));
}

export interface FanProgress {
  level: number;
  floor: number;
  nextAt: number | null;
  toNext: number | null;
}

/** Where a fan stands on the ladder: level, its floor, next rung. */
export function fanProgressForPoints(
  points: number,
  thresholds: number[] = FAN_LEVEL_THRESHOLDS_DEFAULT
): FanProgress {
  const level = clubLevelForPoints(points, thresholds);
  const floor = thresholds[level - 1] ?? 0;
  const nextAt = level < thresholds.length ? thresholds[level] : null;
  return {
    level,
    floor,
    nextAt,
    toNext: nextAt === null ? null : Math.max(0, nextAt - points),
  };
}

/** Read the ladder from platform_settings (service client). */
export async function readFanLevelThresholds(
  service: ServiceClient
): Promise<number[]> {
  try {
    const { data } = await service
      .from('platform_settings')
      .select('value')
      .eq('key', 'fan_level_thresholds')
      .maybeSingle();
    return parseFanLevelThresholds(data?.value);
  } catch (e) {
    console.error('[fanLevels] thresholds read failed, using defaults', e);
    return [...FAN_LEVEL_THRESHOLDS_DEFAULT];
  }
}

export interface FanPointSettings {
  /** Daily cap on comment points. */
  commentDailyCap: number;
  /** Daily cap on watch points. */
  watchDailyCap: number;
  /** Seconds of watching that earn one watch point. */
  watchSecondsPerPoint: number;
  /** Points a daily check-in awards. */
  checkinPoints: number;
  /** Points one completed weekly task awards. */
  weeklyTaskPoints: number;
  /** Weekly cap on points earned from weekly task claims. */
  weeklyPointsCap: number;
}

export const FAN_POINT_SETTINGS_DEFAULTS: FanPointSettings = {
  commentDailyCap: 20,
  watchDailyCap: 30,
  watchSecondsPerPoint: 120,
  checkinPoints: 2,
  weeklyTaskPoints: 10,
  weeklyPointsCap: 30,
};

const FAN_POINT_SETTING_KEYS: Record<keyof FanPointSettings, string> = {
  commentDailyCap: 'fan_comment_daily_cap',
  watchDailyCap: 'fan_watch_daily_cap',
  watchSecondsPerPoint: 'fan_watch_seconds_per_point',
  checkinPoints: 'fan_checkin_points',
  weeklyTaskPoints: 'fan_weekly_task_points',
  weeklyPointsCap: 'fan_weekly_points_cap',
};

/**
 * Every fan point value (item 3.5) read from platform_settings in
 * one query; each key falls back to its default on its own.
 */
export async function readFanPointSettings(
  service: ServiceClient
): Promise<FanPointSettings> {
  const out: FanPointSettings = { ...FAN_POINT_SETTINGS_DEFAULTS };
  try {
    const { data } = await service
      .from('platform_settings')
      .select('key, value')
      .in('key', Object.values(FAN_POINT_SETTING_KEYS));
    const byKey = new Map(
      (data ?? []).map((r) => [
        (r as { key: string }).key,
        (r as { value: unknown }).value,
      ])
    );
    (Object.keys(FAN_POINT_SETTING_KEYS) as (keyof FanPointSettings)[]).forEach(
      (field) => {
        const n = Number(byKey.get(FAN_POINT_SETTING_KEYS[field]));
        if (Number.isFinite(n) && n > 0) out[field] = Math.floor(n);
      }
    );
  } catch (e) {
    console.error('[fanLevels] point settings read failed, using defaults', e);
  }
  return out;
}
