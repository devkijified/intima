/**
 * Server helpers for the meetup safety layer (Phase 3 of the
 * meetups rebuild): trusted contacts, plan sharing, check-ins,
 * panic, the watch escalations and private feedback.
 *
 * The state changes that must be atomic live in the migration
 * 111 SECURITY DEFINER functions (meetup_check_in,
 * meetup_confirm_safe, meetup_extend, raise_incident); this
 * module calls them on the service client and adds the parts
 * SQL cannot do: tokens, email through the Brevo mailer, and
 * admin fanout through notifyUsers.
 *
 * Token rule: only the SHA-256 hash of a token is ever stored.
 * The raw token exists in the emailed link and nowhere else.
 *
 * WhatsApp: contacts may store a WhatsApp number, but the
 * channel is only used when WhatsApp is configured, and it is
 * not configured. Email is the working path; every send helper
 * here quietly skips WhatsApp contacts.
 */
import { createHash, randomBytes } from 'crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { notifyUsers } from '@/lib/push-server';
import { sendEmail } from '@/lib/mail/mailer';
import { siteOrigin } from '@/lib/links';
import { MEETUP_COPY, timeLine } from './copy';
import { MeetupError, meetupErrorFrom, type MeetupRow } from './server';

// ---------- rows ----------

export interface TrustedContactRow {
  id: string;
  user_id: string;
  name: string;
  channel: 'email' | 'whatsapp';
  value: string;
  confirm_token_hash: string | null;
  confirmed_at: string | null;
  declined_at: string | null;
  created_at: string;
}

export interface SafetyIncidentRow {
  id: string;
  kind: string;
  severity: 'high' | 'normal';
  meetup_id: string | null;
  subject_id: string | null;
  reporter_id: string | null;
  message_id: string | null;
  details: string | null;
  status: 'open' | 'acknowledged' | 'resolved';
  assigned_to: string | null;
  resolution: string | null;
  created_at: string;
  acknowledged_at: string | null;
  resolved_at: string | null;
  last_alerted_at: string | null;
  created?: boolean;
}

export interface MeetupShareRow {
  id: string;
  meetup_id: string;
  user_id: string;
  contact_id: string;
  token_hash: string;
  expires_at: string;
  sent_at: string | null;
  last_viewed_at: string | null;
  created_at: string;
}

export interface MeetupFeedbackRow {
  id: string;
  meetup_id: string;
  author_id: string;
  about_id: string;
  outcome: 'met_safe' | 'did_not_meet' | 'felt_unsafe' | 'behaved_badly';
  note: string | null;
  created_at: string;
}

export interface ParticipantRow {
  meetup_id: string;
  user_id: string;
  arrived_at: string | null;
  safe_confirmed_at: string | null;
  extended_until: string | null;
  extensions_used: number;
  last_prompt: string | null;
  escalated_at: string | null;
}

// ---------- tokens ----------

export function newRawToken(): string {
  return randomBytes(32).toString('hex');
}

export function hashToken(raw: string): string {
  return createHash('sha256').update(raw).digest('hex');
}

// ---------- small reads ----------

export function firstNameOf(displayName: string | null, fullName: string | null): string {
  const source = (fullName || displayName || '').trim();
  if (!source) return 'A member';
  return source.split(/\s+/)[0];
}

export async function loadProfileBasics(
  svc: SupabaseClient,
  userId: string
): Promise<{ display_name: string | null; full_name: string | null } | null> {
  const { data } = await svc
    .from('profiles')
    .select('display_name, full_name')
    .eq('id', userId)
    .maybeSingle();
  return (data as { display_name: string | null; full_name: string | null } | null) ?? null;
}

export async function getSettingText(
  svc: SupabaseClient,
  key: string,
  fallback: string
): Promise<string> {
  const { data } = await svc
    .from('platform_settings')
    .select('value')
    .eq('key', key)
    .maybeSingle();
  const value = (data as { value?: unknown } | null)?.value;
  return typeof value === 'string' && value.length > 0 ? value : fallback;
}

