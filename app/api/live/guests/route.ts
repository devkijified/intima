import { NextRequest, NextResponse } from 'next/server';
import { TrackSource, TrackType } from 'livekit-server-sdk';
import { createClient } from '@/lib/supabase/server';
import { serviceDb } from '@/lib/supabase/service';
import { LIVE_COPY } from '@/lib/live/copy';
import {
  hasModPerm,
  isBannedFromLive,
  readGuestLimits,
  resolveLiveAccess,
  type LiveGateSession,
  type ServiceClient,
} from '@/lib/live/access';
import {
  listRoomParticipants,
  muteParticipantTrack,
  publishToRoom,
  roomNameFor,
  updateParticipantPermission,
} from '@/lib/live/server';
import { notifyUsers } from '@/lib/push-server';
import { recordStageAcceptance } from '@/lib/live/acceptance';

/**
 * Guests and co-hosts (Phase 3 wave 2, pack item 3.1).
 *
 * A guest joins the stage WITHOUT reconnecting: she asks (or the
 * host invites her), the host or a moderator holding the guests
 * perm accepts, and this route flips canPublish on the LiveKit
 * connection she is already watching through, via
 * RoomServiceClient.updateParticipant. Audio guests publish the
 * microphone only; video guests (verified Companions only) also
 * publish the camera. Removal flips canPublish back off at once.
 *
 * live_guest_requests (migration 096) is the durable record;
 * live_sessions.guest_policy (migration 095) decides which kinds
 * a room takes. A video accept also upserts an accepted
 * live_cohosts row, because the token route, the access gate and
 * send_live_gift all read co-host standing from that table; a
 * guest remove ends that standing again. Audio guests get no
 * co-host row: they cannot receive gifts.
 *
 * POST actions: request, invite, respond, accept, decline,
 * remove, mute, restore, set_policy. GET ?sessionId= returns the
 * room policy, the caller's own latest request, and (for the host
 * and moderators with the guests perm) the pending and accepted
 * lists with names and avatars.
 */

const SESSION_SELECT =
  'id, provider_id, status, is_public, price_ngn, ticket_coins, fans_free, access_mode, livekit_room, guest_policy';

type GuestKind = 'audio' | 'video';
type GuestPolicy = 'off' | 'audio' | 'video';

interface GuestSession extends LiveGateSession {
  guest_policy: string | null;
}

interface GuestRow {
  id: string;
  session_id: string;
  user_id: string;
  kind: string;
  source: string;
  status: string;
  created_at: string;
  decided_at: string | null;
}

interface ShapedGuest {
  id: string;
  userId: string;
  kind: string;
  source: string;
  status: string;
  name: string;
  avatar: string | null;
  clubLevel?: number;
}

async function loadSession(
  service: ServiceClient,
  sessionId: string
): Promise<GuestSession | null> {
  const { data } = await service
    .from('live_sessions')
    .select(SESSION_SELECT)
    .eq('id', sessionId)
    .maybeSingle();
  return (data as GuestSession | null) ?? null;
}

async function shapeRows(
  service: ServiceClient,
  rows: GuestRow[]
): Promise<ShapedGuest[]> {
  if (rows.length === 0) return [];
  const ids = [...new Set(rows.map((r) => r.user_id))];
  const { data: profiles } = await service
    .from('profiles')
    .select('id, display_name, username, avatar_url')
    .in('id', ids);
  const byId = new Map(
    (profiles ?? []).map((p) => [
      (p as { id: string }).id,
      p as { display_name: string | null; username: string | null; avatar_url: string | null },
    ])
  );
  return rows.map((r) => {
    const p = byId.get(r.user_id);
    return {
      id: r.id,
      userId: r.user_id,
      kind: r.kind,
      source: r.source,
      status: r.status,
      name: p?.display_name || p?.username || 'Guest',
      avatar: p?.avatar_url ?? null,
    };
  });
}

async function shapeRow(
  service: ServiceClient,
  row: GuestRow
): Promise<ShapedGuest> {
  return (await shapeRows(service, [row]))[0];
}

