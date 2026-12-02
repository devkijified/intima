import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { serviceDb } from '@/lib/supabase/service';
import {
  ANON_PATRON_NAME,
  MATCH_DURATIONS_MINUTES,
  readMatchDefaultMinutes,
  resolveLiveAccess,
  type LiveGateSession,
  type ServiceClient,
} from '@/lib/live/access';
import { rankGifters, type GiftTxRow } from '@/lib/live/leaders';
import {
  MATCH_SELECT,
  shapeMatch,
  type LiveMatchRow,
  type LiveMatchState,
  type MatchContributor,
  type MatchHostInfo,
} from '@/lib/live/match';
import { deleteRoom, publishToRoom, roomNameFor } from '@/lib/live/server';
import { notifyUsers } from '@/lib/push-server';

/**
 * Live Match (Phase 3 wave 3, pack item 3.2), replacing PK.
 *
 * A match is a timed gift contest between two hosts inside ONE
 * room, the inviter's. host_a invites a Companion who is live
 * right now; when host_b accepts, her own live ends with a
 * redirect (her viewers land on an end screen that sends them
 * to the match room) and she joins the inviter's room as a
 * video co-host through the wave 2 guest machinery: an accepted
 * live_cohosts row plus an accepted live_guest_requests row, so
 * the guests restore path grants her publishing on the
 * connection she opens there, with no special match code in
 * the room.
 *
 * Scores live on the live_matches row and move only inside
 * send_live_gift (migration 097). Expiry is finalized lazily
 * here, in the GET: the first read past ends_at stores the
 * winner and the MVP, so the victory lap state is written once
 * and then simply read.
 *
 * POST actions: invite, accept, decline, leave.
 * GET ?sessionId= returns the room's current match (pending,
 * active, or ended within the last 60 seconds), or, for a
 * session whose host joined a match elsewhere, the redirect
 * target her end screen needs. GET ?live=1 lists the verified
 * Companions live now who can be invited.
 */

const SESSION_SELECT =
  'id, provider_id, status, is_public, price_ngn, ticket_coins, fans_free, access_mode, livekit_room';

interface MatchSession extends LiveGateSession {
  status: string;
}

async function loadSession(
  service: ServiceClient,
  sessionId: string
): Promise<MatchSession | null> {
  const { data } = await service
    .from('live_sessions')
    .select(SESSION_SELECT)
    .eq('id', sessionId)
    .maybeSingle();
  return (data as MatchSession | null) ?? null;
}

async function loadMatch(
  service: ServiceClient,
  matchId: string
): Promise<LiveMatchRow | null> {
  const { data } = await service
    .from('live_matches')
    .select(MATCH_SELECT)
    .eq('id', matchId)
    .maybeSingle();
  return (data as LiveMatchRow | null) ?? null;
}

