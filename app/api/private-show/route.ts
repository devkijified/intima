import { NextRequest, NextResponse } from 'next/server';
import { AccessToken, TrackSource } from 'livekit-server-sdk';
import { createClient } from '@/lib/supabase/server';
import { serviceDb } from '@/lib/supabase/service';
import { LIVE_COPY } from '@/lib/live/copy';
import {
  readPrivateShowBounds,
  type ServiceClient,
} from '@/lib/live/access';
import { deleteRoom, publishToRoom } from '@/lib/live/server';
import { scanForLeaksV2 } from '@/lib/moderation/contactCheck';
import { notifyUsers } from '@/lib/push-server';

/**
 * Private 1:1 paid shows (Phase 4 wave 2, pack item 4.1).
 *
 * A private show is a two-person LiveKit room named ps-<id>,
 * billed per minute in coins. It is its own feature end to
 * end: nothing here reads or writes connections or the calls
 * tables, and no connection is needed to book a show.
 *
 * Money moves only inside public.bill_private_show_minute
 * (migration 099): minute one is charged when the host accepts,
 * and the heartbeat settles further whole minutes as they
 * complete. The split (host floor share at the platform cut)
 * lives in that function; this route never does money math.
 *
 * POST actions: rate, request, respond, token, chat, heartbeat,
 * end, report. GET ?showId= returns one show to a party,
 * ?view=incoming the host's answerable requests, ?view=mine the
 * caller's active show, ?view=chat&showId= the chat history.
 */

const REQUEST_WINDOW_SECONDS = 60;
/** A request needs the balance for this many minutes up front. */
const MIN_MINUTES = 3;
/** A party whose heartbeat is older than this has left. */
const STALE_SECONDS = 40;
/** Billing settled per heartbeat call, so a long silence can
 * never turn into one giant charge decision. */
const MAX_BILL_PER_HEARTBEAT = 3;

interface ShowRow {
  id: string;
  host_id: string;
  client_id: string;
  rate_coins: number;
  status: string;
  minutes_billed: number;
  coins_charged: number;
  host_coins: number;
  platform_coins: number;
  started_at: string | null;
  ended_at: string | null;
  end_reason: string | null;
  client_last_seen: string | null;
  host_last_seen: string | null;
  created_at: string;
}

interface BillResult {
  ok?: boolean;
  error?: string;
  minutes_billed?: number;
  coins_charged?: number;
  client_balance?: number;
}

function roomNameForShow(show: Pick<ShowRow, 'id'>): string {
  return `ps-${show.id}`;
}

async function loadShow(
  service: ServiceClient,
  showId: string
): Promise<ShowRow | null> {
  const { data } = await service
    .from('private_shows')
    .select('*')
    .eq('id', showId)
    .maybeSingle();
  return (data as ShowRow | null) ?? null;
}

async function clientBalance(
  service: ServiceClient,
  clientId: string
): Promise<number> {
  const { data } = await service
    .from('coin_balances')
    .select('balance')
    .eq('user_id', clientId)
    .maybeSingle();
  return (data as { balance?: number } | null)?.balance ?? 0;
}

/** The verified Companion bar, the same one the guests route applies. */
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

function isCompanionRole(role: string | null | undefined): boolean {
  return role === 'model' || role === 'admin' || role === 'super_admin';
}

interface ProfileLite {
  id: string;
  name: string;
  avatar: string | null;
}

async function profileLite(
  service: ServiceClient,
  userId: string
): Promise<ProfileLite> {
  const { data } = await service
    .from('profiles')
    .select('id, display_name, username, avatar_url')
    .eq('id', userId)
    .maybeSingle();
  const p = data as {
    display_name: string | null;
    username: string | null;
    avatar_url: string | null;
  } | null;
  return {
    id: userId,
    name: p?.display_name || p?.username || 'Companion',
    avatar: p?.avatar_url ?? null,
  };
}

