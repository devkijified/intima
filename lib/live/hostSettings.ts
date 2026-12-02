import type { SupabaseClient } from '@supabase/supabase-js'

/**
 * A Companion's standing live settings (live_host_settings,
 * migration 103): the record that belongs to her rather than to
 * one session. It holds her saved goal presets, the guest policy
 * her next lives start with, and her replay default, which the
 * start and schedule routes seed onto each new session (wave 3:
 * the session's replay fields are what egress and playback read).
 *
 * This module is the one shape for the record: the host-settings
 * route validates saves through these parsers, the Live Center
 * and the room's goal panel render through these types, and the
 * start and schedule routes read the guest default through
 * readGuestPolicyDefault. Client-safe on purpose, like
 * lib/live/modPerms.
 */

export type GuestPolicyDefault = 'off' | 'audio' | 'video'
export type ReplayMode = 'off' | 'free' | 'coins' | 'fans'

/**
 * One saved goal preset: the same fields the goal route accepts
 * (a count of one gift, a total in coins, and the reward line),
 * stored so the room's goal form can be filled in one tap.
 */
export interface GoalPreset {
  giftId: string | null
  targetQty: number | null
  targetCoins: number | null
  rewardText: string
}

export interface HostSettings {
  goalPresets: GoalPreset[]
  guestPolicyDefault: GuestPolicyDefault
  replayMode: ReplayMode
  replayCoins: number
}

export const DEFAULT_HOST_SETTINGS: HostSettings = {
  goalPresets: [],
  guestPolicyDefault: 'off',
  replayMode: 'off',
  replayCoins: 0,
}

export const MAX_GOAL_PRESETS = 3

const GUEST_POLICIES: GuestPolicyDefault[] = ['off', 'audio', 'video']
const REPLAY_MODES: ReplayMode[] = ['off', 'free', 'coins', 'fans']

function cleanInt(raw: unknown, min: number, max: number): number | null {
  const n = Number(raw)
  if (!Number.isInteger(n) || n < min || n > max) return null
  return n
}

/**
 * Validate one preset as the goal route validates a goal: a gift
 * preset needs its quantity (1 to 9999), a coin preset needs its
 * target (1 to 10,000,000), and the reward line is capped at 200
 * characters. Returns the clean preset, or null when the shape is
 * off. The fence scan runs in the route, which can answer with
 * the live copy; this parser only judges shape.
 */
export function parseGoalPreset(raw: unknown): GoalPreset | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const src = raw as Record<string, unknown>
  const giftId =
    typeof src.giftId === 'string' && src.giftId ? src.giftId : null
  const targetQty =
    src.targetQty === null || src.targetQty === undefined
      ? null
      : cleanInt(src.targetQty, 1, 9999)
  const targetCoins =
    src.targetCoins === null || src.targetCoins === undefined
      ? null
      : cleanInt(src.targetCoins, 1, 10000000)
  if (src.targetQty != null && targetQty === null) return null
  if (src.targetCoins != null && targetCoins === null) return null
  if (giftId && !targetQty) return null
  if (!giftId && !targetCoins) return null
  const rewardText =
    typeof src.rewardText === 'string' ? src.rewardText.trim().slice(0, 200) : ''
  return { giftId, targetQty, targetCoins, rewardText }
}

/** Up to three valid presets; a malformed entry fails the save. */
export function parseGoalPresets(raw: unknown): GoalPreset[] | null {
  if (raw === undefined || raw === null) return []
  if (!Array.isArray(raw) || raw.length > MAX_GOAL_PRESETS) return null
  const out: GoalPreset[] = []
  for (const entry of raw) {
    const preset = parseGoalPreset(entry)
    if (!preset) return null
    out.push(preset)
  }
  return out
}

export function parseGuestPolicyDefault(raw: unknown): GuestPolicyDefault | null {
  return GUEST_POLICIES.includes(raw as GuestPolicyDefault)
    ? (raw as GuestPolicyDefault)
    : null
}

export function parseReplayMode(raw: unknown): ReplayMode | null {
  return REPLAY_MODES.includes(raw as ReplayMode) ? (raw as ReplayMode) : null
}

/** Read a stored row (or nothing) into the full settings shape. */
export function shapeHostSettings(row: {
  goal_presets?: unknown
  guest_policy_default?: unknown
  replay_mode?: unknown
  replay_coins?: unknown
} | null): HostSettings {
  if (!row) return { ...DEFAULT_HOST_SETTINGS }
  return {
    goalPresets: parseGoalPresets(row.goal_presets) ?? [],
    guestPolicyDefault:
      parseGuestPolicyDefault(row.guest_policy_default) ?? 'off',
    replayMode: parseReplayMode(row.replay_mode) ?? 'off',
    replayCoins:
      typeof row.replay_coins === 'number' && row.replay_coins >= 0
        ? Math.round(row.replay_coins)
        : 0,
  }
}

/**
 * The guest policy a host's next live starts with. Read by the
 * start and schedule routes on the service client when they
 * create the session row; anything missing or unreadable falls
 * back to 'off', the ladder's closed rung.
 */
export async function readGuestPolicyDefault(
  service: SupabaseClient,
  hostId: string
): Promise<GuestPolicyDefault> {
  try {
    const { data } = await service
      .from('live_host_settings')
      .select('guest_policy_default')
      .eq('host_id', hostId)
      .maybeSingle()
    return (
      parseGuestPolicyDefault(
        (data as { guest_policy_default?: unknown } | null)?.guest_policy_default
      ) ?? 'off'
    )
  } catch {
    return 'off'
  }
}

/**
 * The replay standing a host's next live starts with: her saved
 * mode and price from the Live Center. Read by the start and
 * schedule routes on the service client when they create the
 * session row; an explicit replay choice in the start body wins
 * over this default. Anything missing or unreadable falls back
 * to off, so a broken settings read never starts a recording
 * nobody asked for.
 */
export async function readReplayDefault(
  service: SupabaseClient,
  hostId: string
): Promise<{ replayMode: ReplayMode; replayCoins: number }> {
  try {
    const { data } = await service
      .from('live_host_settings')
      .select('replay_mode, replay_coins')
      .eq('host_id', hostId)
      .maybeSingle()
    const shaped = shapeHostSettings(
      data as { replay_mode?: unknown; replay_coins?: unknown } | null
    )
    return { replayMode: shaped.replayMode, replayCoins: shaped.replayCoins }
  } catch {
    return { replayMode: 'off', replayCoins: 0 }
  }
}
