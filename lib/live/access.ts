import { serviceDb } from '@/lib/supabase/service';
import {
  normalizeModPerms,
  type ModPerm,
  type ModPerms,
} from '@/lib/live/modPerms';
import {
  clubLevelForPoints,
  fanProgressForPoints,
  readFanLevelThresholds,
  readFanPointSettings,
  FAN_LEVEL_THRESHOLDS_DEFAULT,
  type FanProgress,
} from '@/lib/live/fanLevels';
import { lagosWeekKey } from '@/lib/time/lagos';

export { ALL_MOD_PERMS, normalizeModPerms, parseModPerms } from '@/lib/live/modPerms';
export type { ModPerm, ModPerms } from '@/lib/live/modPerms';

/**
 * Shared live-room access and fan-points helpers for API routes.
 * The access gate mirrors /api/live/token exactly, so a route
 * never lets someone chat, read history, or earn points in a room
 * they could not have joined. Server-only: every query runs on
 * the service client after the route has authenticated the user.
 */

export type ServiceClient = ReturnType<typeof serviceDb>;

/** How an anonymous patron is named everywhere a gift shows its sender. */
export const ANON_PATRON_NAME = 'A Patron';

/** Ticket price bounds in coins, tunable from platform_settings. */
export const TICKET_MIN_COINS_DEFAULT = 10;
export const TICKET_MAX_COINS_DEFAULT = 100000;

/**
 * Read the ticket price bounds from platform_settings (the value
 * column is JSON, so a stored number arrives as a number). Absent
 * or unreadable rows fall back to the defaults, the same pattern
 * the money functions use for their settings.
 */
export async function readTicketBounds(
  service: ServiceClient
): Promise<{ min: number; max: number }> {
  let min = TICKET_MIN_COINS_DEFAULT;
  let max = TICKET_MAX_COINS_DEFAULT;
  try {
    const { data } = await service
      .from('platform_settings')
      .select('key, value')
      .in('key', ['ticket_min_coins', 'ticket_max_coins']);
    for (const row of data ?? []) {
      const n = Number((row as { value: unknown }).value);
      if (!Number.isFinite(n)) continue;
      if ((row as { key: string }).key === 'ticket_min_coins') min = Math.max(1, Math.floor(n));
      if ((row as { key: string }).key === 'ticket_max_coins') max = Math.max(min, Math.floor(n));
    }
  } catch (e) {
    console.error('[live/access] ticket bounds read failed, using defaults', e);
  }
  return { min, max };
}

export const GUEST_AUDIO_MAX_DEFAULT = 9;
export const GUEST_VIDEO_MAX_DEFAULT = 3;

/**
 * How many guests of each kind a stage holds at once, from
 * platform_settings (guest_audio_max, guest_video_max) with the
 * code defaults above. The guests route counts accepted requests
 * of the kind against these.
 */
export async function readGuestLimits(
  service: ServiceClient
): Promise<{ audioMax: number; videoMax: number }> {
  let audioMax = GUEST_AUDIO_MAX_DEFAULT;
  let videoMax = GUEST_VIDEO_MAX_DEFAULT;
  try {
    const { data } = await service
      .from('platform_settings')
      .select('key, value')
      .in('key', ['guest_audio_max', 'guest_video_max']);
    for (const row of data ?? []) {
      const n = Number((row as { value: unknown }).value);
      if (!Number.isFinite(n)) continue;
      if ((row as { key: string }).key === 'guest_audio_max')
        audioMax = Math.max(0, Math.floor(n));
      if ((row as { key: string }).key === 'guest_video_max')
        videoMax = Math.max(0, Math.floor(n));
    }
  } catch (e) {
    console.error('[live/access] guest limits read failed, using defaults', e);
  }
  return { audioMax, videoMax };
}

export const PRIVATE_SHOW_MIN_RATE_DEFAULT = 10;
export const PRIVATE_SHOW_MAX_RATE_DEFAULT = 5000;

/**
 * Private show rate bounds in coins per minute, from
 * platform_settings (private_show_min_rate, private_show_max_rate)
 * with the code defaults above. The private-show route holds a
 * Companion's rate card inside these, and the studio card reads
 * the same numbers through the client settings helper.
 */
export async function readPrivateShowBounds(
  service: ServiceClient
): Promise<{ minRate: number; maxRate: number }> {
  let minRate = PRIVATE_SHOW_MIN_RATE_DEFAULT;
  let maxRate = PRIVATE_SHOW_MAX_RATE_DEFAULT;
  try {
    const { data } = await service
      .from('platform_settings')
      .select('key, value')
      .in('key', ['private_show_min_rate', 'private_show_max_rate']);
    for (const row of data ?? []) {
      const n = Number((row as { value: unknown }).value);
      if (!Number.isFinite(n)) continue;
      if ((row as { key: string }).key === 'private_show_min_rate')
        minRate = Math.max(1, Math.floor(n));
      if ((row as { key: string }).key === 'private_show_max_rate')
        maxRate = Math.max(minRate, Math.floor(n));
    }
  } catch (e) {
    console.error('[live/access] private show bounds read failed, using defaults', e);
  }
  return { minRate, maxRate };
}

