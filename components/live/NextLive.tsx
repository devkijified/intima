'use client';

import { useEffect, useState } from 'react';
import { CalendarCheck } from '@/lib/icons';

/**
 * Shared pieces for scheduled lives (pack 5.1): the ticking
 * countdown and the Add to calendar download, used by the live
 * list's Upcoming cards and the companion profile's next-live
 * card so both surfaces count down and export the same way.
 */

/** A clock that re-renders its owner every second. */
export function useNow(stepMs = 1000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), stepMs);
    return () => window.clearInterval(t);
  }, [stepMs]);
  return now;
}

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * "Starts in 4h 12m 33s" while the start is under a day away,
 * "Starting now" once the moment passes, and null a day or more
 * out (the plain date line carries those).
 */
export function countdownText(iso: string, nowMs: number): string | null {
  const start = new Date(iso).getTime();
  if (Number.isNaN(start)) return null;
  const remaining = start - nowMs;
  if (remaining <= 0) return 'Starting now';
  if (remaining >= DAY_MS) return null;
  const totalSeconds = Math.floor(remaining / 1000);
  const h = Math.floor(totalSeconds / 3600);
  const m = Math.floor((totalSeconds % 3600) / 60);
  const s = totalSeconds % 60;
  const ss = String(s).padStart(2, '0');
  if (h > 0) return `Starts in ${h}h ${m}m ${ss}s`;
  if (m > 0) return `Starts in ${m}m ${ss}s`;
  return `Starts in ${ss}s`;
}

/** The ticking countdown line; renders nothing a day or more out. */
export function StartsIn({ iso, className }: { iso: string; className?: string }) {
  const now = useNow(1000);
  const text = countdownText(iso, now);
  if (!text) return null;
  return <span className={className}>{text}</span>;
}

function pad(n: number): string {
  return String(n).padStart(2, '0');
}

/** iCalendar UTC timestamp, 20261202T140000Z. */
function icsTime(d: Date): string {
  return (
    `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}` +
    `T${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}Z`
  );
}

/** Escape a text value for iCalendar: backslash, comma, semicolon, newlines. */
function icsEscape(text: string): string {
  return text
    .replace(/\\/g, '\\\\')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
    .replace(/\r?\n/g, '\\n');
}

export interface CalendarEntry {
  sessionId: string;
  title: string;
  hostName: string;
  startsAt: string;
}

/**
 * Download a one-hour .ics entry for a scheduled live: the
 * session title as the summary, the host and the room link in
 * the description. Generated entirely on the client.
 */
export function downloadLiveIcs(entry: CalendarEntry): void {
  const start = new Date(entry.startsAt);
  if (Number.isNaN(start.getTime())) return;
  const end = new Date(start.getTime() + 60 * 60 * 1000);
  const link = `${window.location.origin}/live/${entry.sessionId}`;
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Intima//Live//EN',
    'BEGIN:VEVENT',
    `UID:${entry.sessionId}@intimahub.app`,
    `DTSTAMP:${icsTime(new Date())}`,
    `DTSTART:${icsTime(start)}`,
    `DTEND:${icsTime(end)}`,
    `SUMMARY:${icsEscape(entry.title)}`,
    `DESCRIPTION:${icsEscape(`${entry.hostName} live on Intima. Watch here: ${link}`)}`,
    `URL:${link}`,
    'END:VEVENT',
    'END:VCALENDAR',
  ];
  const blob = new Blob([lines.join('\r\n')], {
    type: 'text/calendar;charset=utf-8',
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = 'intima-live.ics';
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

/** The Add to calendar button, sized to sit beside Notify me. */
export function AddToCalendarButton({
  entry,
  className,
}: {
  entry: CalendarEntry;
  className?: string;
}) {
  return (
    <button
      onClick={() => downloadLiveIcs(entry)}
      className={
        className ??
        'flex min-h-[44px] items-center gap-1.5 rounded-full border border-black/[0.08] bg-white px-4 text-sm font-bold text-charcoal transition-colors active:scale-[0.98]'
      }
    >
      <CalendarCheck className="h-4 w-4 text-primary" aria-hidden />
      Add to calendar
    </button>
  );
}