async function shapeShow(
  service: ServiceClient,
  row: ShowRow,
  viewerId: string
): Promise<Record<string, unknown>> {
  const [host, client] = await Promise.all([
    profileLite(service, row.host_id),
    profileLite(service, row.client_id),
  ]);
  const shaped: Record<string, unknown> = {
    id: row.id,
    hostId: row.host_id,
    clientId: row.client_id,
    hostName: host.name,
    clientName: client.name,
    hostAvatar: host.avatar,
    clientAvatar: client.avatar,
    rateCoins: row.rate_coins,
    status: row.status,
    minutesBilled: row.minutes_billed,
    coinsCharged: row.coins_charged,
    hostCoins: row.host_coins,
    platformCoins: row.platform_coins,
    startedAt: row.started_at,
    endedAt: row.ended_at,
    endReason: row.end_reason,
    createdAt: row.created_at,
  };
  if (row.status === 'active') {
    const balance = await clientBalance(service, row.client_id);
    shaped.secondsLeft =
      row.rate_coins > 0 ? Math.floor((balance / row.rate_coins) * 60) : 0;
    shaped.lowBalance = (shaped.secondsLeft as number) < 60;
    // The exact balance is the client's own business; the host
    // sees the derived secondsLeft, not the number.
    if (viewerId === row.client_id) shaped.balance = balance;
  }
  return shaped;
}

/** A pending request older than the answer window is expired. */
async function expireIfStale(
  service: ServiceClient,
  row: ShowRow
): Promise<ShowRow> {
  if (row.status !== 'pending') return row;
  const ageSeconds = (Date.now() - new Date(row.created_at).getTime()) / 1000;
  if (ageSeconds <= REQUEST_WINDOW_SECONDS) return row;
  const { data } = await service
    .from('private_shows')
    .update({ status: 'expired' })
    .eq('id', row.id)
    .eq('status', 'pending')
    .select('*')
    .maybeSingle();
  return (data as ShowRow | null) ?? { ...row, status: 'expired' };
}

/**
 * End a show once: stamp the row, then (for a show that was
 * live) tell the room and delete it, so both clients land on
 * their end screens. LiveKit failures never block the row.
 */
async function endShow(
  service: ServiceClient,
  row: ShowRow,
  reason: string
): Promise<ShowRow> {
  if (row.status !== 'pending' && row.status !== 'active') return row;
  const wasActive = row.status === 'active';
  const { data } = await service
    .from('private_shows')
    .update({
      status: 'ended',
      ended_at: new Date().toISOString(),
      end_reason: reason,
    })
    .eq('id', row.id)
    .in('status', ['pending', 'active'])
    .select('*')
    .maybeSingle();
  const updated =
    (data as ShowRow | null) ?? { ...row, status: 'ended', end_reason: reason };
  if (wasActive) {
    const room = roomNameForShow(row);
    try {
      await publishToRoom(room, 'system', {
        topic: 'system',
        type: 'ended',
        reason,
      });
    } catch (e) {
      console.error('[private-show] end packet failed', e);
    }
    try {
      await deleteRoom(room);
    } catch (e) {
      console.error('[private-show] room delete failed', e);
    }
  }
  return updated;
}

/** One minute through the money function, on the service client. */
async function billMinute(
  service: ServiceClient,
  showId: string
): Promise<{ result: BillResult | null; error: string | null }> {
  const { data, error } = await service.rpc('bill_private_show_minute', {
    p_show_id: showId,
  });
  if (error) {
    return { result: null, error: String(error.message ?? 'billing failed') };
  }
  return { result: (data as BillResult | null) ?? null, error: null };
}

function isInsufficient(text: string | null | undefined): boolean {
  return !!text && text.includes('insufficient_balance');
}

/** The billing state both heartbeat callers render from. */
async function billingState(
  service: ServiceClient,
  row: ShowRow
): Promise<Record<string, unknown>> {
  const balance = await clientBalance(service, row.client_id);
  const secondsLeft =
    row.rate_coins > 0 ? Math.floor((balance / row.rate_coins) * 60) : 0;
  return {
    status: row.status,
    minutesBilled: row.minutes_billed,
    coinsCharged: row.coins_charged,
    hostCoins: row.host_coins,
    balance,
    secondsLeft,
    lowBalance: row.status === 'active' && secondsLeft < 60,
    endReason: row.end_reason,
    startedAt: row.started_at,
  };
}

