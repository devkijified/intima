import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { serviceDb } from '@/lib/supabase/service';
import { hasEffectiveSubscription } from '@/lib/live/access';
import {
  finalizeReplay,
  REPLAY_BUCKET,
  type ReplayRow,
} from '@/lib/live/egress';
import { LIVE_COPY } from '@/lib/live/copy';

/**
 * /api/live/replay
 *
 * GET ?hostId= lists a Companion's ready replays (public
 * metadata only, never a URL) for her profile strip.
 *
 * GET ?id= (or ?sessionId=) returns one replay's metadata plus
 * the caller's access standing:
 *   host         the replay is hers
 *   free         a free replay, signed in and age confirmed
 *   fans         a fan club replay and she is an effective member
 *   fans_needed  a fan club replay and she is not a member yet
 *   coins_held   a priced replay she has already paid for
 *   coins_needed a priced replay she has not paid for
 *   age_required signed in but 18 or over is not confirmed yet
 *   signed_out   no session at all
 * GET ?id=&play=1 answers { url } with a ten minute signed
 * storage URL only when that standing grants playback, else
 * the same standing with a 403.
 *
 * Before either single read answers, a row still 'recording'
 * whose session has ended gets one lazy finalize attempt
 * against LiveKit, so playback never waits on the webhook
 * (which may not be registered yet).
 *
 * POST { id, idempotencyKey? } buys a priced replay through
 * public.buy_live_replay (migration 104) with the USER client,
 * exactly like the ticket route buys through buy_live_ticket:
 * the function is the only money mover.
 */

const REPLAY_COLS =
  'id, session_id, host_id, egress_id, storage_path, status, duration_seconds, mode, coins, created_at, ready_at';

type ReplayAccess =
  | 'host'
  | 'free'
  | 'fans'
  | 'fans_needed'
  | 'coins_held'
  | 'coins_needed'
  | 'age_required'
  | 'signed_out';

const PLAYABLE: ReplayAccess[] = ['host', 'free', 'fans', 'coins_held'];

interface ReplayResult {
  purchase_id: string | null;
  replay_id: string;
  user_id: string;
  coins: number;
  platform_coins?: number;
  host_coins?: number;
  already_held?: boolean;
  idempotent_replay?: boolean;
}

function mapReplayError(message: string): { status: number; error: string } {
  if (message.includes('insufficient_balance')) {
    return { status: 402, error: LIVE_COPY.notEnoughCoins };
  }
  if (message.includes('replay_not_found')) {
    return { status: 404, error: 'Replay not found' };
  }
  if (message.includes('replay_not_ready')) {
    return { status: 409, error: 'This replay is not ready yet.' };
  }
  if (message.includes('replay_not_for_sale')) {
    return { status: 400, error: 'This replay does not need a payment.' };
  }
  if (message.includes('not_signed_in')) {
    return { status: 401, error: 'Sign in required' };
  }
  return { status: 500, error: 'Replay purchase failed' };
}

async function loadReplay(
  svc: ReturnType<typeof serviceDb>,
  id: string | null,
  sessionId: string | null
): Promise<ReplayRow | null> {
  const query = svc.from('live_replays').select(REPLAY_COLS);
  const { data } = id
    ? await query.eq('id', id).maybeSingle()
    : await query.eq('session_id', sessionId ?? '').maybeSingle();
  return (data as unknown as ReplayRow | null) ?? null;
}

