/**
 * Server helpers for the meetup consent engine (Phase 2 of the
 * meetups rebuild). The state changes live in the migration 110
 * SECURITY DEFINER functions; this module calls them on the
 * service client after the route has checked the session, and
 * turns their named exceptions into the copy kit sentences.
 * Raw SQL and SDK errors never reach a response.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { serviceDb } from '@/lib/supabase/service';
import { notifyUsers } from '@/lib/push-server';
import { isVetted } from '@/lib/vetting';
import { MEETUP_COPY } from './copy';

export function createMeetupsDb(): SupabaseClient {
  return serviceDb();
}

export type MeetupErrorCode =
  | 'not_vetted'
  | 'rate_limited'
  | 'cooling_down'
  | 'bad_plan'
  | 'unavailable'
  | 'already_pending'
  | 'expired'
  | 'bad_state'
  | 'not_participant'
  | 'too_early'
  | 'too_late'
  | 'extension_limit'
  | 'contact_limit'
  | 'failed';

export class MeetupError extends Error {
  code: MeetupErrorCode;
  constructor(code: MeetupErrorCode) {
    super(code);
    this.code = code;
  }
}

/** The user-facing sentence for a meetup error code. */
export function meetupErrorMessage(code: MeetupErrorCode): string {
  switch (code) {
    case 'not_vetted':
      return MEETUP_COPY.notVerified;
    case 'rate_limited':
      return MEETUP_COPY.rateLimited;
    case 'cooling_down':
      return MEETUP_COPY.coolingDown;
    case 'already_pending':
      return MEETUP_COPY.alreadyPending;
    case 'expired':
      return MEETUP_COPY.expired;
    case 'bad_plan':
      return MEETUP_COPY.badPlan;
    case 'unavailable':
      return MEETUP_COPY.notAvailable;
    case 'too_early':
      return MEETUP_COPY.checkinTooEarly;
    case 'too_late':
      return MEETUP_COPY.checkinTooLate;
    case 'extension_limit':
      return MEETUP_COPY.extendLimit;
    case 'contact_limit':
      return MEETUP_COPY.contactLimit;
    default:
      return MEETUP_COPY.failed;
  }
}

const KNOWN_CODES: MeetupErrorCode[] = [
  'not_vetted',
  'rate_limited',
  'cooling_down',
  'bad_plan',
  'unavailable',
  'already_pending',
  'expired',
  'bad_state',
  'not_participant',
  'too_early',
  'too_late',
  'extension_limit',
  'contact_limit',
];

/** Map a PostgREST error from a meetup function to a code. */
export function meetupErrorFrom(error: { message?: string } | null): MeetupError {
  const message = error?.message ?? '';
  for (const code of KNOWN_CODES) {
    if (message.includes(code)) return new MeetupError(code);
  }
  return new MeetupError('failed');
}

async function callFunction<T>(
  svc: SupabaseClient,
  fn: string,
  args: Record<string, unknown>
): Promise<T> {
  const { data, error } = await svc.rpc(fn, args);
  if (error) throw meetupErrorFrom(error);
  return data as T;
}

// ---------- rows ----------

export interface MeetupSettingsRow {
  user_id: string;
  enabled: boolean;
  who: 'vetted' | 'vetted_with_history';
  min_account_days: number;
  min_completed_meetups: number;
  max_pending: number;
  paused_until: string | null;
  updated_at: string;
}

export interface SafeVenueRow {
  id: string;
  city: string;
  name: string;
  kind: string;
  area: string | null;
  address: string;
  active: boolean;
}

export interface MeetupRequestRow {
  id: string;
  requester_id: string;
  recipient_id: string;
  venue_id: string;
  starts_at: string;
  duration_minutes: number;
  intro: string | null;
  status: 'pending' | 'accepted' | 'declined' | 'cancelled' | 'expired';
  created_at: string;
  responded_at: string | null;
  expires_at: string;
  meetup_id: string | null;
}

export interface MeetupRow {
  id: string;
  request_id: string | null;
  person_a: string;
  person_b: string;
  venue_id: string;
  starts_at: string;
  ends_at: string;
  status: 'confirmed' | 'active' | 'completed' | 'cancelled' | 'safety_hold';
  thread_id: string | null;
  changes_used: number;
  pending_change: {
    venue_id: string;
    starts_at: string;
    duration_minutes: number;
    proposed_by: string;
    proposed_at: string;
  } | null;
  cancelled_by: string | null;
  cancel_reason: string | null;
  created_at: string;
}

export interface PublicPerson {
  id: string;
  display_name: string | null;
  avatar_url: string | null;
  created_at: string;
  completed_meetups: number;
  verified: boolean;
}

const DEFAULT_SETTINGS: Omit<MeetupSettingsRow, 'user_id' | 'updated_at'> = {
  enabled: false,
  who: 'vetted',
  min_account_days: 0,
  min_completed_meetups: 0,
  max_pending: 5,
  paused_until: null,
};