export async function GET(req: NextRequest) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    return NextResponse.json({ error: 'Sign in first.' }, { status: 401 });
  }
  const service = serviceDb();
  const view = req.nextUrl.searchParams.get('view');
  const showId = req.nextUrl.searchParams.get('showId');

  // ---- incoming: the host's answerable requests ------------------
  if (view === 'incoming') {
    const { data } = await service
      .from('private_shows')
      .select('*')
      .eq('host_id', user.id)
      .eq('status', 'pending')
      .order('created_at', { ascending: false })
      .limit(10);
    const requests: Record<string, unknown>[] = [];
    for (const raw of (data ?? []) as ShowRow[]) {
      const row = await expireIfStale(service, raw);
      if (row.status !== 'pending') continue;
      const client = await profileLite(service, row.client_id);
      const ageSeconds = Math.max(
        0,
        Math.floor((Date.now() - new Date(row.created_at).getTime()) / 1000)
      );
      requests.push({
        id: row.id,
        clientId: row.client_id,
        clientName: client.name,
        clientAvatar: client.avatar,
        rateCoins: row.rate_coins,
        createdAt: row.created_at,
        secondsLeft: Math.max(0, REQUEST_WINDOW_SECONDS - ageSeconds),
      });
    }
    return NextResponse.json(
      { requests },
      { headers: { 'Cache-Control': 'private, no-store' } }
    );
  }

  // ---- mine: the caller's active show, if any --------------------
  if (view === 'mine') {
    const { data } = await service
      .from('private_shows')
      .select('*')
      .eq('status', 'active')
      .or(`host_id.eq.${user.id},client_id.eq.${user.id}`)
      .order('created_at', { ascending: false })
      .limit(1);
    const row = ((data ?? []) as ShowRow[])[0] ?? null;
    return NextResponse.json({
      show: row ? await shapeShow(service, row, user.id) : null,
    });
  }

  if (!showId) {
    return NextResponse.json({ error: 'Missing show.' }, { status: 400 });
  }
  let row = await loadShow(service, showId);
  if (!row) {
    return NextResponse.json({ error: 'Show not found.' }, { status: 404 });
  }
  if (row.host_id !== user.id && row.client_id !== user.id) {
    return NextResponse.json(
      { error: 'You are not part of this show.' },
      { status: 403 }
    );
  }
  row = await expireIfStale(service, row);

  // ---- chat history ----------------------------------------------
  if (view === 'chat') {
    const { data } = await service
      .from('private_show_messages')
      .select('id, sender_id, body, created_at')
      .eq('show_id', row.id)
      .order('created_at', { ascending: false })
      .limit(50);
    const names = new Map<string, string>();
    for (const partyId of [row.host_id, row.client_id]) {
      names.set(partyId, (await profileLite(service, partyId)).name);
    }
    const messages = ((data ?? []) as {
      id: string;
      sender_id: string;
      body: string;
      created_at: string;
    }[])
      .reverse()
      .map((m) => ({
        id: m.id,
        senderId: m.sender_id,
        fromName: names.get(m.sender_id) ?? 'Someone',
        body: m.body,
        createdAt: m.created_at,
        mine: m.sender_id === user.id,
      }));
    return NextResponse.json({ messages });
  }

  return NextResponse.json({ show: await shapeShow(service, row, user.id) });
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
    action?: string;
    showId?: string;
    hostId?: string;
    sessionId?: string;
    accept?: boolean;
    enabled?: boolean;
    rateCoins?: number;
    body?: string;
    reason?: string;
  };
  const { action } = body;
  if (!action) {
    return NextResponse.json({ error: 'Missing action.' }, { status: 400 });
  }
  const service = serviceDb();

  // ---- rate: the Companion's rate card ----------------------------
  if (action === 'rate') {
    const { data: me } = await service
      .from('profiles')
      .select('role')
      .eq('id', user.id)
      .maybeSingle();
    if (!isCompanionRole((me as { role: string | null } | null)?.role)) {
      return NextResponse.json(
        { error: 'Only Companions can offer private shows.' },
        { status: 403 }
      );
    }
    const enabling = body.enabled === true;
    if (enabling && !(await isVerifiedCompanion(service, user.id))) {
      return NextResponse.json(
        { error: 'Verify your identity to offer private shows.' },
        { status: 403 }
      );
    }
    const bounds = await readPrivateShowBounds(service);
    let rate: number | null = null;
    if (body.rateCoins !== undefined && body.rateCoins !== null) {
      rate = Math.floor(Number(body.rateCoins));
      if (!Number.isFinite(rate) || rate < bounds.minRate || rate > bounds.maxRate) {
        return NextResponse.json(
          {
            error: `Set a rate between ${bounds.minRate.toLocaleString()} and ${bounds.maxRate.toLocaleString()} coins per minute.`,
          },
          { status: 400 }
        );
      }
    }
    if (enabling && rate === null) {
      // Enabling without naming a rate keeps the stored one; with
      // none stored there is nothing to charge, so refuse.
      const { data: cur } = await service
        .from('profiles')
        .select('private_show_rate_coins')
        .eq('id', user.id)
        .maybeSingle();
      rate =
        (cur as { private_show_rate_coins: number | null } | null)
          ?.private_show_rate_coins ?? null;
      if (rate === null) {
        return NextResponse.json(
          { error: 'Set your rate first, then switch private shows on.' },
          { status: 400 }
        );
      }
    }
    const patch: Record<string, unknown> = {
      private_shows_enabled: enabling,
    };
    if (rate !== null) patch.private_show_rate_coins = rate;
    const { error } = await service
      .from('profiles')
      .update(patch)
      .eq('id', user.id);
    if (error) {
      console.error('[private-show] rate write failed', error);
      return NextResponse.json(
        { error: LIVE_COPY.genericFailure },
        { status: 500 }
      );
    }
    return NextResponse.json({
      ok: true,
      enabled: enabling,
      rateCoins: rate,
      minRate: bounds.minRate,
      maxRate: bounds.maxRate,
    });
  }

  // ---- request: a viewer asks a Companion for a show -------------
  if (action === 'request') {
    const hostId = body.hostId;
    if (!hostId) {
      return NextResponse.json({ error: 'Missing Companion.' }, { status: 400 });
    }
    if (hostId === user.id) {
      return NextResponse.json(
        { error: 'You cannot book a private show with yourself.' },
        { status: 400 }
      );
    }
    const { data: me } = await service
      .from('profiles')
      .select('age_confirmed_at')
      .eq('id', user.id)
      .maybeSingle();
    if (!(me as { age_confirmed_at?: string | null } | null)?.age_confirmed_at) {
      return NextResponse.json(
        { error: LIVE_COPY.ageRequired },
        { status: 403 }
      );
    }
    const { data: hostProfile } = await service
      .from('profiles')
      .select('display_name, username, private_shows_enabled, private_show_rate_coins')
      .eq('id', hostId)
      .maybeSingle();
    const hp = hostProfile as {
      display_name: string | null;
      username: string | null;
      private_shows_enabled: boolean | null;
      private_show_rate_coins: number | null;
    } | null;
    if (!hp?.private_shows_enabled || !hp.private_show_rate_coins) {
      return NextResponse.json(
        { error: 'Private shows are not open with this Companion right now.' },
        { status: 400 }
      );
    }
    const rate = hp.private_show_rate_coins;
    const hostName = hp.display_name || hp.username || 'This Companion';

    // One live show at a time for everyone involved.
    const { data: myActive } = await service
      .from('private_shows')
      .select('id')
      .eq('status', 'active')
      .or(`host_id.eq.${user.id},client_id.eq.${user.id}`)
      .limit(1);
    if (myActive && myActive.length > 0) {
      return NextResponse.json(
        { error: 'You are already in a private show.' },
        { status: 409 }
      );
    }
    const { data: hostActive } = await service
      .from('private_shows')
      .select('id')
      .eq('host_id', hostId)
      .eq('status', 'active')
      .limit(1);
    if (hostActive && hostActive.length > 0) {
      return NextResponse.json(
        { error: `${hostName} is in a private show right now.` },
        { status: 409 }
      );
    }

    // An open request for this pair is reused, never stacked.
    const { data: openRows } = await service
      .from('private_shows')
      .select('*')
      .eq('host_id', hostId)
      .eq('client_id', user.id)
      .in('status', ['pending', 'active'])
      .order('created_at', { ascending: false })
      .limit(1);
    let open = ((openRows ?? []) as ShowRow[])[0] ?? null;
    if (open?.status === 'pending') {
      open = await expireIfStale(service, open);
      if (open.status === 'pending') {
        return NextResponse.json({
          ok: true,
          show: await shapeShow(service, open, user.id),
          reused: true,
        });
      }
    }

    const balance = await clientBalance(service, user.id);
    if (balance < rate * MIN_MINUTES) {
      return NextResponse.json(
        { error: LIVE_COPY.notEnoughCoins },
        { status: 402 }
      );
    }

    const { data: inserted, error } = await service
      .from('private_shows')
      .insert({ host_id: hostId, client_id: user.id, rate_coins: rate })
      .select('*')
      .single();
    if (error || !inserted) {
      if (error && (error as { code?: string }).code === '23505') {
        const { data: again } = await service
          .from('private_shows')
          .select('*')
          .eq('host_id', hostId)
          .eq('client_id', user.id)
          .in('status', ['pending', 'active'])
          .limit(1);
        const row = ((again ?? []) as ShowRow[])[0] ?? null;
        if (row) {
          return NextResponse.json({
            ok: true,
            show: await shapeShow(service, row, user.id),
            reused: true,
          });
        }
      }
      console.error('[private-show] request insert failed', error);
      return NextResponse.json(
        { error: LIVE_COPY.genericFailure },
        { status: 500 }
      );
    }
    const show = inserted as ShowRow;
    void notifyUsers({
      userIds: [hostId],
      type: 'system',
      title: 'Private show request',
      body: `You have a private show request. ${rate.toLocaleString()} coins per minute.`,
      link: body.sessionId ? `/live/${body.sessionId}` : '/models/live',
    }).catch(() => {});
    return NextResponse.json({
      ok: true,
      show: await shapeShow(service, show, user.id),
    });
  }

  // Every remaining action works on an existing show, and only a
  // party may touch it.
  const showId = body.showId;
  if (!showId) {
    return NextResponse.json({ error: 'Missing show.' }, { status: 400 });
  }
  let show = await loadShow(service, showId);
  if (!show) {
    return NextResponse.json({ error: 'Show not found.' }, { status: 404 });
  }
  const isHost = show.host_id === user.id;
  const isClient = show.client_id === user.id;
  if (!isHost && !isClient) {
    return NextResponse.json(
      { error: 'You are not part of this show.' },
      { status: 403 }
    );
  }

  // ---- respond: the host answers ----------------------------------
  if (action === 'respond') {
    if (!isHost) {
      return NextResponse.json(
        { error: 'Only the Companion can answer this request.' },
        { status: 403 }
      );
    }
    if (show.status === 'active') {
      return NextResponse.json({
        ok: true,
        show: await shapeShow(service, show, user.id),
      });
    }
    if (show.status !== 'pending') {
      return NextResponse.json(
        { error: 'That request is no longer open.' },
        { status: 409 }
      );
    }
    show = await expireIfStale(service, show);
    if (show.status !== 'pending') {
      return NextResponse.json(
        { error: 'That request has expired.' },
        { status: 410 }
      );
    }
    if (body.accept !== true) {
      const { error } = await service
        .from('private_shows')
        .update({ status: 'declined' })
        .eq('id', show.id)
        .eq('status', 'pending');
      if (error) {
        console.error('[private-show] decline write failed', error);
        return NextResponse.json(
          { error: LIVE_COPY.genericFailure },
          { status: 500 }
        );
      }
      void notifyUsers({
        userIds: [show.client_id],
        type: 'system',
        title: 'Private show',
        body: 'Your private show request was not accepted.',
        link: '/live',
      }).catch(() => {});
      return NextResponse.json({ ok: true, status: 'declined' });
    }
    // Accept: she runs one show at a time (the partial unique
    // index is the backstop for this check).
    const { data: hostActive } = await service
      .from('private_shows')
      .select('id')
      .eq('host_id', user.id)
      .eq('status', 'active')
      .neq('id', show.id)
      .limit(1);
    if (hostActive && hostActive.length > 0) {
      return NextResponse.json(
        { error: 'You are already in a private show.' },
        { status: 409 }
      );
    }
    const nowIso = new Date().toISOString();
    const { data: activated, error: actError } = await service
      .from('private_shows')
      .update({
        status: 'active',
        started_at: nowIso,
        host_last_seen: nowIso,
        client_last_seen: nowIso,
      })
      .eq('id', show.id)
      .eq('status', 'pending')
      .select('*')
      .maybeSingle();
    if (actError || !activated) {
      console.error('[private-show] accept write failed', actError);
      return NextResponse.json(
        { error: LIVE_COPY.genericFailure },
        { status: 500 }
      );
    }
    show = activated as ShowRow;
    // Minute one is charged now, inside the money function. A
    // balance that cannot cover it ends the show before it
    // starts, with nothing charged.
    const { result, error: billError } = await billMinute(service, show.id);
    if (!result || !result.ok) {
      if (isInsufficient(billError) || result?.error === 'insufficient_balance') {
        await endShow(service, show, 'balance');
        return NextResponse.json(
          { error: LIVE_COPY.notEnoughCoins },
          { status: 402 }
        );
      }
      console.error('[private-show] first minute billing failed', billError ?? result);
      await endShow(service, show, 'error');
      return NextResponse.json(
        { error: LIVE_COPY.genericFailure },
        { status: 500 }
      );
    }
    const fresh = (await loadShow(service, show.id)) ?? show;
    return NextResponse.json({
      ok: true,
      show: await shapeShow(service, fresh, user.id),
    });
  }

  // ---- token: a party's key to the show room ----------------------
  if (action === 'token') {
    if (show.status !== 'active') {
      return NextResponse.json(
        { error: 'This show is not live.' },
        { status: 409 }
      );
    }
    const me = await profileLite(service, user.id);
    const at = new AccessToken(
      process.env.LIVEKIT_API_KEY!,
      process.env.LIVEKIT_API_SECRET!,
      { identity: user.id, name: me.name, ttl: '15m' }
    );
    at.addGrant({
      roomJoin: true,
      room: roomNameForShow(show),
      canPublish: true,
      canPublishSources: [TrackSource.CAMERA, TrackSource.MICROPHONE],
      canSubscribe: true,
      // Chat rides the server relay (the chat action), never
      // client-published data: the fence scan stays in charge.
      canPublishData: false,
    });
    return NextResponse.json({
      token: await at.toJwt(),
      url: process.env.LIVEKIT_URL,
      room: roomNameForShow(show),
    });
  }

  // ---- chat: scanned, stored, broadcast by the server -------------
  if (action === 'chat') {
    if (show.status !== 'active') {
      return NextResponse.json(
        { error: 'This show is not live.' },
        { status: 409 }
      );
    }
    const text = (body.body ?? '').trim();
    if (!text) {
      return NextResponse.json({ error: 'Write a message first.' }, { status: 400 });
    }
    if (text.length > 500) {
      return NextResponse.json(
        { error: 'That message is too long.' },
        { status: 400 }
      );
    }
    const scan = scanForLeaksV2(text);
    if (!scan.clean) {
      if (scan.leaks.length > 0) {
        return NextResponse.json(
          { error: LIVE_COPY.contactBlocked },
          { status: 400 }
        );
      }
      return NextResponse.json(
        { error: LIVE_COPY.solicitationBlocked },
        { status: 400 }
      );
    }
    const { data: inserted, error } = await service
      .from('private_show_messages')
      .insert({ show_id: show.id, sender_id: user.id, body: text })
      .select('id, sender_id, body, created_at')
      .single();
    if (error || !inserted) {
      console.error('[private-show] chat insert failed', error);
      return NextResponse.json(
        { error: LIVE_COPY.genericFailure },
        { status: 500 }
      );
    }
    const msg = inserted as {
      id: string;
      sender_id: string;
      body: string;
      created_at: string;
    };
    const me = await profileLite(service, user.id);
    const shaped = {
      id: msg.id,
      senderId: msg.sender_id,
      fromName: me.name,
      body: msg.body,
      createdAt: msg.created_at,
    };
    try {
      await publishToRoom(roomNameForShow(show), 'chat', {
        topic: 'chat',
        ...shaped,
      });
    } catch (e) {
      // The row is stored either way; the other side's history
      // read on mount or reconnect still shows it.
      console.error('[private-show] chat packet failed', e);
    }
    return NextResponse.json({ ok: true, message: shaped });
  }

  // ---- heartbeat: presence plus minute settlement ------------------
  if (action === 'heartbeat') {
    if (show.status !== 'active') {
      return NextResponse.json(await billingState(service, show));
    }
    const now = new Date();
    const nowIso = now.toISOString();
    await service
      .from('private_shows')
      .update(isHost ? { host_last_seen: nowIso } : { client_last_seen: nowIso })
      .eq('id', show.id);
    const fresh = (await loadShow(service, show.id)) ?? show;
    if (fresh.status !== 'active') {
      return NextResponse.json(await billingState(service, fresh));
    }
    // A party whose heartbeat stopped has left the show, tab
    // closed or connection gone: end rather than bill silence.
    const otherSeen = isHost ? fresh.client_last_seen : fresh.host_last_seen;
    if (otherSeen) {
      const silentFor = (now.getTime() - new Date(otherSeen).getTime()) / 1000;
      if (silentFor > STALE_SECONDS) {
        const ended = await endShow(service, fresh, 'left');
        return NextResponse.json(await billingState(service, ended));
      }
    }
    // Settle whole minutes: minute one was charged at accept,
    // so the count due is the elapsed whole minutes plus one.
    if (fresh.started_at) {
      const elapsedSeconds = Math.max(
        0,
        (now.getTime() - new Date(fresh.started_at).getTime()) / 1000
      );
      const due = Math.floor(elapsedSeconds / 60) + 1;
      let toBill = Math.min(
        Math.max(due - fresh.minutes_billed, 0),
        MAX_BILL_PER_HEARTBEAT
      );
      while (toBill > 0) {
        const { result, error: billError } = await billMinute(service, show.id);
        if (!result || !result.ok) {
          if (isInsufficient(billError) || result?.error === 'insufficient_balance') {
            const ended = await endShow(
              service,
              (await loadShow(service, show.id)) ?? fresh,
              'balance'
            );
            return NextResponse.json(await billingState(service, ended));
          }
          // A billing hiccup is not the client's fault: stop
          // settling here and let the next heartbeat retry.
          console.error('[private-show] heartbeat billing failed', billError ?? result);
          break;
        }
        toBill -= 1;
      }
    }
    const settled = (await loadShow(service, show.id)) ?? fresh;
    return NextResponse.json(await billingState(service, settled));
  }

  // ---- end: either party, at any moment ----------------------------
  if (action === 'end') {
    if (show.status === 'pending' || show.status === 'active') {
      // A client backing out of an unanswered request reads as
      // a cancellation; everything else is a plain end.
      const reason =
        show.status === 'pending' && isClient ? 'cancelled' : 'ended';
      await endShow(service, show, reason);
    }
    return NextResponse.json({ ok: true, status: 'ended' });
  }

  // ---- report: ends the show and flags both accounts ---------------
  if (action === 'report') {
    const reason = (body.reason ?? 'other').trim().slice(0, 80) || 'other';
    if (show.status === 'pending' || show.status === 'active') {
      await endShow(service, show, 'report');
    }
    const flags = [show.host_id, show.client_id].map((partyId) => ({
      user_id: partyId,
      flag_type: 'private_show_report',
      detail: {
        show_id: show.id,
        reported_by: user.id,
        reason,
        party_role: partyId === show.host_id ? 'host' : 'client',
      },
    }));
    const { error } = await service.from('account_flags').insert(flags);
    if (error) {
      // The show is already ended, which is the safety-critical
      // half; a lost flag is logged for the team to chase.
      console.error('[private-show] report flag write failed', error);
    }
    return NextResponse.json({ ok: true, message: LIVE_COPY.reportReceived });
  }

  return NextResponse.json({ error: 'Unknown action.' }, { status: 400 });
}
