/**
 * Fan club identity (Phase 3, item 3.2): the six badge colours a
 * Companion can pick for her club, and the shared club name rule.
 * The colour keys are what profiles.club_badge_color stores; the
 * hex values render the fan badge in chat and on club surfaces.
 */
export interface ClubBadgeColor {
  key: string;
  label: string;
  /** Badge background. */
  hex: string;
  /** Badge text colour, chosen for contrast on the background. */
  text: string;
}

export const CLUB_BADGE_COLORS: ClubBadgeColor[] = [
  { key: 'gold', label: 'Gold', hex: '#C9A84C', text: '#1A1A1A' },
  { key: 'burgundy', label: 'Burgundy', hex: '#AC244D', text: '#FFFFFF' },
  { key: 'violet', label: 'Violet', hex: '#7C5CBF', text: '#FFFFFF' },
  { key: 'teal', label: 'Teal', hex: '#1F8A70', text: '#FFFFFF' },
  { key: 'ocean', label: 'Ocean', hex: '#2E6FB7', text: '#FFFFFF' },
  { key: 'rose', label: 'Rose', hex: '#D96C85', text: '#1A1A1A' },
];

export const DEFAULT_BADGE_COLOR = 'gold';

export function clubBadgeColor(key: string | null | undefined): ClubBadgeColor {
  return (
    CLUB_BADGE_COLORS.find((c) => c.key === key) ??
    CLUB_BADGE_COLORS[0]
  );
}

export function isClubBadgeColor(key: unknown): key is string {
  return (
    typeof key === 'string' &&
    CLUB_BADGE_COLORS.some((c) => c.key === key)
  );
}

/** Club names run 3 to 20 characters after trimming. */
export function clubNameError(name: string): string | null {
  const trimmed = name.trim();
  if (trimmed.length < 3 || trimmed.length > 20) {
    return 'length';
  }
  return null;
}