/** The only durations a Live Match runs for, in minutes. */
export const MATCH_DURATIONS_MINUTES = [3, 5, 10] as const;
export const MATCH_DEFAULT_MINUTES = 5;

/**
 * The default match length from platform_settings
 * (match_default_minutes), held to the allowed durations: a
 * stored value outside 3, 5 or 10 falls back to 5, the same
 * defensive shape as the other settings readers here.
 */
export async function readMatchDefaultMinutes(
  service: ServiceClient
): Promise<number> {
  try {
    const { data } = await service
      .from('platform_settings')
      .select('value')
      .eq('key', 'match_default_minutes')
      .maybeSingle();
    const n = Number((data as { value?: unknown } | null)?.value);
    if ((MATCH_DURATIONS_MINUTES as readonly number[]).includes(n)) return n;
  } catch (e) {
    console.error('[live/access] match default read failed, using 5', e);
  }
  return MATCH_DEFAULT_MINUTES;
}

/**
 * A teaser is a poster URL the host provides: only http(s) links
 * are stored, anything else becomes no teaser.
 */
export function cleanTeaserUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const url = raw.trim().slice(0, 500);
  return /^https?:\/\//i.test(url) ? url : null;
}

export interface LiveGateSession {
  id: string;
  provider_id: string;
  status: string;
  is_public: boolean | null;
  price_ngn: number | null;
  ticket_coins: number | null;
  fans_free: boolean | null;
  access_mode: string | null;
  livekit_room: string | null;
}

export interface LiveAccess {
  allowed: boolean;
  isHost: boolean;
  isCohost: boolean;
  isModerator: boolean;
  isSubscriber: boolean;
  hasTicket: boolean;
  isFollower: boolean;
}

/**
 * Effective fan club subscription: same rule as /api/subscriptions
 * and the token route, 'active', 'grace' (a failed renewal inside
 * its 3 day grace window, Phase 3 item 3.6: access continues
 * until the grace lapses), or 'cancelled' with the paid period
 * still running.
 */
export async function hasEffectiveSubscription(
  service: ServiceClient,
  userId: string,
  providerId: string
): Promise<boolean> {
  const { data: subs } = await service
    .from('subscriptions')
    .select('status, current_period_end')
    .eq('subscriber_id', userId)
    .eq('provider_id', providerId)
    .order('created_at', { ascending: false })
    .limit(5);
  const nowMs = Date.now();
  return (subs ?? []).some(
    (s: { status: string; current_period_end: string }) =>
      s.status === 'active' ||
      s.status === 'grace' ||
      (s.status === 'cancelled' &&
        new Date(s.current_period_end).getTime() > nowMs)
  );
}

/**
 * Resolve what the caller is to this room and whether they may be
 * in it at all. Mirrors the token route: the host is always in; a
 * fans (Premium) room admits only the host, an accepted co-host,
 * an appointed moderator, or an effective subscriber; a ticketed
 * room (ticket_coins set) admits a ticket holder, an accepted
 * co-host, an appointed moderator, or an effective subscriber
 * when the host set fans_free; anything else is an open room,
 * including a legacy session priced in naira with no ticket price
 * (the old connection gate is retired from live).
 */
export async function resolveLiveAccess(
  service: ServiceClient,
  session: LiveGateSession,
  userId: string
): Promise<LiveAccess> {
  const isHost = session.provider_id === userId;
  const base: LiveAccess = {
    allowed: isHost,
    isHost,
    isCohost: false,
    isModerator: false,
    isSubscriber: false,
    hasTicket: false,
    isFollower: false,
  };
  if (isHost) return base;

  const [cohost, mod, ticket, follow, isSubscriber] = await Promise.all([
    service
      .from('live_cohosts')
      .select('id')
      .eq('session_id', session.id)
      .eq('cohost_id', userId)
      .eq('status', 'accepted')
      .maybeSingle(),
    service
      .from('live_moderators')
      .select('id')
      .eq('host_id', session.provider_id)
      .eq('user_id', userId)
      .maybeSingle(),
    service
      .from('live_tickets')
      .select('id')
      .eq('session_id', session.id)
      .eq('user_id', userId)
      .maybeSingle(),
    // The audience tie that used to come from connections now
    // comes from follows (meetups rebuild): a follower of the
    // host, never a paid connection.
    service
      .from('broadcast_follows')
      .select('follower_id')
      .eq('provider_id', session.provider_id)
      .eq('follower_id', userId)
      .limit(1)
      .maybeSingle(),
    hasEffectiveSubscription(service, userId, session.provider_id),
  ]);

  const access: LiveAccess = {
    ...base,
    isCohost: !!cohost.data,
    isModerator: !!mod.data,
    isSubscriber,
    hasTicket: !!ticket.data,
    isFollower: !!follow.data,
  };

  if (session.access_mode === 'fans') {
    access.allowed =
      access.isCohost || access.isModerator || access.isSubscriber;
  } else if ((session.ticket_coins ?? 0) > 0) {
    access.allowed =
      access.isCohost ||
      access.isModerator ||
      access.hasTicket ||
      (session.fans_free !== false && access.isSubscriber);
  } else {
    access.allowed = true;
  }
  return access;
}

