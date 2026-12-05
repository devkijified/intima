/**
 * Meetup window math for the request sheet and the plan
 * screen. The platform timezone is Africa/Lagos (UTC+1 all
 * year, no daylight saving), so a Lagos wall time converts to
 * an instant by stamping it +01:00. The server enforces the
 * same window in SQL; these helpers only shape the choices the
 * sheet offers, so a member never picks a plan the database
 * would refuse.
 */

export const MEETUP_TIMEZONE = 'Africa/Lagos';
const LAGOS_OFFSET = '+01:00';

export interface MeetupDayOption {
  /** Lagos calendar date, yyyy-mm-dd. */
  key: string;
  label: string;
  /** True for the Lagos "today". */
  isToday: boolean;
}

export interface MeetupSlotOption {
  /** ISO instant the meetup would start. */
  iso: string;
  label: string;
}

function lagosParts(date: Date): { year: number; month: number; day: number } {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: MEETUP_TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date);
  const get = (type: string) =>
    Number(parts.find((p) => p.type === type)?.value ?? '0');
  return { year: get('year'), month: get('month'), day: get('day') };
}

function pad(n: number): string {
  return String(n).padStart(2, '0');
}

/** The Lagos calendar date (yyyy-mm-dd) an instant falls on. */
export function lagosDateKey(date: Date): string {
  const p = lagosParts(date);
  return `${p.year}-${pad(p.month)}-${pad(p.day)}`;
}

/** The next `days` Lagos dates, starting with today. */
export function meetupDayOptions(days = 14): MeetupDayOption[] {
  const out: MeetupDayOption[] = [];
  const todayKey = lagosDateKey(new Date());
  for (let i = 0; i < days; i += 1) {
    const probe = new Date(`${todayKey}T12:00:00${LAGOS_OFFSET}`);
    probe.setDate(probe.getDate() + i);
    const key = lagosDateKey(probe);
    const label = probe.toLocaleDateString('en-NG', {
      weekday: 'short',
      day: 'numeric',
      month: 'short',
      timeZone: MEETUP_TIMEZONE,
    });
    out.push({ key, label, isToday: i === 0 });
  }
  return out;
}

/**
 * Start slots for one Lagos date and duration: every 30 minutes
 * from the earliest hour, with the last start placed so the
 * meetup still ends by the latest end hour, and never sooner
 * than the minimum lead from now.
 */
export function meetupSlotOptions(
  dateKey: string,
  durationMinutes: number,
  opts: { earliestHour?: number; latestEndHour?: number; minLeadHours?: number } = {}
): MeetupSlotOption[] {
  const earliest = opts.earliestHour ?? 9;
  const latestEnd = opts.latestEndHour ?? 21;
  const minLeadMs = (opts.minLeadHours ?? 2) * 3600 * 1000;
  const firstStart = earliest * 60;
  const lastStart = latestEnd * 60 - durationMinutes;
  const out: MeetupSlotOption[] = [];
  for (let mins = firstStart; mins <= lastStart; mins += 30) {
    const hh = Math.floor(mins / 60);
    const mm = mins % 60;
    const iso = `${dateKey}T${pad(hh)}:${pad(mm)}:00${LAGOS_OFFSET}`;
    const instant = new Date(iso);
    if (instant.getTime() < Date.now() + minLeadMs) continue;
    out.push({
      iso,
      label: instant.toLocaleTimeString('en-NG', {
        hour: 'numeric',
        minute: '2-digit',
        hour12: true,
        timeZone: MEETUP_TIMEZONE,
      }),
    });
  }
  return out;
}

export const MEETUP_DURATIONS = [60, 120, 180] as const;

export function durationLabel(minutes: number): string {
  return minutes === 60 ? '1 hour' : `${minutes / 60} hours`;
}
