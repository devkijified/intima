import { NextRequest, NextResponse } from 'next/server';
import { GET as matchGET } from '../match/route';

/**
 * DEPRECATED alias (Phase 3 wave 3): PK battles are Live
 * Matches now. This route survives one release so a client
 * still holding the old build reads something sane instead of
 * an error.
 *
 * GET is a thin reshape of GET /api/live/match?sessionId= into
 * the old battle shape, where the shape still maps. The mapping
 * is lossy by construction: a match runs inside ONE room (the
 * inviter's), so both sides report that session, and the winner
 * is a host, not a session; winnerSessionId names the match
 * room whenever there is a winner, and the opponent block names
 * the other host in that same room. POST no longer starts
 * anything: matches begin from the match section of the live
 * controls, through /api/live/match.
 */

interface MatchHostInfo {
  id: string;
  name: string;
  avatar: string | null;
}

interface MatchState {
  id: string;
  sessionId: string;
  status: string;
  hostA: MatchHostInfo;
  hostB: MatchHostInfo;
  startsAt: string | null;
  endsAt: string | null;
  scoreA: number;
  scoreB: number;
  winnerId: string | null;
}

export async function GET(req: NextRequest) {
  const res = await matchGET(req);
  const j = (await res.json().catch(() => ({}))) as {
    match?: MatchState | null;
    error?: string;
  };
  if (!res.ok) {
    return NextResponse.json(
      { error: j.error ?? 'Could not load PK battle' },
      { status: res.status }
    );
  }
  const m = j.match ?? null;
  // The old shape only knew running and finished battles; a
  // pending invite or a declined one reads as no battle.
  if (!m || (m.status !== 'active' && m.status !== 'ended' && m.status !== 'forfeited')) {
    return NextResponse.json({ battle: null });
  }
  // The queried session is the match room by construction (a
  // query for the other host's old session reads as a redirect
  // in the match route, not a match), so the caller is side A
  // and the opponent is host B.
  const opponent = m.hostB;
  return NextResponse.json({
    battle: {
      id: m.id,
      sessionA: m.sessionId,
      sessionB: m.sessionId,
      startsAt: m.startsAt,
      endsAt: m.endsAt,
      status: m.status === 'active' ? 'active' : 'finished',
      winnerSessionId: m.winnerId ? m.sessionId : null,
      scores: { a: m.scoreA, b: m.scoreB },
      mineIsA: true,
      opponent: {
        sessionId: m.sessionId,
        hostId: opponent.id,
        hostName: opponent.name,
        title: '',
      },
    },
  });
}

export async function POST() {
  return NextResponse.json(
    {
      error:
        'PK battles are Live Matches now. Start one from the match section of your live controls.',
    },
    { status: 410 }
  );
}