/** Display names and avatars for a set of hosts, in one read. */
async function hostInfoMap(
  service: ServiceClient,
  ids: string[]
): Promise<Map<string, MatchHostInfo>> {
  const map = new Map<string, MatchHostInfo>();
  if (ids.length === 0) return map;
  const { data } = await service
    .from('profiles')
    .select('id, display_name, username, avatar_url')
    .in('id', [...new Set(ids)]);
  for (const p of (data ?? []) as {
    id: string;
    display_name: string | null;
    username: string | null;
    avatar_url: string | null;
  }[]) {
    map.set(p.id, {
      id: p.id,
      name: p.display_name || p.username || 'Companion',
      avatar: p.avatar_url ?? null,
    });
  }
  return map;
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

/** Announce a match change to a room; a failed packet never fails the write. */
async function announce(
  session: MatchSession,
  payload: Record<string, unknown>
): Promise<void> {
  try {
    await publishToRoom(roomNameFor(session), 'match', {
      topic: 'match',
      ...payload,
    });
  } catch (e) {
    console.error('[live/match] match packet failed', e);
  }
}

interface WindowTx extends GiftTxRow {
  recipient_id: string;
  created_at: string;
}

/** Every gift to either host inside the match window. */
async function windowTxs(
  service: ServiceClient,
  match: LiveMatchRow
): Promise<WindowTx[]> {
  if (!match.starts_at) return [];
  const to = match.ends_at ?? new Date().toISOString();
  const { data } = await service
    .from('gift_transactions')
    .select('sender_id, coin_cost, anonymous, recipient_id, created_at')
    .eq('session_id', match.session_id)
    .in('recipient_id', [match.host_a, match.host_b])
    .gte('created_at', match.starts_at)
    .lte('created_at', to)
    .order('created_at', { ascending: true })
    .limit(5000);
  return (data ?? []) as WindowTx[];
}

/**
 * The MVP sender id: the highest summed coin_cost across both
 * recipients inside the window; ties go to whoever gifted
 * first. Null when nobody gifted.
 */
function mvpSenderId(txs: WindowTx[]): string | null {
  const totals = new Map<string, { coins: number; firstAt: string }>();
  for (const t of txs) {
    const cur = totals.get(t.sender_id) ?? { coins: 0, firstAt: t.created_at };
    cur.coins += t.coin_cost;
    if (t.created_at < cur.firstAt) cur.firstAt = t.created_at;
    totals.set(t.sender_id, cur);
  }
  let best: { id: string; coins: number; firstAt: string } | null = null;
  for (const [id, v] of totals) {
    if (
      !best ||
      v.coins > best.coins ||
      (v.coins === best.coins && v.firstAt < best.firstAt)
    ) {
      best = { id, coins: v.coins, firstAt: v.firstAt };
    }
  }
  return best?.id ?? null;
}

/**
 * The MVP as the room may see her: masked exactly like the
 * leaders when every gift she sent in the window was anonymous.
 */
async function mvpDisplay(
  service: ServiceClient,
  txs: WindowTx[],
  mvpId: string
): Promise<MatchContributor | null> {
  const mine = txs.filter((t) => t.sender_id === mvpId);
  if (mine.length === 0) return null;
  const coins = mine.reduce((s, t) => s + t.coin_cost, 0);
  const { data: stats } = await service
    .from('gifter_stats')
    .select('level')
    .eq('user_id', mvpId)
    .maybeSingle();
  const level = (stats as { level?: number } | null)?.level ?? 1;
  if (mine.every((t) => t.anonymous)) {
    return {
      userId: 'patron-1',
      name: ANON_PATRON_NAME,
      coins,
      gifts: mine.length,
      level,
      avatar: null,
    };
  }
  const hosts = await hostInfoMap(service, [mvpId]);
  const info = hosts.get(mvpId);
  return {
    userId: mvpId,
    name: info?.name ?? 'Someone',
    coins,
    gifts: mine.length,
    level,
    avatar: info?.avatar ?? null,
  };
}

/** Shape a match row with hosts, per-side top 3, and the MVP. */
async function shapeFull(
  service: ServiceClient,
  row: LiveMatchRow
): Promise<LiveMatchState> {
  const hosts = await hostInfoMap(service, [row.host_a, row.host_b]);
  if (!row.starts_at) return shapeMatch(row, hosts);
  const txs = await windowTxs(service, row);
  const [topA, topB] = await Promise.all([
    rankGifters(
      service,
      txs.filter((t) => t.recipient_id === row.host_a),
      3
    ),
    rankGifters(
      service,
      txs.filter((t) => t.recipient_id === row.host_b),
      3
    ),
  ]);
  const mvp = row.mvp_user_id
    ? await mvpDisplay(service, txs, row.mvp_user_id)
    : null;
  return shapeMatch(row, hosts, { mvp, topA, topB });
}

/**
 * Close an active match whose clock has run out: winner by the
 * stored scores (a tie stores no winner), MVP from the window's
 * gifts. The conditional update means only the first reader
 * writes it; everyone after reads the stored result.
 */
async function finalizeExpired(
  service: ServiceClient,
  row: LiveMatchRow
): Promise<LiveMatchRow> {
  if (row.status !== 'active' || !row.ends_at) return row;
  if (new Date(row.ends_at).getTime() > Date.now()) return row;
  const winner =
    Number(row.score_a) === Number(row.score_b)
      ? null
      : Number(row.score_a) > Number(row.score_b)
        ? row.host_a
        : row.host_b;
  const txs = await windowTxs(service, row);
  const mvp = mvpSenderId(txs);
  const { data: updated } = await service
    .from('live_matches')
    .update({
      status: 'ended',
      winner_id: winner,
      mvp_user_id: mvp,
      decided_at: new Date().toISOString(),
    })
    .eq('id', row.id)
    .eq('status', 'active')
    .select(MATCH_SELECT)
    .maybeSingle();
  return (updated as LiveMatchRow | null) ?? {
    ...row,
    status: 'ended',
    winner_id: winner,
    mvp_user_id: mvp,
    decided_at: new Date().toISOString(),
  };
}

/** Is either user already playing an active match anywhere? */
async function inActiveMatch(
  service: ServiceClient,
  userIds: string[]
): Promise<boolean> {
  const { data } = await service
    .from('live_matches')
    .select('id')
    .eq('status', 'active')
    .or(
      userIds
        .map((id) => `host_a.eq.${id},host_b.eq.${id}`)
        .join(',')
    )
    .limit(1);
  return !!data && data.length > 0;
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

  // ---- ?live=1: Companions live now who can be invited --------
  if (req.nextUrl.searchParams.get('live') === '1') {
    const { data: sessions } = await service
      .from('live_sessions')
      .select('id, provider_id, title')
      .eq('status', 'live')
      .neq('provider_id', user.id)
      .order('started_at', { ascending: false })
      .limit(50);
    const rows = (sessions ?? []) as {
      id: string;
      provider_id: string;
      title: string | null;
    }[];
    const companions: {
      userId: string;
      sessionId: string;
      name: string;
      avatar: string | null;
      title: string;
    }[] = [];
    if (rows.length > 0) {
      const hosts = await hostInfoMap(
        service,
        rows.map((r) => r.provider_id)
      );
      const { data: busy } = await service
        .from('live_matches')
        .select('host_a, host_b')
        .eq('status', 'active');
      const busyIds = new Set(
        (busy ?? []).flatMap((m) => [
          (m as { host_a: string }).host_a,
          (m as { host_b: string }).host_b,
        ])
      );
      for (const r of rows) {
        if (busyIds.has(r.provider_id)) continue;
        if (!(await isVerifiedCompanion(service, r.provider_id))) continue;
        const info = hosts.get(r.provider_id);
        companions.push({
          userId: r.provider_id,
          sessionId: r.id,
          name: info?.name ?? 'Companion',
          avatar: info?.avatar ?? null,
          title: r.title ?? 'Live',
        });
      }
    }
    return NextResponse.json(
      { companions },
      { headers: { 'Cache-Control': 'private, no-store' } }
    );
  }

  // ---- ?sessionId=: the room's match, or a redirect -----------
  const sessionId = req.nextUrl.searchParams.get('sessionId');
  if (!sessionId) {
    return NextResponse.json({ error: 'Missing session.' }, { status: 400 });
  }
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

  const { data: rows } = await service
    .from('live_matches')
    .select(MATCH_SELECT)
    .eq('session_id', session.id)
    .order('created_at', { ascending: false })
    .limit(5);
  let match: LiveMatchRow | null = null;
  for (const raw of (rows ?? []) as LiveMatchRow[]) {
    if (raw.status === 'pending') {
      match = raw;
      break;
    }
    if (raw.status === 'active') {
      match = await finalizeExpired(service, raw);
      break;
    }
    if (
      (raw.status === 'ended' || raw.status === 'forfeited') &&
      raw.decided_at &&
      Date.now() - new Date(raw.decided_at).getTime() <= 60_000
    ) {
      match = raw;
      break;
    }
  }
  if (match) {
    return NextResponse.json(
      { match: await shapeFull(service, match) },
      { headers: { 'Cache-Control': 'private, no-store' } }
    );
  }

  // No match of its own: if this session's host joined a match
  // in another room, her end screen needs the way there.
  const { data: away } = await service
    .from('live_matches')
    .select(MATCH_SELECT)
    .eq('host_b', session.provider_id)
    .in('status', ['pending', 'active', 'ended', 'forfeited'])
    .gt('created_at', new Date(Date.now() - 2 * 3600_000).toISOString())
    .order('created_at', { ascending: false })
    .limit(1);
  const awayRow = (away ?? [])[0] as LiveMatchRow | undefined;
  if (awayRow) {
    const hosts = await hostInfoMap(service, [awayRow.host_a]);
    return NextResponse.json(
      {
        match: null,
        redirect: {
          sessionId: awayRow.session_id,
          hostName: hosts.get(awayRow.host_a)?.name ?? 'Companion',
        },
      },
      { headers: { 'Cache-Control': 'private, no-store' } }
    );
  }
  return NextResponse.json(
    { match: null },
    { headers: { 'Cache-Control': 'private, no-store' } }
  );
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
    sessionId?: string;
    matchId?: string;
    targetUserId?: string;
    targetUsername?: string;
    durationMinutes?: number;
  };
  const { action } = body;
  if (!action) {
    return NextResponse.json({ error: 'Missing fields.' }, { status: 400 });
  }
  const service = serviceDb();

  // ---- invite: the room host challenges a live Companion ------
  if (action === 'invite') {
    if (!body.sessionId) {
      return NextResponse.json({ error: 'Missing session.' }, { status: 400 });
    }
    const session = await loadSession(service, body.sessionId);
    if (!session) {
      return NextResponse.json({ error: 'Live not found.' }, { status: 404 });
    }
    if (session.provider_id !== user.id) {
      return NextResponse.json(
        { error: 'Only the host can start a match.' },
        { status: 403 }
      );
    }
    if (session.status !== 'live') {
      return NextResponse.json({ error: 'This live has ended.' }, { status: 400 });
    }
    if (session.access_mode !== 'public' || (session.ticket_coins ?? 0) > 0) {
      return NextResponse.json(
        { error: 'Matches run in Open Live rooms only.' },
        { status: 400 }
      );
    }
    const minutes = (MATCH_DURATIONS_MINUTES as readonly number[]).includes(
      Number(body.durationMinutes)
    )
      ? Number(body.durationMinutes)
      : await readMatchDefaultMinutes(service);

    // Resolve the target, by id or by username.
    let targetId: string | null = null;
    if (body.targetUserId) {
      targetId = body.targetUserId;
    } else if (body.targetUsername) {
      const uname = body.targetUsername.trim().replace(/^@/, '').toLowerCase();
      const { data: target } = await service
        .from('profiles')
        .select('id')
        .eq('username', uname)
        .maybeSingle();
      targetId = (target as { id: string } | null)?.id ?? null;
      if (!targetId) {
        return NextResponse.json(
          { error: 'No Companion found with that username.' },
          { status: 404 }
        );
      }
    }
    if (!targetId) {
      return NextResponse.json({ error: 'Pick a Companion.' }, { status: 400 });
    }
    if (targetId === user.id) {
      return NextResponse.json(
        { error: 'You cannot invite yourself.' },
        { status: 400 }
      );
    }
    if (!(await isVerifiedCompanion(service, targetId))) {
      return NextResponse.json(
        { error: 'Matches are between verified Companions.' },
        { status: 400 }
      );
    }
    const { data: targetSessions } = await service
      .from('live_sessions')
      .select('id, livekit_room, provider_id, status')
      .eq('provider_id', targetId)
      .eq('status', 'live')
      .order('started_at', { ascending: false })
      .limit(1);
    const targetSession = (targetSessions ?? [])[0] as
      | MatchSession
      | undefined;
    if (!targetSession) {
      return NextResponse.json(
        { error: 'That Companion is not live right now.' },
        { status: 400 }
      );
    }
    if (await inActiveMatch(service, [user.id, targetId])) {
      return NextResponse.json(
        { error: 'One of you is already in a match.' },
        { status: 409 }
      );
    }
    const { data: open } = await service
      .from('live_matches')
      .select('id')
      .eq('session_id', session.id)
      .in('status', ['pending', 'active'])
      .limit(1);
    if (open && open.length > 0) {
      return NextResponse.json(
        { error: 'You already have a match open in this live.' },
        { status: 409 }
      );
    }
    const { data: inserted, error } = await service
      .from('live_matches')
      .insert({
        session_id: session.id,
        host_a: user.id,
        host_b: targetId,
        status: 'pending',
        duration_seconds: minutes * 60,
      })
      .select(MATCH_SELECT)
      .single();
    if (error || !inserted) {
      if (error && (error as { code?: string }).code === '23505') {
        return NextResponse.json(
          { error: 'You already have a match open in this live.' },
          { status: 409 }
        );
      }
      console.error('[live/match] invite insert failed', error);
      return NextResponse.json(
        { error: 'Something went wrong. Try again.' },
        { status: 500 }
      );
    }
    const row = inserted as LiveMatchRow;
    const hosts = await hostInfoMap(service, [user.id, targetId]);
    const myName = hosts.get(user.id)?.name ?? 'A Companion';
    await announce(session, { type: 'invited', matchId: row.id });
    await announce(targetSession, {
      type: 'invite',
      matchId: row.id,
      fromId: user.id,
      fromName: myName,
      durationMinutes: minutes,
      sessionId: session.id,
    });
    void notifyUsers({
      userIds: [targetId],
      type: 'system',
      title: 'Live Match invite',
      body: `${myName} invites you to a Live Match for ${minutes} minutes.`,
      link: `/live/${session.id}`,
    }).catch(() => {});
    return NextResponse.json({ ok: true, match: await shapeFull(service, row) });
  }

  // ---- accept / decline / leave act on one match --------------
  if (action === 'accept' || action === 'decline' || action === 'leave') {
    if (!body.matchId) {
      return NextResponse.json({ error: 'Missing match.' }, { status: 400 });
    }
    const row = await loadMatch(service, body.matchId);
    if (!row) {
      return NextResponse.json({ error: 'Match not found.' }, { status: 404 });
    }
    const session = await loadSession(service, row.session_id);
    if (!session) {
      return NextResponse.json({ error: 'Live not found.' }, { status: 404 });
    }

    if (action === 'decline') {
      if (row.host_b !== user.id) {
        return NextResponse.json(
          { error: 'Only the invited Companion can answer.' },
          { status: 403 }
        );
      }
      if (row.status !== 'pending') {
        return NextResponse.json(
          { error: 'That invite is no longer open.' },
          { status: 409 }
        );
      }
      await service
        .from('live_matches')
        .update({ status: 'declined', decided_at: new Date().toISOString() })
        .eq('id', row.id);
      const hosts = await hostInfoMap(service, [row.host_b]);
      const name = hosts.get(row.host_b)?.name ?? 'Your opponent';
      await announce(session, {
        type: 'declined',
        matchId: row.id,
        message: `${name} is not ready for a match right now.`,
      });
      return NextResponse.json({ ok: true });
    }

    if (action === 'leave') {
      if (row.host_a !== user.id && row.host_b !== user.id) {
        return NextResponse.json(
          { error: 'Only the two hosts can leave a match.' },
          { status: 403 }
        );
      }
      if (row.status !== 'active') {
        return NextResponse.json(
          { error: 'That match is not running.' },
          { status: 409 }
        );
      }
      const winner = row.host_a === user.id ? row.host_b : row.host_a;
      const txs = await windowTxs(service, row);
      const { data: updated } = await service
        .from('live_matches')
        .update({
          status: 'forfeited',
          winner_id: winner,
          mvp_user_id: mvpSenderId(txs),
          decided_at: new Date().toISOString(),
        })
        .eq('id', row.id)
        .eq('status', 'active')
        .select(MATCH_SELECT)
        .maybeSingle();
      const done = (updated as LiveMatchRow | null) ?? row;
      await announce(session, { type: 'ended', matchId: row.id });
      return NextResponse.json({ ok: true, match: await shapeFull(service, done) });
    }

    // accept
    if (row.host_b !== user.id) {
      return NextResponse.json(
        { error: 'Only the invited Companion can accept.' },
        { status: 403 }
      );
    }
    if (row.status !== 'pending') {
      return NextResponse.json(
        { error: 'That invite is no longer open.' },
        { status: 409 }
      );
    }
    if (session.status !== 'live') {
      return NextResponse.json({ error: 'That live has ended.' }, { status: 400 });
    }
    if (await inActiveMatch(service, [user.id])) {
      return NextResponse.json(
        { error: 'You are already in a match.' },
        { status: 409 }
      );
    }
    const startsAt = new Date();
    const endsAt = new Date(startsAt.getTime() + row.duration_seconds * 1000);
    const { data: started, error: startErr } = await service
      .from('live_matches')
      .update({
        status: 'active',
        starts_at: startsAt.toISOString(),
        ends_at: endsAt.toISOString(),
        decided_at: startsAt.toISOString(),
      })
      .eq('id', row.id)
      .eq('status', 'pending')
      .select(MATCH_SELECT)
      .single();
    if (startErr || !started) {
      if (startErr && (startErr as { code?: string }).code === '23505') {
        return NextResponse.json(
          { error: 'You are already in a match.' },
          { status: 409 }
        );
      }
      console.error('[live/match] accept write failed', startErr);
      return NextResponse.json(
        { error: 'Something went wrong. Try again.' },
        { status: 500 }
      );
    }
    const active = started as LiveMatchRow;

    // Her own live ends with a redirect: the packet first (it
    // carries the way over), then the same teardown the end
    // route performs, with ended_reason 'match'.
    const { data: herSessions } = await service
      .from('live_sessions')
      .select(SESSION_SELECT)
      .eq('provider_id', user.id)
      .eq('status', 'live')
      .neq('id', session.id)
      .order('started_at', { ascending: false })
      .limit(1);
    const herSession = (herSessions ?? [])[0] as MatchSession | undefined;
    if (herSession) {
      const hosts = await hostInfoMap(service, [row.host_a]);
      await announce(herSession, {
        type: 'redirect',
        matchId: row.id,
        sessionId: session.id,
        hostName: hosts.get(row.host_a)?.name ?? 'Companion',
      });
      const { error: endErr } = await service
        .from('live_sessions')
        .update({
          status: 'ended',
          ended_at: new Date().toISOString(),
          ended_reason: 'match',
        })
        .eq('id', herSession.id);
      if (endErr) console.error('[live/match] ending her session failed', endErr);
      try {
        await publishToRoom(roomNameFor(herSession), 'system', {
          topic: 'system',
          type: 'ended',
        });
      } catch (e) {
        console.error('[live/match] ended packet failed', e);
      }
      try {
        await deleteRoom(roomNameFor(herSession));
      } catch (e) {
        console.error('[live/match] deleteRoom failed', e);
      }
    }

    // Co-host standing in the inviter's room, through the wave
    // 2 machinery: the accepted live_cohosts row the token
    // route, access gate and money function read, and an
    // accepted live_guest_requests row so her client's guests
    // restore call re-grants publishing on her new connection.
    const { error: coErr } = await service.from('live_cohosts').upsert(
      { session_id: session.id, cohost_id: user.id, status: 'accepted' },
      { onConflict: 'session_id,cohost_id' }
    );
    if (coErr) console.error('[live/match] cohost standing write failed', coErr);
    const { data: openReq } = await service
      .from('live_guest_requests')
      .select('id, kind, status')
      .eq('session_id', session.id)
      .eq('user_id', user.id)
      .in('status', ['pending', 'accepted'])
      .limit(1);
    const openRow = (openReq ?? [])[0] as
      | { id: string; kind: string; status: string }
      | undefined;
    if (!openRow) {
      const { error: reqErr } = await service.from('live_guest_requests').insert({
        session_id: session.id,
        user_id: user.id,
        kind: 'video',
        source: 'invite',
        status: 'accepted',
        decided_at: new Date().toISOString(),
      });
      if (reqErr) console.error('[live/match] guest row write failed', reqErr);
    } else if (openRow.status !== 'accepted' || openRow.kind !== 'video') {
      const { error: reqErr } = await service
        .from('live_guest_requests')
        .update({
          kind: 'video',
          status: 'accepted',
          decided_at: new Date().toISOString(),
        })
        .eq('id', openRow.id);
      if (reqErr) console.error('[live/match] guest row update failed', reqErr);
    }

    await announce(session, { type: 'started', matchId: row.id });
    return NextResponse.json({
      ok: true,
      match: await shapeFull(service, active),
      sessionId: session.id,
    });
  }

  return NextResponse.json({ error: 'Unknown action.' }, { status: 400 });
}
