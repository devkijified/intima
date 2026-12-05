/**
 * The meetup text scans. An intro and every meetup thread
 * message pass two scans before anything is stored: the
 * contact scan (phone numbers, handles, messaging apps, email)
 * and the solicitation scan (money for a meeting). Both run on
 * the V2 scanner in lib/moderation, which normalizes the common
 * evasions before matching.
 */
import { scanForLeaksV2 } from '@/lib/moderation/contactCheck';

export type MeetupScanKind = 'contact' | 'solicitation' | null;

export interface MeetupScanResult {
  clean: boolean;
  /** Which scan stopped the text, when one did. */
  kind: MeetupScanKind;
}

/** Scan one piece of meetup text (an intro or a chat message). */
export function scanMeetupText(text: string): MeetupScanResult {
  if (!text) return { clean: true, kind: null };
  const result = scanForLeaksV2(text);
  if (result.leaks.length > 0) return { clean: false, kind: 'contact' };
  if (result.solicitation) return { clean: false, kind: 'solicitation' };
  return { clean: true, kind: null };
}

/** True when the text carries a solicitation hit on its own. */
export function scanForSolicitation(text: string): boolean {
  return scanMeetupText(text).kind === 'solicitation';
}