/**
 * A live_bans row for this host and caller (scope 'all', or scope
 * 'session' for this session) bars the caller. Same rule as the
 * token route; fails open on a lookup error so a broken ban check
 * never locks a whole audience out of chat.
 */
export async function isBannedFromLive(
  service: ServiceClient,
  providerId: string,
  userId: string,
  sessionId: string
): Promise<boolean> {
  try {
    const { data: bans, error } = await service
      .from('live_bans')
      .select('id')
      .eq('host_id', providerId)
      .eq('user_id', userId)
      .or(`scope.eq.all,and(scope.eq.session,session_id.eq.${sessionId})`)
      .limit(1);
    return !error && !!bans && bans.length > 0;
  } catch (e) {
    console.error('[live/access] ban check failed, allowing', e);
    return false;
  }
}

/**
 * A caller's moderator standing with a host: the normalized
 * permission set from their live_moderators row, or null when
 * they are not an appointed moderator of this host at all.
 * Moderators are per host (migration 095), so the row follows
 * the moderator across all of the host's sessions.
 */
export async function getModeratorPerms(
  service: ServiceClient,
  hostId: string,
  userId: string
): Promise<ModPerms | null> {
  const { data } = await service
    .from('live_moderators')
    .select('perms')
    .eq('host_id', hostId)
    .eq('user_id', userId)
    .maybeSingle();
  if (!data) return null;
  return normalizeModPerms((data as { perms?: unknown }).perms);
}

/**
 * One permission check for a moderator of a host. False when the
 * caller is not a moderator or the row denies the permission.
 * Routes that act for the host check isHost first and never call
 * this for her; wave 2's guest actions reuse it for 'guests'.
 */
export async function hasModPerm(
  service: ServiceClient,
  hostId: string,
  userId: string,
  perm: ModPerm
): Promise<boolean> {
  const perms = await getModeratorPerms(service, hostId, userId);
  return perms !== null && perms[perm] === true;
}

/**
 * Club level ladder (Phase 3, item 3.1): the shared rule lives in
 * lib/live/fanLevels. The level is how many thresholds from
 * platform_settings the points reach; membership alone no longer
 * floors anyone at the top. These two wrappers stay so existing
 * imports keep working; new code should import from fanLevels.
 */
export function fanLevelForPoints(
  points: number,
  thresholds: number[] = FAN_LEVEL_THRESHOLDS_DEFAULT
): number {
  return clubLevelForPoints(points, thresholds);
}

export function fanProgress(
  points: number,
  thresholds: number[] = FAN_LEVEL_THRESHOLDS_DEFAULT
): FanProgress {
  return fanProgressForPoints(points, thresholds);
}

export type FanPointKind = 'comments' | 'watch' | 'checkin' | 'weekly';

/**
 * Award fan points with a cap tracked in the row's daily_missions
 * jsonb. Daily kinds count under '<kind>_YYYY-MM-DD' (the points
 * of that kind already awarded that day); the weekly kind counts
 * under 'weekly_<lagos monday>' against the weekly cap. Every cap
 * and value comes from platform_settings through
 * readFanPointSettings (item 3.5). Points and level are updated
 * on the fan_points row for (host, fan), the level by the shared
 * club rule with thresholds from platform_settings.
 */