export async function GET(req: NextRequest) {
  try {
    const svc = serviceDb();
    const params = req.nextUrl.searchParams;
    const hostId = params.get('hostId');

    // Profile strip listing: ready replays only, public shape.
    if (hostId) {
      const { data } = await svc
        .from('live_replays')
        .select(
          'id, session_id, host_id, status, duration_seconds, mode, coins, created_at, ready_at, live_sessions(title, started_at)'
        )
        .eq('host_id', hostId)
        .eq('status', 'ready')
        .order('created_at', { ascending: false })
        .limit(20);
      const replays = (data ?? []).map((row) => {
        const r = row as unknown as {
          id: string;
          session_id: string;
          duration_seconds: number | null;
          mode: string;
          coins: number;
          created_at: string;
          live_sessions: { title: string | null; started_at: string | null } | null;
        };
        return {
          id: r.id,
          sessionId: r.session_id,
          title: r.live_sessions?.title ?? 'Live replay',
          startedAt: r.live_sessions?.started_at ?? r.created_at,
          durationSeconds: r.duration_seconds,
          mode: r.mode,
          coins: r.coins,
        };
      });
      return NextResponse.json({ replays });
    }

    const id = params.get('id');
    const sessionId = params.get('sessionId');
    if (!id && !sessionId) {
      return NextResponse.json(
        { error: 'id, sessionId or hostId required' },
        { status: 400 }
      );
    }

    let replay = await loadReplay(svc, id, sessionId);
    if (!replay) {
      return NextResponse.json({ error: 'Replay not found' }, { status: 404 });
    }

    const { data: session } = await svc
      .from('live_sessions')
      .select('id, title, started_at, status')
      .eq('id', replay.session_id)
      .maybeSingle();
    const sessionRow = session as {
      title: string | null;
      started_at: string | null;
      status: string;
    } | null;

    // Lazy finalize: the recording may have landed while the
    // webhook is still unregistered. One attempt, best effort.
    if (replay.status === 'recording' && sessionRow?.status === 'ended') {
      try {
        replay = await finalizeReplay(svc, replay);
      } catch (e) {
        console.error('[live/replay] lazy finalize failed', e);
      }
    }

    const { data: host } = await svc
      .from('profiles')
      .select('display_name, full_name, avatar_url, username')
      .eq('id', replay.host_id)
      .maybeSingle();
    const hostRow = host as {
      display_name: string | null;
      full_name: string | null;
      avatar_url: string | null;
      username: string | null;
    } | null;

    const supabase = createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();

    let access: ReplayAccess;
    if (!user) {
      access = 'signed_out';
    } else if (user.id === replay.host_id) {
      access = 'host';
    } else {
      const { data: profile } = await svc
        .from('profiles')
        .select('age_confirmed_at')
        .eq('id', user.id)
        .maybeSingle();
      const ageConfirmed = !!(profile as { age_confirmed_at?: string | null } | null)
        ?.age_confirmed_at;
      if (!ageConfirmed) {
        access = 'age_required';
      } else if (replay.mode === 'free') {
        access = 'free';
      } else if (replay.mode === 'fans') {
        access = (await hasEffectiveSubscription(svc, user.id, replay.host_id))
          ? 'fans'
          : 'fans_needed';
      } else {
        const { data: purchase } = await svc
          .from('live_replay_purchases')
          .select('id')
          .eq('replay_id', replay.id)
          .eq('user_id', user.id)
          .maybeSingle();
        access = purchase ? 'coins_held' : 'coins_needed';
      }
    }

    const payload = {
      replay: {
        id: replay.id,
        sessionId: replay.session_id,
        hostId: replay.host_id,
        status: replay.status,
        durationSeconds: replay.duration_seconds,
        mode: replay.mode,
        coins: replay.coins,
        createdAt: replay.created_at,
        readyAt: replay.ready_at,
        title: sessionRow?.title ?? 'Live replay',
        startedAt: sessionRow?.started_at ?? replay.created_at,
        host: {
          name: hostRow?.display_name || hostRow?.full_name || 'Companion',
          avatar: hostRow?.avatar_url ?? null,
          username: hostRow?.username ?? null,
        },
      },
      access,
      price: replay.mode === 'coins' ? replay.coins : 0,
    };

    if (params.get('play') === '1') {
      if (replay.status !== 'ready' || !replay.storage_path) {
        return NextResponse.json(
          { error: 'This replay is not ready yet.', ...payload },
          { status: 409 }
        );
      }
      if (!PLAYABLE.includes(access)) {
        return NextResponse.json(
          { error: 'This replay is not open to you yet.', ...payload },
          { status: 403 }
        );
      }
      const { data: signed, error } = await svc.storage
        .from(REPLAY_BUCKET)
        .createSignedUrl(replay.storage_path, 600);
      if (error || !signed?.signedUrl) {
        console.error('[live/replay] signed url failed', error);
        return NextResponse.json(
          { error: 'Could not open this replay. Please try again.' },
          { status: 500 }
        );
      }
      return NextResponse.json({ url: signed.signedUrl });
    }

    return NextResponse.json(payload);
  } catch (e) {
    console.error('[live/replay]', e);
    return NextResponse.json(
      { error: 'Could not read this replay' },
      { status: 500 }
    );
  }
}

export async function POST(req: NextRequest) {
  try {
    const supabase = createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) {
      return NextResponse.json({ error: 'Sign in required' }, { status: 401 });
    }

    const body = await req.json().catch(() => ({}));
    const replayId = body.id as string | undefined;
    if (!replayId) {
      return NextResponse.json({ error: 'id required' }, { status: 400 });
    }
    const idempotencyKey =
      typeof body.idempotencyKey === 'string' && body.idempotencyKey
        ? body.idempotencyKey
        : null;

    const { data: rpcData, error: rpcErr } = await supabase.rpc('buy_live_replay', {
      p_replay_id: replayId,
      p_idempotency_key: idempotencyKey,
    });
    if (rpcErr) {
      const mapped = mapReplayError(String(rpcErr.message ?? ''));
      if (mapped.status === 500) console.error('[live/replay]', rpcErr);
      return NextResponse.json({ error: mapped.error }, { status: mapped.status });
    }
    const result = rpcData as unknown as ReplayResult;

    const { data: bal } = await supabase
      .from('coin_balances')
      .select('balance')
      .eq('user_id', user.id)
      .maybeSingle();

    return NextResponse.json({
      success: true,
      purchaseId: result.purchase_id,
      coins: result.coins,
      alreadyHeld: result.already_held === true || result.idempotent_replay === true,
      newBalance: (bal as { balance?: number } | null)?.balance ?? null,
    });
  } catch (e) {
    console.error('[live/replay]', e);
    return NextResponse.json(
      { error: 'Replay purchase failed' },
      { status: 500 }
    );
  }
}