/** A member's own meetup settings; no row yet reads as off. */
export async function loadOwnSettings(
  svc: SupabaseClient,
  userId: string
): Promise<MeetupSettingsRow> {
  const { data } = await svc
    .from('meetup_settings')
    .select('*')
    .eq('user_id', userId)
    .maybeSingle();
  if (data) return data as MeetupSettingsRow;
  return { user_id: userId, updated_at: new Date(0).toISOString(), ...DEFAULT_SETTINGS };
}

export interface SettingsUpdate {
  enabled?: boolean;
  who?: 'vetted' | 'vetted_with_history';
  min_account_days?: number;
  min_completed_meetups?: number;
  max_pending?: number;
  paused_until?: string | null;
}

/**
 * Save a member's own meetup settings. Turning meetups on
 * requires the member to be Verified. Switching off cancels the
 * member's waiting incoming requests silently, so nobody is
 * left waiting on a person who has closed the door.
 */
export async function saveOwnSettings(
  svc: SupabaseClient,
  userId: string,
  update: SettingsUpdate
): Promise<MeetupSettingsRow> {
  const current = await loadOwnSettings(svc, userId);
  if (update.enabled === true && current.enabled !== true) {
    const vetted = await isVetted(svc, userId);
    if (!vetted) throw new MeetupError('not_vetted');
  }
  const next: MeetupSettingsRow = {
    ...current,
    ...update,
    user_id: userId,
    updated_at: new Date().toISOString(),
  };
  const { data, error } = await svc
    .from('meetup_settings')
    .upsert(next, { onConflict: 'user_id' })
    .select('*')
    .single();
  if (error || !data) throw new MeetupError('failed');
  if (update.enabled === false && current.enabled === true) {
    await svc
      .from('meetup_requests')
      .update({ status: 'cancelled', responded_at: new Date().toISOString() })
      .eq('recipient_id', userId)
      .eq('status', 'pending');
  }
  return data as MeetupSettingsRow;
}

/** Active venues for the request sheet, grouped by the caller. */
export async function listActiveVenues(svc: SupabaseClient): Promise<SafeVenueRow[]> {
  const { data } = await svc
    .from('safe_venues')
    .select('id, city, name, kind, area, address, active')
    .eq('active', true)
    .order('city', { ascending: true })
    .order('name', { ascending: true });
  return (data as SafeVenueRow[] | null) ?? [];
}

export async function loadVenue(
  svc: SupabaseClient,
  venueId: string
): Promise<SafeVenueRow | null> {
  const { data } = await svc
    .from('safe_venues')
    .select('id, city, name, kind, area, address, active')
    .eq('id', venueId)
    .maybeSingle();
  return (data as SafeVenueRow | null) ?? null;
}

/** The display facts a hub or plan card may show about a person. */
export async function loadPublicPerson(
  svc: SupabaseClient,
  userId: string
): Promise<PublicPerson | null> {
  const { data } = await svc
    .from('profiles')
    .select('id, display_name, avatar_url, created_at')
    .eq('id', userId)
    .maybeSingle();
  if (!data) return null;
  const profile = data as {
    id: string;
    display_name: string | null;
    avatar_url: string | null;
    created_at: string;
  };
  const { count } = await svc
    .from('meetups')
    .select('id', { count: 'exact', head: true })
    .eq('status', 'completed')
    .or(`person_a.eq.${userId},person_b.eq.${userId}`);
  const verified = await isVetted(svc, userId);
  return {
    ...profile,
    completed_meetups: count ?? 0,
    verified,
  };
}

// ---------- state changes ----------

export async function createRequest(
  svc: SupabaseClient,
  input: {
    requesterId: string;
    recipientId: string;
    venueId: string;
    startsAt: string;
    durationMinutes: number;
    intro: string | null;
  }
): Promise<MeetupRequestRow> {
  const row = await callFunction<MeetupRequestRow>(svc, 'create_meetup_request', {
    p_requester: input.requesterId,
    p_recipient: input.recipientId,
    p_venue_id: input.venueId,
    p_starts_at: input.startsAt,
    p_duration_minutes: input.durationMinutes,
    p_intro: input.intro,
  });
  await notifyUsers({
    userIds: [input.recipientId],
    type: 'meetup_request',
    title: 'You have a new request',
    body: 'A verified member asked to meet you at a public place. You can say no without giving a reason.',
    link: '/meetups',
  }).catch(() => {});
  return row;
}

export interface RespondResult {
  request: MeetupRequestRow;
  meetup?: MeetupRow;
  thread_id?: string;
}