export async function awardFanPoints(
  service: ServiceClient,
  hostId: string,
  userId: string,
  kind: FanPointKind,
  rawPoints: number
): Promise<{ awarded: number; points: number; level: number }> {
  const settings = await readFanPointSettings(service);
  const today = new Date().toISOString().slice(0, 10);
  const isWeekly = kind === 'weekly';
  const missionKey = isWeekly
    ? `weekly_${lagosWeekKey()}`
    : `${kind}_${today}`;
  const cap = isWeekly
    ? settings.weeklyPointsCap
    : kind === 'comments'
      ? settings.commentDailyCap
      : kind === 'watch'
        ? settings.watchDailyCap
        : settings.checkinPoints;

  const { data: row } = await service
    .from('fan_points')
    .select('points, daily_missions')
    .eq('host_id', hostId)
    .eq('user_id', userId)
    .maybeSingle();

  const missions =
    (row?.daily_missions as Record<string, unknown> | null) ?? {};
  const alreadyCounted =
    typeof missions[missionKey] === 'number'
      ? (missions[missionKey] as number)
      : 0;
  const room = Math.max(0, cap - alreadyCounted);
  const awarded = Math.max(0, Math.min(Math.floor(rawPoints), room));
  const points = (row?.points ?? 0) + awarded;
  const thresholds = await readFanLevelThresholds(service);
  const level = clubLevelForPoints(points, thresholds);

  const { error } = await service.from('fan_points').upsert(
    {
      host_id: hostId,
      user_id: userId,
      points,
      level,
      daily_missions: { ...missions, [missionKey]: alreadyCounted + awarded },
      updated_at: new Date().toISOString(),
    },
    { onConflict: 'host_id,user_id' }
  );
  if (error) throw error;
  return { awarded, points, level };
}

/**
 * Watch-time fan points (item 3.5, owner adjustment): computed
 * from the LiveKit webhook's participant_joined and
 * participant_left events for the room, never from the
 * viewer-count sync. One point per full watchSecondsPerPoint
 * seconds actually watched (settings), under the daily watch
 * cap inside awardFanPoints. Returns the points awarded.
 */
export async function awardWatchPoints(
  service: ServiceClient,
  hostId: string,
  userId: string,
  watchSeconds: number
): Promise<number> {
  if (userId === hostId) return 0;
  const settings = await readFanPointSettings(service);
  const raw = Math.floor(watchSeconds / settings.watchSecondsPerPoint);
  if (raw < 1) return 0;
  const { awarded } = await awardFanPoints(service, hostId, userId, 'watch', raw);
  return awarded;
}

/**
 * Stamp today's Heart Me mission for a fan: sending the heart-me
 * gift joins the sender to the host's fan team for the day. The
 * marker lives in the same daily_missions jsonb the point caps
 * use, under 'heart_me_YYYY-MM-DD'. Points and level are read
 * fresh and written back untouched (send_live_gift has just
 * advanced them); a missing row starts at zero so the stamp can
 * never lose a send.
 */
export async function stampHeartMeMission(
  service: ServiceClient,
  hostId: string,
  userId: string
): Promise<void> {
  const today = new Date().toISOString().slice(0, 10);
  const missionKey = `heart_me_${today}`;

  const { data: row } = await service
    .from('fan_points')
    .select('points, level, daily_missions')
    .eq('host_id', hostId)
    .eq('user_id', userId)
    .maybeSingle();

  const missions =
    (row?.daily_missions as Record<string, unknown> | null) ?? {};
  if (missions[missionKey]) return;

  const { error } = await service.from('fan_points').upsert(
    {
      host_id: hostId,
      user_id: userId,
      points: (row?.points as number | undefined) ?? 0,
      level: (row?.level as number | undefined) ?? 1,
      daily_missions: { ...missions, [missionKey]: 1 },
      updated_at: new Date().toISOString(),
    },
    { onConflict: 'host_id,user_id' }
  );
  if (error) throw error;
}

export interface SenderDisplay {
  name: string;
  avatar: string | null;
  /** gifter_stats level: the VIP tier number. */
  tier: number;
  /** fan_points level with this host (what the FAN chip shows). */
  fanLevel: number;
  /** Effective fan club subscriber of the host (the fan badge). */
  fan: boolean;
}

/**
 * Resolve a chat sender's display from the database, never from
 * the request: profile name and avatar, VIP tier from
 * gifter_stats, fan level from fan_points, fan badge from an
 * effective subscription.
 */
export async function resolveSenderDisplay(
  service: ServiceClient,
  hostId: string,
  userId: string
): Promise<SenderDisplay> {
  const [prof, stats, fanRow, fan] = await Promise.all([
    service
      .from('profiles')
      .select('display_name, full_name, avatar_url')
      .eq('id', userId)
      .maybeSingle(),
    service
      .from('gifter_stats')
      .select('level')
      .eq('user_id', userId)
      .maybeSingle(),
    service
      .from('fan_points')
      .select('level')
      .eq('host_id', hostId)
      .eq('user_id', userId)
      .maybeSingle(),
    hasEffectiveSubscription(service, userId, hostId),
  ]);
  const p = prof.data as {
    display_name: string | null;
    full_name: string | null;
    avatar_url: string | null;
  } | null;
  return {
    name: p?.display_name || p?.full_name || 'Guest',
    avatar: p?.avatar_url ?? null,
    tier: (stats.data?.level as number | undefined) ?? 1,
    fanLevel:
      (fanRow.data?.level as number | undefined) ?? 1,
    fan,
  };
}
