import { clubBadgeColor } from '@/lib/content/club';

/**
 * Tiny pill shown next to the name of a fan club subscriber
 * (live chat, message threads). Purely presentational. When the
 * Companion picked a club badge colour (Phase 3, item 3.2), the
 * pill wears it; otherwise the default gold. Text stays at the
 * 11px floor.
 */
export function FanBadge({
  className = '',
  color,
}: {
  className?: string;
  color?: string | null;
}) {
  const palette = color ? clubBadgeColor(color) : null;
  if (palette) {
    return (
      <span
        className={`inline-flex items-center rounded-full px-1.5 py-px align-middle text-[11px] font-bold uppercase tracking-wide ${className}`}
        style={{ backgroundColor: palette.hex, color: palette.text }}
      >
        Fan
      </span>
    );
  }
  return (
    <span
      className={`inline-flex items-center rounded-full bg-gold px-1.5 py-px align-middle text-[11px] font-bold uppercase tracking-wide text-charcoal ${className}`}
    >
      Fan
    </span>
  );
}
