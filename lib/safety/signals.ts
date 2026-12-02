import { createHash } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';

/**
 * Account signals: hashed sightings of the devices and IP
 * addresses a signed-in account uses (migration 091). Only the
 * SHA-256 hash is stored, never the raw value: enough to notice
 * that two companion accounts share a device or an IP (the
 * shared-account detection in lib/safety/detect.ts), useless for
 * tracking anyone. Recording is best effort end to end; a failed
 * signal must never break a page load.
 */

export function hashValue(raw: string): string {
  return createHash('sha256').update(raw.trim().toLowerCase()).digest('hex');
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** Record one sighting, at most once per account, kind, and value per day. */
export async function recordSignal(
  db: SupabaseClient,
  userId: string,
  kind: 'device' | 'ip',
  rawValue: string,
): Promise<void> {
  try {
    if (!rawValue || !rawValue.trim()) return;
    const valueHash = hashValue(rawValue);
    const since = new Date(Date.now() - DAY_MS).toISOString();
    const { data: existing } = await db
      .from('account_signals')
      .select('id')
      .eq('user_id', userId)
      .eq('kind', kind)
      .eq('value_hash', valueHash)
      .gte('created_at', since)
      .limit(1)
      .maybeSingle();
    if (existing) return;
    await db.from('account_signals').insert({ user_id: userId, kind, value_hash: valueHash });
  } catch {
    /* signals are best effort; never throw */
  }
}
