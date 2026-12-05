/**
 * Africa/Lagos calendar helpers.
 *
 * Lagos is UTC+1 all year (no daylight saving), so a Lagos day
 * boundary is always 23:00 UTC the day before. These helpers use
 * Intl with the Africa/Lagos zone to name the Lagos calendar day
 * for an instant, then build UTC instants for the starts of the
 * Lagos day, week (Monday), and month. Used by the rankings
 * windows (Phase 3, item 3.7), fan streaks, and weekly fan tasks
 * (item 3.5), so every "today" and "this week" in the fan club
 * means the member's own Nigerian day, not UTC's.
 */

const LAGOS_TZ = 'Africa/Lagos';

const dayFmt = new Intl.DateTimeFormat('en-CA', {
  timeZone: LAGOS_TZ,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

/** The Lagos calendar date (yyyy-mm-dd) containing an instant. */
export function lagosDateString(d: Date = new Date()): string {
  // en-CA formats as yyyy-mm-dd.
  return dayFmt.format(d);
}

/** UTC instant of the start (00:00 Lagos) of a Lagos date string. */
export function lagosDayStartUtc(dateStr: string): Date {
  // Lagos midnight is 23:00 UTC on the previous day.
  const base = new Date(`${dateStr}T00:00:00.000Z`);
  base.setUTCHours(base.getUTCHours() - 1);
  return base;
}

/** UTC instant of the start of the Lagos day containing d. */
export function startOfLagosDay(d: Date = new Date()): Date {
  return lagosDayStartUtc(lagosDateString(d));
}

/**
 * The Lagos date string of the Monday of the week containing a
 * Lagos date string. Doubles as the weekly key for streaks and
 * weekly tasks.
 */
export function lagosMondayString(dateStr: string): string {
  const day = new Date(`${dateStr}T12:00:00.000Z`);
  const dow = day.getUTCDay(); // 0 Sunday .. 6 Saturday
  const shift = (dow + 6) % 7; // days since Monday
  day.setUTCDate(day.getUTCDate() - shift);
  return day.toISOString().slice(0, 10);
}

/** The current Lagos week key (the Monday date string). */
export function lagosWeekKey(d: Date = new Date()): string {
  return lagosMondayString(lagosDateString(d));
}

/** Add whole days to a yyyy-mm-dd date string. */
export function addDaysToDateString(dateStr: string, days: number): string {
  const day = new Date(`${dateStr}T12:00:00.000Z`);
  day.setUTCDate(day.getUTCDate() + days);
  return day.toISOString().slice(0, 10);
}

/** The seven Lagos date strings of the week starting Monday. */
export function lagosWeekDateStrings(mondayStr: string): string[] {
  return Array.from({ length: 7 }, (_, i) => addDaysToDateString(mondayStr, i));
}

/**
 * Rankings windows (item 3.7), all anchored to Lagos:
 * today = start of the Lagos day; week = the last 7 Lagos days
 * including today; month = start of the Lagos calendar month;
 * all = no lower bound (null).
 */
export function rankingsWindowStart(
  scope: 'today' | 'week' | 'month' | 'all',
  now: Date = new Date()
): string | null {
  if (scope === 'all') return null;
  const todayStr = lagosDateString(now);
  if (scope === 'today') return lagosDayStartUtc(todayStr).toISOString();
  if (scope === 'week') {
    return lagosDayStartUtc(addDaysToDateString(todayStr, -6)).toISOString();
  }
  // month: the 1st of the Lagos month containing today.
  return lagosDayStartUtc(`${todayStr.slice(0, 7)}-01`).toISOString();
}