/** The verified Companion bar, the same one the perks routes apply. */
async function isVerifiedCompanion(
  service: ServiceClient,
  userId: string
): Promise<boolean> {
  const { data } = await service
    .from('profiles')
    .select('role, is_verified, verification_status')
    .eq('id', userId)
    .maybeSingle();
  if (!data) return false;
  const p = data as {
    role: string | null;
    is_verified: boolean | null;
    verification_status: string | null;
  };
  const companion =
    p.role === 'model' || p.role === 'admin' || p.role === 'super_admin';
  const verified = p.is_verified === true || p.verification_status === 'verified';
  return companion && verified;
}

/** Host herself, or a moderator of hers holding the guests perm. */
async function canManageGuests(
  service: ServiceClient,
  session: GuestSession,
  userId: string
): Promise<boolean> {
  if (session.provider_id === userId) return true;
  return hasModPerm(service, session.provider_id, userId, 'guests');
}

/** Announce a guest change to the room; a failed packet never fails the write. */
async function announce(
  session: GuestSession,
  payload: Record<string, unknown>
): Promise<void> {
  try {
    await publishToRoom(roomNameFor(session), 'guest', {
      topic: 'guest',
      ...payload,
    });
  } catch (e) {
    console.error('[live/guests] guest packet failed', e);
  }
}

/**
 * Grant publishing on the guest's EXISTING connection. LiveKit
 * applies permission updates atomically, so the full desired set
 * is sent every time: subscribe stays on, data stays off (server
 * routes speak for the room), sources are the microphone for an
 * audio guest and microphone plus camera for a video co-host.
 */
async function grantPublish(
  session: GuestSession,
  userId: string,
  kind: GuestKind
): Promise<void> {
  await updateParticipantPermission(roomNameFor(session), userId, {
    canPublish: true,
    canPublishData: false,
    canSubscribe: true,
    canPublishSources:
      kind === 'video'
        ? [TrackSource.MICROPHONE, TrackSource.CAMERA]
        : [TrackSource.MICROPHONE],
  });
}

/** Revoke publishing at once; the connection itself stays up. */
async function revokePublish(
  session: GuestSession,
  userId: string
): Promise<void> {
  await updateParticipantPermission(roomNameFor(session), userId, {
    canPublish: false,
    canPublishData: false,
    canSubscribe: true,
    canPublishSources: [],
  });
}

/**
 * Shared accept path for the host accepting a request and an
 * invited Companion accepting her invite: grant first (a guest
 * who is not in the room cannot be granted), then mark the row,
 * then give a video guest her live_cohosts standing.
 */
async function acceptRow(
  service: ServiceClient,
  session: GuestSession,
  row: GuestRow
): Promise<{ ok: true; shaped: ShapedGuest } | { ok: false; error: string; status: number }> {
  const kind = row.kind as GuestKind;
  const limits = await readGuestLimits(service);
  const { count } = await service
    .from('live_guest_requests')
    .select('id', { count: 'exact', head: true })
    .eq('session_id', session.id)
    .eq('kind', kind)
    .eq('status', 'accepted');
  const cap = kind === 'video' ? limits.videoMax : limits.audioMax;
  if ((count ?? 0) >= cap) {
    return { ok: false, error: 'The guest stage is full right now.', status: 409 };
  }
  try {
    await grantPublish(session, row.user_id, kind);
  } catch (e) {
    console.error('[live/guests] permission grant failed', e);
    return {
      ok: false,
      error: 'That guest is not in the room right now.',
      status: 409,
    };
  }
  const { data: updated, error } = await service
    .from('live_guest_requests')
    .update({ status: 'accepted', decided_at: new Date().toISOString() })
    .eq('id', row.id)
    .select('*')
    .single();
  if (error || !updated) {
    console.error('[live/guests] accept write failed', error);
    return { ok: false, error: 'Something went wrong. Try again.', status: 500 };
  }
  if (kind === 'video') {
    // Co-host standing: the token route, the access gate and
    // send_live_gift all read accepted rows from live_cohosts.
    const { error: coErr } = await service.from('live_cohosts').upsert(
      { session_id: session.id, cohost_id: row.user_id, status: 'accepted' },
      { onConflict: 'session_id,cohost_id' }
    );
    if (coErr) console.error('[live/guests] cohost standing write failed', coErr);
    // Standards Phase 5: a video guest leaves a stored acceptance
    // record. The verified Companion bar was applied when she
    // asked to join and when she was invited; the record lands
    // here, at the moment the video stage opens to her.
    await recordStageAcceptance(service, row.user_id, session.id, 'guest');
  }
  const shaped = await shapeRow(service, updated as GuestRow);
  await announce(session, { type: 'accepted', userId: row.user_id, request: shaped });
  return { ok: true, shaped };
}