export async function getSettingNumber(
  svc: SupabaseClient,
  key: string,
  fallback: number
): Promise<number> {
  const { data } = await svc
    .from('platform_settings')
    .select('value')
    .eq('key', key)
    .maybeSingle();
  const value = Number((data as { value?: unknown } | null)?.value);
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

export async function emergencyNumber(svc: SupabaseClient): Promise<string> {
  return getSettingText(svc, 'emergency_number', '112');
}

/** Every admin and super admin account id, for safety fanout. */
export async function listAdminIds(svc: SupabaseClient): Promise<string[]> {
  const { data } = await svc
    .from('profiles')
    .select('id')
    .in('role', ['admin', 'super_admin']);
  return ((data as { id: string }[] | null) ?? []).map((r) => r.id);
}

/**
 * Tell every admin about a safety event: in-app row, push, and
 * email (safety_alert is in the mailer's EMAIL_TYPES). Never
 * throws; a failed fanout must not fail the member's action.
 */
export async function notifyAdminsSafety(
  svc: SupabaseClient,
  input: { title: string; body: string; link?: string }
): Promise<void> {
  try {
    const ids = await listAdminIds(svc);
    if (ids.length === 0) return;
    await notifyUsers({
      userIds: ids,
      type: 'safety_alert',
      title: input.title,
      body: input.body,
      link: input.link ?? '/admin/meetups',
    });
  } catch {
    // Best effort only.
  }
}

// ---------- trusted contacts ----------

const EMAIL_SHAPE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const PHONE_SHAPE = /^\+?[0-9][0-9\s-]{6,18}$/;

export function contactValueError(channel: string, value: string): string | null {
  if (channel === 'email') {
    return EMAIL_SHAPE.test(value) ? null : MEETUP_COPY.contactInvalidEmail;
  }
  if (channel === 'whatsapp') {
    return PHONE_SHAPE.test(value) ? null : MEETUP_COPY.contactInvalidPhone;
  }
  return MEETUP_COPY.failed;
}

export async function listContacts(
  svc: SupabaseClient,
  userId: string
): Promise<TrustedContactRow[]> {
  const { data } = await svc
    .from('trusted_contacts')
    .select('*')
    .eq('user_id', userId)
    .order('created_at', { ascending: true });
  return (data as TrustedContactRow[] | null) ?? [];
}

export async function loadContact(
  svc: SupabaseClient,
  contactId: string
): Promise<TrustedContactRow | null> {
  const { data } = await svc
    .from('trusted_contacts')
    .select('*')
    .eq('id', contactId)
    .maybeSingle();
  return (data as TrustedContactRow | null) ?? null;
}

/** Confirmed contacts on the email channel: the only ones who can receive anything today. */
export async function confirmedEmailContacts(
  svc: SupabaseClient,
  userId: string
): Promise<TrustedContactRow[]> {
  const rows = await listContacts(svc, userId);
  return rows.filter((c) => c.confirmed_at && !c.declined_at && c.channel === 'email');
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function simpleEmail(title: string, lines: string[], cta?: { label: string; url: string }) {
  const text = [title, '', ...lines, ...(cta ? ['', `${cta.label}: ${cta.url}`] : [])].join('\n');
  const html = [
    `<div style="font-family:Georgia,serif;max-width:520px;margin:0 auto;padding:24px;color:#1A1A1A">`,
    `<p style="font-size:20px;font-weight:bold;color:#AC244D;margin:0 0 12px">Intima</p>`,
    `<h1 style="font-size:18px;margin:0 0 12px">${escapeHtml(title)}</h1>`,
    ...lines.map((l) => `<p style="font-size:14px;line-height:1.6;margin:0 0 8px">${escapeHtml(l)}</p>`),
    ...(cta
      ? [
          `<p style="margin:20px 0"><a href="${escapeHtml(cta.url)}" style="background:#AC244D;color:#FDF9F6;padding:12px 22px;border-radius:999px;text-decoration:none;font-size:14px">${escapeHtml(cta.label)}</a></p>`,
        ]
      : []),
    `<p style="font-size:12px;color:#777;margin-top:24px">Intima never shares your email address with other members.</p>`,
    `</div>`,
  ].join('');
  return { html, text };
}

/** The one-time confirmation email for a new trusted contact. */
export async function sendContactConfirmEmail(
  svc: SupabaseClient,
  contact: TrustedContactRow,
  rawToken: string
): Promise<void> {
  if (contact.channel !== 'email') return;
  const member = await loadProfileBasics(svc, contact.user_id);
  const memberFirst = firstNameOf(member?.display_name ?? null, member?.full_name ?? null);
  const url = `${siteOrigin()}/trusted-contact/${rawToken}`;
  const content = simpleEmail('You were added as a trusted contact', [
    MEETUP_COPY.confirmIntro.replace('{name}', memberFirst),
    'If you accept, ' +
      memberFirst +
      ' can share meetup plans with you, and we will email you if they do not confirm they are safe after a meetup. You will never see their messages.',
  ], { label: 'Accept or decline', url });
  await sendEmail({
    to: contact.value,
    subject: 'You were added as a trusted contact on Intima',
    html: content.html,
    text: content.text,
  });
}

/**
 * Add a contact and send its confirmation. Returns the row and
 * the raw token (the caller never needs the token again; it is
 * already inside the emailed link).
 */
export async function addContact(
  svc: SupabaseClient,
  userId: string,
  input: { name: string; channel: 'email' | 'whatsapp'; value: string }
): Promise<TrustedContactRow> {
  const rawToken = newRawToken();
  const { data, error } = await svc
    .from('trusted_contacts')
    .insert({
      user_id: userId,
      name: input.name,
      channel: input.channel,
      value: input.value,
      confirm_token_hash: hashToken(rawToken),
    })
    .select('*')
    .single();
  if (error || !data) {
    if (error?.message?.includes('contact_limit')) {
      throw new Error('contact_limit');
    }
    throw new MeetupError('failed');
  }
  const row = data as TrustedContactRow;
  await sendContactConfirmEmail(svc, row, rawToken).catch(() => {});
  return row;
}

/** Fresh token, fresh confirmation email. */
export async function resendContactConfirm(
  svc: SupabaseClient,
  contact: TrustedContactRow
): Promise<TrustedContactRow> {
  const rawToken = newRawToken();
  const { data, error } = await svc
    .from('trusted_contacts')
    .update({ confirm_token_hash: hashToken(rawToken), declined_at: null })
    .eq('id', contact.id)
    .select('*')
    .single();
  if (error || !data) throw new MeetupError('failed');
  const row = data as TrustedContactRow;
  await sendContactConfirmEmail(svc, row, rawToken).catch(() => {});
  return row;
}

/** Resolve a raw confirm token to its contact, or null. */
export async function contactByToken(
  svc: SupabaseClient,
  rawToken: string
): Promise<TrustedContactRow | null> {
  if (!rawToken || rawToken.length < 16) return null;
  const { data } = await svc
    .from('trusted_contacts')
    .select('*')
    .eq('confirm_token_hash', hashToken(rawToken))
    .maybeSingle();
  return (data as TrustedContactRow | null) ?? null;
}

// ---------- plan summary (the only facts a contact ever sees) ----------

export interface PlanSummary {
  venueName: string;
  venueAddress: string;
  whenLine: string;
  memberFirstName: string;
}

export async function loadMeetup(
  svc: SupabaseClient,
  meetupId: string
): Promise<MeetupRow | null> {
  const { data } = await svc.from('meetups').select('*').eq('id', meetupId).maybeSingle();
  return (data as MeetupRow | null) ?? null;
}

export async function planSummary(
  svc: SupabaseClient,
  meetup: MeetupRow,
  memberId: string
): Promise<PlanSummary> {
  const [{ data: venue }, member] = await Promise.all([
    svc.from('safe_venues').select('name, address').eq('id', meetup.venue_id).maybeSingle(),
    loadProfileBasics(svc, memberId),
  ]);
  const v = venue as { name: string; address: string } | null;
  const duration = Math.round(
    (new Date(meetup.ends_at).getTime() - new Date(meetup.starts_at).getTime()) / 60000
  );
  return {
    venueName: v?.name ?? 'A public place',
    venueAddress: v?.address ?? '',
    whenLine: timeLine(meetup.starts_at, duration),
    memberFirstName: firstNameOf(member?.display_name ?? null, member?.full_name ?? null),
  };
}

function planEmailLines(summary: PlanSummary): string[] {
  return [
    `Place: ${summary.venueName}${summary.venueAddress ? `, ${summary.venueAddress}` : ''}`,
    `When: ${summary.whenLine}`,
  ];
}

/** Email one contact a link to the read-only plan page. */
export async function emailShareLink(
  contact: TrustedContactRow,
  summary: PlanSummary,
  rawToken: string
): Promise<void> {
  const url = `${siteOrigin()}/safe/${rawToken}`;
  const content = simpleEmail(
    `${summary.memberFirstName} shared a meetup plan with you`,
    [
      `${summary.memberFirstName} is meeting someone from Intima and wanted you to have the plan.`,
      ...planEmailLines(summary),
      'The link shows the place, the date and time, and their first name. Nothing else.',
    ],
    { label: 'See the plan', url }
  );
  await sendEmail({
    to: contact.value,
    subject: `${summary.memberFirstName} shared a meetup plan with you`,
    html: content.html,
    text: content.text,
  });
}

/** Email every confirmed email contact of a member. Best effort per contact. */
export async function emailConfirmedContacts(
  svc: SupabaseClient,
  userId: string,
  build: (summary: PlanSummary) => { subject: string; title: string; lines: string[] },
  meetup: MeetupRow
): Promise<number> {
  const contacts = await confirmedEmailContacts(svc, userId);
  if (contacts.length === 0) return 0;
  const summary = await planSummary(svc, meetup, userId);
  let sent = 0;
  for (const contact of contacts) {
    const mail = build(summary);
    const content = simpleEmail(mail.title, mail.lines);
    const result = await sendEmail({
      to: contact.value,
      subject: mail.subject,
      html: content.html,
      text: content.text,
    }).catch(() => ({ ok: false, skipped: true, status: null }));
    if (result.ok) sent += 1;
  }
  return sent;
}

// ---------- incidents and check-in state changes ----------

export async function raiseIncident(
  svc: SupabaseClient,
  input: {
    kind: string;
    severity: 'high' | 'normal';
    meetupId?: string | null;
    subjectId?: string | null;
    reporterId?: string | null;
    messageId?: string | null;
    details?: string | null;
  }
): Promise<SafetyIncidentRow> {
  const { data, error } = await svc.rpc('raise_incident', {
    p_kind: input.kind,
    p_severity: input.severity,
    p_meetup_id: input.meetupId ?? null,
    p_subject_id: input.subjectId ?? null,
    p_reporter_id: input.reporterId ?? null,
    p_message_id: input.messageId ?? null,
    p_details: input.details ?? null,
  });
  if (error || !data) throw new MeetupError('failed');
  return data as SafetyIncidentRow;
}

async function callParticipantFn<T>(
  svc: SupabaseClient,
  fn: string,
  args: Record<string, unknown>
): Promise<T> {
  const { data, error } = await svc.rpc(fn, args);
  if (error) throw meetupErrorFrom(error);
  return data as T;
}

export async function checkIn(
  svc: SupabaseClient,
  userId: string,
  meetupId: string
): Promise<ParticipantRow> {
  return callParticipantFn<ParticipantRow>(svc, 'meetup_check_in', {
    p_user: userId,
    p_meetup_id: meetupId,
  });
}

export async function confirmSafe(
  svc: SupabaseClient,
  userId: string,
  meetupId: string
): Promise<ParticipantRow> {
  return callParticipantFn<ParticipantRow>(svc, 'meetup_confirm_safe', {
    p_user: userId,
    p_meetup_id: meetupId,
  });
}

export async function extendMeetup(
  svc: SupabaseClient,
  userId: string,
  meetupId: string,
  minutes: number
): Promise<ParticipantRow> {
  return callParticipantFn<ParticipantRow>(svc, 'meetup_extend', {
    p_user: userId,
    p_meetup_id: meetupId,
    p_minutes: minutes,
  });
}

export async function loadParticipant(
  svc: SupabaseClient,
  meetupId: string,
  userId: string
): Promise<ParticipantRow | null> {
  const { data } = await svc
    .from('meetup_participants')
    .select('*')
    .eq('meetup_id', meetupId)
    .eq('user_id', userId)
    .maybeSingle();
  return (data as ParticipantRow | null) ?? null;
}

/** A participant's own deadline: their extension if any, else the plan end. */
export function effectiveEnd(meetup: MeetupRow, part: ParticipantRow | null): Date {
  if (part?.extended_until) return new Date(part.extended_until);
  return new Date(meetup.ends_at);
}
