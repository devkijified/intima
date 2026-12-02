/**
 * Moderator permission keys (Phase 3, item 3.3). One row per
 * (host, moderator) in live_moderators carries a perms jsonb with
 * exactly these six keys. This module is client-safe on purpose:
 * the room page and the moderation sheet need the same shapes the
 * API routes enforce, and lib/live/access.ts (server-only)
 * re-exports these for route code.
 */

export type ModPerm =
  | 'mute'
  | 'delete'
  | 'kick'
  | 'ban_session'
  | 'pin'
  | 'guests';

export const MOD_PERM_KEYS: ModPerm[] = [
  'mute',
  'delete',
  'kick',
  'ban_session',
  'pin',
  'guests',
];

/** Plain labels for the host's permission toggles. */
export const MOD_PERM_LABELS: Record<ModPerm, string> = {
  mute: 'Mute',
  delete: 'Delete',
  kick: 'Kick',
  ban_session: 'Ban for this live',
  pin: 'Pin',
  guests: 'Manage guests',
};

export type ModPerms = Record<ModPerm, boolean>;

export const ALL_MOD_PERMS: ModPerms = {
  mute: true,
  delete: true,
  kick: true,
  ban_session: true,
  pin: true,
  guests: true,
};

/**
 * Read a stored perms value into the full six-key shape. A key
 * counts as allowed unless it is explicitly false, so a row
 * written before a key existed never strips a power the moderator
 * already holds; rows this app writes always carry all six keys.
 */
export function normalizeModPerms(raw: unknown): ModPerms {
  const src =
    raw && typeof raw === 'object' && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : {};
  const out = { ...ALL_MOD_PERMS };
  for (const key of MOD_PERM_KEYS) {
    out[key] = src[key] !== false;
  }
  return out;
}

/**
 * Validate a set_mod_perms payload: an object with exactly the
 * six permission keys, every value a boolean, and nothing else.
 * Returns the clean shape, or null when the payload is off.
 */
export function parseModPerms(raw: unknown): ModPerms | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const src = raw as Record<string, unknown>;
  const keys = Object.keys(src);
  if (keys.length !== MOD_PERM_KEYS.length) return null;
  const out = {} as ModPerms;
  for (const key of MOD_PERM_KEYS) {
    if (typeof src[key] !== 'boolean') return null;
    out[key] = src[key] as boolean;
  }
  return out;
}