async function loadRow(
  service: ServiceClient,
  requestId: string
): Promise<GuestRow | null> {
  const { data } = await service
    .from('live_guest_requests')
    .select('*')
    .eq('id', requestId)
    .maybeSingle();
  return (data as GuestRow | null) ?? null;
}

export async function GET(req: NextRequest) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    return NextResponse.json({ error: 'Sign in first.' }, { status: 401 });
  }
  const sessionId = req.nextUrl.searchParams.get('sessionId');
  if (!sessionId) {
    return NextResponse.json({ error: 'Missing session.' }, { status: 400 });
  }
  const service = serviceDb();
  const session = await loadSession(service, sessionId);
  if (!session) {
    return NextResponse.json({ error: 'Live not found.' }, { status: 404 });
  }
  const access = await resolveLiveAccess(service, session, user.id);
  if (!access.allowed) {
    return NextResponse.json(
      { error: 'You do not have access to this live.' },
      { status: 403 }
    );
  }
  const policy = (session.guest_policy ?? 'off') as GuestPolicy;

  // The caller's own standing: the open row wins, else the newest.
  const { data: myRows } = await service
    .from('live_guest_requests')
    .select('*')
    .eq('session_id', session.id)
    .eq('user_id', user.id)
    .order('created_at', { ascending: false })
    .limit(5);
  const mineRow =
    (myRows ?? []).find(
      (r) => r.status === 'pending' || r.status === 'accepted'
    ) ?? (myRows ?? [])[0] ?? null;
  const mine = mineRow ? await shapeRow(service, mineRow as GuestRow) : null;

  const body: Record<string, unknown> = { policy, mine };
  if (await canManageGuests(service, session, user.id)) {
    const { data: rows } = await service
      .from('live_guest_requests')
      .select('*')
      .eq('session_id', session.id)
      .in('status', ['pending', 'accepted'])
      .order('created_at', { ascending: true });
    const shaped = await shapeRows(service, (rows ?? []) as GuestRow[]);
    const pendingList = shaped.filter((r) => r.status === 'pending');
    // Club level 8 perk (Phase 3, item 3.4): high-level club
    // members jump the guest queue. Ordering only: the sort is
    // stable, so everyone keeps arrival order inside their group.
    if (pendingList.length > 1) {
      const { data: fanRows } = await service
        .from('fan_points')
        .select('user_id, level')
        .eq('host_id', session.provider_id)
        .in(
          'user_id',
          pendingList.map((g) => g.userId)
        );
      const levels = new Map(
        ((fanRows ?? []) as { user_id: string; level: number }[]).map(
          (r) => [r.user_id, r.level ?? 1]
        )
      );
      for (const g of pendingList) g.clubLevel = levels.get(g.userId) ?? 1;
      pendingList.sort((a, b) => {
        const pa = (a.clubLevel ?? 1) >= 8 ? 0 : 1;
        const pb = (b.clubLevel ?? 1) >= 8 ? 0 : 1;
        return pa - pb;
      });
    }
    body.pending = pendingList;
    body.accepted = shaped.filter((r) => r.status === 'accepted');
  }
  return NextResponse.json(body, {
    headers: { 'Cache-Control': 'private, no-store' },
  });
}