export async function respondRequest(
  svc: SupabaseClient,
  userId: string,
  requestId: string,
  accept: boolean
): Promise<RespondResult> {
  const result = await callFunction<RespondResult>(svc, 'respond_meetup_request', {
    p_user: userId,
    p_request_id: requestId,
    p_accept: accept,
  });
  if (accept && result.meetup) {
    await notifyUsers({
      userIds: [result.request.requester_id],
      type: 'meetup_accepted',
      title: 'Your meetup is confirmed',
      body: 'Your request was accepted. Open your plan to see the place and time.',
      link: `/meetups/${result.meetup.id}`,
    }).catch(() => {});
  }
  return result;
}

export async function proposeChange(
  svc: SupabaseClient,
  userId: string,
  meetupId: string,
  venueId: string,
  startsAt: string,
  durationMinutes: number
): Promise<MeetupRow> {
  const meetup = await callFunction<MeetupRow>(svc, 'propose_meetup_change', {
    p_user: userId,
    p_meetup_id: meetupId,
    p_venue_id: venueId,
    p_starts_at: startsAt,
    p_duration_minutes: durationMinutes,
  });
  const otherId = meetup.person_a === userId ? meetup.person_b : meetup.person_a;
  await notifyUsers({
    userIds: [otherId],
    type: 'meetup_change',
    title: 'A change was suggested',
    body: 'The other person suggested a different time or place for your meetup. The plan changes only if you agree.',
    link: `/meetups/${meetup.id}`,
  }).catch(() => {});
  return meetup;
}

export async function respondChange(
  svc: SupabaseClient,
  userId: string,
  meetupId: string,
  accept: boolean
): Promise<MeetupRow> {
  const meetup = await callFunction<MeetupRow>(svc, 'respond_meetup_change', {
    p_user: userId,
    p_meetup_id: meetupId,
    p_accept: accept,
  });
  const otherId = meetup.person_a === userId ? meetup.person_b : meetup.person_a;
  await notifyUsers({
    userIds: [otherId],
    type: 'meetup_change',
    title: accept ? 'The plan was updated' : 'The plan stays as it was',
    body: accept
      ? 'Your suggested change was accepted. Open the plan to see the new time and place.'
      : 'Your suggested change was not accepted. The original plan stands.',
    link: `/meetups/${meetup.id}`,
  }).catch(() => {});
  return meetup;
}

export async function cancelMeetup(
  svc: SupabaseClient,
  userId: string,
  meetupId: string,
  reason: string
): Promise<MeetupRow> {
  const meetup = await callFunction<MeetupRow>(svc, 'cancel_meetup', {
    p_user: userId,
    p_meetup_id: meetupId,
    p_reason: reason,
  });
  const otherId = meetup.person_a === userId ? meetup.person_b : meetup.person_a;
  await notifyUsers({
    userIds: [otherId],
    type: 'meetup_change',
    title: 'A meetup was cancelled',
    body: 'One of your meetups was cancelled. There is nothing you need to do.',
    link: '/meetups',
  }).catch(() => {});
  return meetup;
}

/**
 * Block a person from the meetup surfaces: the block row lands,
 * any waiting request between the pair is cancelled silently,
 * and any upcoming meetup between the pair is cancelled with no
 * reason shown to the other side. The blocked person is never
 * told.
 */
export async function blockPerson(
  svc: SupabaseClient,
  userId: string,
  otherId: string
): Promise<void> {
  const { error } = await svc
    .from('user_blocks')
    .upsert(
      { blocker_id: userId, blocked_id: otherId },
      { onConflict: 'blocker_id,blocked_id', ignoreDuplicates: true }
    );
  if (error) throw new MeetupError('failed');

  const nowIso = new Date().toISOString();
  await svc
    .from('meetup_requests')
    .update({ status: 'cancelled', responded_at: nowIso })
    .eq('status', 'pending')
    .or(
      `and(requester_id.eq.${userId},recipient_id.eq.${otherId}),and(requester_id.eq.${otherId},recipient_id.eq.${userId})`
    );

  const { data: upcoming } = await svc
    .from('meetups')
    .select('id')
    .in('status', ['confirmed', 'active'])
    .or(
      `and(person_a.eq.${userId},person_b.eq.${otherId}),and(person_a.eq.${otherId},person_b.eq.${userId})`
    );
  for (const row of (upcoming as { id: string }[] | null) ?? []) {
    await svc
      .from('meetups')
      .update({
        status: 'cancelled',
        cancelled_by: userId,
        cancel_reason: 'unavailable',
        pending_change: null,
      })
      .eq('id', row.id);
  }
}

/** The launch flag, read server-side for route responses. */
export async function meetupsLaunched(svc: SupabaseClient): Promise<boolean> {
  const { data } = await svc
    .from('platform_settings')
    .select('value')
    .eq('key', 'meetups_launched')
    .maybeSingle();
  return (data as { value?: unknown } | null)?.value === true;
}