export async function POST(req: NextRequest) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    return NextResponse.json({ error: 'Sign in first.' }, { status: 401 });
  }
  const body = (await req.json().catch(() => ({}))) as {
    sessionId?: string;
    action?: string;
    kind?: string;
    requestId?: string;
    userId?: string;
    username?: string;
    accept?: boolean;
    muted?: boolean;
    policy?: string;
  };
  const { sessionId, action } = body;
  if (!sessionId || !action) {
    return NextResponse.json({ error: 'Missing fields.' }, { status: 400 });
  }
  const service = serviceDb();
  const session = await loadSession(service, sessionId);
  if (!session) {
    return NextResponse.json({ error: 'Live not found.' }, { status: 404 });
  }
  const hostId = session.provider_id;
  const policy = (session.guest_policy ?? 'off') as GuestPolicy;

  // ---- set_policy: host only -------------------------------------
  if (action === 'set_policy') {
    if (user.id !== hostId) {
      return NextResponse.json(
        { error: 'Only the host can change guest settings.' },
        { status: 403 }
      );
    }
    const next = body.policy as GuestPolicy;
    if (next !== 'off' && next !== 'audio' && next !== 'video') {
      return NextResponse.json({ error: 'Pick a guest setting.' }, { status: 400 });
    }
    const { error } = await service
      .from('live_sessions')
      .update({ guest_policy: next })
      .eq('id', session.id);
    if (error) {
      console.error('[live/guests] policy write failed', error);
      return NextResponse.json(
        { error: 'Something went wrong. Try again.' },
        { status: 500 }
      );
    }
    await announce(session, { type: 'policy', policy: next });
    return NextResponse.json({ ok: true, policy: next });
  }

  // ---- request: a viewer asks to join ----------------------------
  if (action === 'request') {
    const kind = body.kind as GuestKind;
    if (kind !== 'audio' && kind !== 'video') {
      return NextResponse.json({ error: 'Pick how you want to join.' }, { status: 400 });
    }
    if (session.status !== 'live') {
      return NextResponse.json({ error: 'This live has ended.' }, { status: 400 });
    }
    if (user.id === hostId) {
      return NextResponse.json(
        { error: 'You are the host of this live.' },
        { status: 400 }
      );
    }
    const access = await resolveLiveAccess(service, session, user.id);
    if (!access.allowed) {
      return NextResponse.json(
        { error: 'You do not have access to this live.' },
        { status: 403 }
      );
    }
    if (access.isCohost) {
      return NextResponse.json(
        { error: 'You are already a co-host in this live.' },
        { status: 400 }
      );
    }
    if (await isBannedFromLive(service, hostId, user.id, session.id)) {
      return NextResponse.json({ error: LIVE_COPY.banned }, { status: 403 });
    }
    if (policy === 'off') {
      return NextResponse.json(
        { error: 'Guests are not open in this live.' },
        { status: 403 }
      );
    }
    if (policy === 'audio' && kind === 'video') {
      return NextResponse.json(
        { error: 'This live takes voice guests only.' },
        { status: 403 }
      );
    }
    if (kind === 'video' && !(await isVerifiedCompanion(service, user.id))) {
      return NextResponse.json(
        { error: 'Only verified Companions can join with video.' },
        { status: 403 }
      );
    }
    const limits = await readGuestLimits(service);
    const { count } = await service
      .from('live_guest_requests')
      .select('id', { count: 'exact', head: true })
      .eq('session_id', session.id)
      .eq('kind', kind)
      .eq('status', 'accepted');
    const cap = kind === 'video' ? limits.videoMax : limits.audioMax;
    if ((count ?? 0) >= cap) {
      return NextResponse.json(
        { error: 'The guest stage is full right now.' },
        { status: 409 }
      );
    }
    // One open row per user per session: reuse it if it exists.
    const { data: open } = await service
      .from('live_guest_requests')
      .select('*')
      .eq('session_id', session.id)
      .eq('user_id', user.id)
      .in('status', ['pending', 'accepted'])
      .order('created_at', { ascending: false })
      .limit(1);
    if (open && open.length > 0) {
      const shaped = await shapeRow(service, open[0] as GuestRow);
      return NextResponse.json({ ok: true, request: shaped });
    }
    const { data: inserted, error } = await service
      .from('live_guest_requests')
      .insert({
        session_id: session.id,
        user_id: user.id,
        kind,
        source: 'request',
        status: 'pending',
      })
      .select('*')
      .single();
    if (error || !inserted) {
      if (error && (error as { code?: string }).code === '23505') {
        const { data: again } = await service
          .from('live_guest_requests')
          .select('*')
          .eq('session_id', session.id)
          .eq('user_id', user.id)
          .in('status', ['pending', 'accepted'])
          .limit(1);
        if (again && again.length > 0) {
          const shaped = await shapeRow(service, again[0] as GuestRow);
          return NextResponse.json({ ok: true, request: shaped });
        }
      }
      console.error('[live/guests] request insert failed', error);
      return NextResponse.json(
        { error: 'Something went wrong. Try again.' },
        { status: 500 }
      );
    }
    const shaped = await shapeRow(service, inserted as GuestRow);
    await announce(session, { type: 'request', userId: user.id, request: shaped });
    void notifyUsers({
      userIds: [hostId],
      type: 'system',
      title: 'Guest request',
      body: `${shaped.name} wants to join your live.`,
      link: `/live/${session.id}`,
    }).catch(() => {});
    return NextResponse.json({ ok: true, request: shaped });
  }

  // ---- invite: host invites a verified Companion by username -----
  if (action === 'invite') {
    if (user.id !== hostId) {
      return NextResponse.json(
        { error: 'Only the host can invite a co-host.' },
        { status: 403 }
      );
    }
    const uname = (body.username ?? '').trim().replace(/^@/, '').toLowerCase();
    if (!uname) {
      return NextResponse.json({ error: 'Enter a username.' }, { status: 400 });
    }
    if (session.status !== 'live') {
      return NextResponse.json({ error: 'This live has ended.' }, { status: 400 });
    }
    if (policy === 'off') {
      return NextResponse.json(
        { error: 'Guests are not open in this live.' },
        { status: 403 }
      );
    }
    const { data: target } = await service
      .from('profiles')
      .select('id, display_name, username')
      .eq('username', uname)
      .maybeSingle();
    if (!target) {
      return NextResponse.json(
        { error: 'No Companion found with that username.' },
        { status: 404 }
      );
    }
    const targetId = (target as { id: string }).id;
    if (targetId === hostId) {
      return NextResponse.json(
        { error: 'You cannot invite yourself.' },
        { status: 400 }
      );
    }
    if (!(await isVerifiedCompanion(service, targetId))) {
      return NextResponse.json(
        { error: 'Only verified Companions can be invited as co-hosts.' },
        { status: 400 }
      );
    }
    const { data: open } = await service
      .from('live_guest_requests')
      .select('*')
      .eq('session_id', session.id)
      .eq('user_id', targetId)
      .in('status', ['pending', 'accepted'])
      .limit(1);
    if (open && open.length > 0) {
      const existing = open[0] as GuestRow;
      if (existing.status === 'accepted') {
        return NextResponse.json(
          { error: 'That Companion is already on your stage.' },
          { status: 400 }
        );
      }
      const shaped = await shapeRow(service, existing);
      return NextResponse.json({ ok: true, request: shaped });
    }
    const { data: inserted, error } = await service
      .from('live_guest_requests')
      .insert({
        session_id: session.id,
        user_id: targetId,
        kind: 'video',
        source: 'invite',
        status: 'pending',
      })
      .select('*')
      .single();
    if (error || !inserted) {
      console.error('[live/guests] invite insert failed', error);
      return NextResponse.json(
        { error: 'Something went wrong. Try again.' },
        { status: 500 }
      );
    }
    // Standing for the invite prompt and the directory surfaces.
    const { data: coRow } = await service
      .from('live_cohosts')
      .select('status')
      .eq('session_id', session.id)
      .eq('cohost_id', targetId)
      .maybeSingle();
    if (!coRow || (coRow as { status: string }).status !== 'accepted') {
      await service.from('live_cohosts').upsert(
        { session_id: session.id, cohost_id: targetId, status: 'invited' },
        { onConflict: 'session_id,cohost_id' }
      );
    }
    const shaped = await shapeRow(service, inserted as GuestRow);
    await announce(session, { type: 'request', userId: targetId, request: shaped });
    const { data: hostProfile } = await service
      .from('profiles')
      .select('display_name')
      .eq('id', hostId)
      .maybeSingle();
    const hostName =
      (hostProfile as { display_name: string | null } | null)?.display_name ||
      'A Companion';
    void notifyUsers({
      userIds: [targetId],
      type: 'system',
      title: 'Co-host invitation',
      body: `${hostName} invited you to co-host a live.`,
      link: `/live/${session.id}`,
    }).catch(() => {});
    return NextResponse.json({ ok: true, request: shaped });
  }

  // ---- respond: an invited Companion answers her invite ----------
  if (action === 'respond') {
    const { data: rows } = await service
      .from('live_guest_requests')
      .select('*')
      .eq('session_id', session.id)
      .eq('user_id', user.id)
      .eq('source', 'invite')
      .eq('status', 'pending')
      .order('created_at', { ascending: false })
      .limit(1);
    const row = (rows ?? [])[0] as GuestRow | undefined;
    if (!row) {
      return NextResponse.json(
        { error: 'That invitation is no longer open.' },
        { status: 404 }
      );
    }
    if (body.accept !== true) {
      await service
        .from('live_guest_requests')
        .update({ status: 'declined', decided_at: new Date().toISOString() })
        .eq('id', row.id);
      await service
        .from('live_cohosts')
        .update({ status: 'declined' })
        .eq('session_id', session.id)
        .eq('cohost_id', user.id)
        .eq('status', 'invited');
      const shaped = await shapeRow(service, { ...row, status: 'declined' });
      await announce(session, { type: 'declined', userId: user.id, request: shaped });
      return NextResponse.json({ ok: true, request: shaped });
    }
    if (session.status !== 'live') {
      return NextResponse.json({ error: 'This live has ended.' }, { status: 400 });
    }
    const result = await acceptRow(service, session, row);
    if (!result.ok) {
      return NextResponse.json({ error: result.error }, { status: result.status });
    }
    return NextResponse.json({ ok: true, request: result.shaped });
  }

  // ---- accept / decline: host or a moderator with the guests perm -
  if (action === 'accept' || action === 'decline') {
    if (!(await canManageGuests(service, session, user.id))) {
      return NextResponse.json(
        { error: 'You do not have permission to do that in this room.' },
        { status: 403 }
      );
    }
    if (!body.requestId) {
      return NextResponse.json({ error: 'Missing request.' }, { status: 400 });
    }
    const row = await loadRow(service, body.requestId);
    if (!row || row.session_id !== session.id) {
      return NextResponse.json({ error: 'Request not found.' }, { status: 404 });
    }
    if (action === 'accept') {
      if (row.status === 'accepted') {
        const shaped = await shapeRow(service, row);
        return NextResponse.json({ ok: true, request: shaped });
      }
      if (row.status !== 'pending') {
        return NextResponse.json(
          { error: 'That request is no longer open.' },
          { status: 409 }
        );
      }
      const result = await acceptRow(service, session, row);
      if (!result.ok) {
        return NextResponse.json({ error: result.error }, { status: result.status });
      }
      return NextResponse.json({ ok: true, request: result.shaped });
    }
    if (row.status !== 'pending') {
      return NextResponse.json(
        { error: 'That request is no longer open.' },
        { status: 409 }
      );
    }
    const { error } = await service
      .from('live_guest_requests')
      .update({ status: 'declined', decided_at: new Date().toISOString() })
      .eq('id', row.id);
    if (error) {
      console.error('[live/guests] decline write failed', error);
      return NextResponse.json(
        { error: 'Something went wrong. Try again.' },
        { status: 500 }
      );
    }
    const shaped = await shapeRow(service, { ...row, status: 'declined' });
    await announce(session, { type: 'declined', userId: row.user_id, request: shaped });
    return NextResponse.json({ ok: true, request: shaped });
  }

  // ---- remove: revoke publishing at once (or leave, for herself) -
  if (action === 'remove') {
    const targetId = body.userId;
    if (!targetId) {
      return NextResponse.json({ error: 'Missing guest.' }, { status: 400 });
    }
    const selfLeave = targetId === user.id;
    if (!selfLeave && !(await canManageGuests(service, session, user.id))) {
      return NextResponse.json(
        { error: 'You do not have permission to do that in this room.' },
        { status: 403 }
      );
    }
    try {
      await revokePublish(session, targetId);
    } catch (e) {
      // Already gone from the room: the revocation is moot, the
      // row still ends below.
      console.error('[live/guests] revoke failed (continuing)', e);
    }
    const { data: endedRows } = await service
      .from('live_guest_requests')
      .update({ status: 'ended', decided_at: new Date().toISOString() })
      .eq('session_id', session.id)
      .eq('user_id', targetId)
      .eq('status', 'accepted')
      .select('kind');
    if ((endedRows ?? []).some((r) => (r as { kind: string }).kind === 'video')) {
      // A video guest's co-host standing ends with her stage time.
      await service
        .from('live_cohosts')
        .update({ status: 'declined' })
        .eq('session_id', session.id)
        .eq('cohost_id', targetId)
        .eq('status', 'accepted');
    }
    await announce(session, { type: 'removed', userId: targetId });
    return NextResponse.json({ ok: true });
  }

  // ---- mute: silence a guest's microphone from the stage ---------
  if (action === 'mute') {
    const targetId = body.userId;
    if (!targetId || typeof body.muted !== 'boolean') {
      return NextResponse.json({ error: 'Missing fields.' }, { status: 400 });
    }
    if (!(await canManageGuests(service, session, user.id))) {
      return NextResponse.json(
        { error: 'You do not have permission to do that in this room.' },
        { status: 403 }
      );
    }
    try {
      const participants = await listRoomParticipants(roomNameFor(session));
      const participant = participants.find((p) => p.identity === targetId);
      const mic = participant?.tracks.find(
        (t) => t.type === TrackType.AUDIO && t.source === TrackSource.MICROPHONE
      );
      if (!participant || !mic) {
        return NextResponse.json(
          { error: 'That guest has no live microphone.' },
          { status: 400 }
        );
      }
      await muteParticipantTrack(roomNameFor(session), targetId, mic.sid, body.muted);
    } catch (e) {
      console.error('[live/guests] mute failed', e);
      return NextResponse.json(
        { error: 'Could not change that microphone. Try again.' },
        { status: 500 }
      );
    }
    await announce(session, { type: 'muted', userId: targetId, muted: body.muted });
    return NextResponse.json({ ok: true });
  }

  // ---- restore: re-grant after a reload, from an accepted row ----
  if (action === 'restore') {
    const { data: rows } = await service
      .from('live_guest_requests')
      .select('*')
      .eq('session_id', session.id)
      .eq('user_id', user.id)
      .eq('status', 'accepted')
      .limit(1);
    const row = (rows ?? [])[0] as GuestRow | undefined;
    if (!row) {
      return NextResponse.json(
        { error: 'You are not a guest in this live.' },
        { status: 403 }
      );
    }
    try {
      await grantPublish(session, user.id, row.kind as GuestKind);
    } catch (e) {
      console.error('[live/guests] restore grant failed', e);
      return NextResponse.json(
        { error: 'Could not restore your guest place. Try again.' },
        { status: 500 }
      );
    }
    const shaped = await shapeRow(service, row);
    return NextResponse.json({ ok: true, request: shaped });
  }

  return NextResponse.json({ error: 'Unknown action.' }, { status: 400 });
}
