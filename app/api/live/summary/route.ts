import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { serviceDb } from '@/lib/supabase/service';
import { sessionSummary, type SessionRow } from '@/lib/live/summary';

/**
 * GET /api/live/summary?sessionId=
 * The host's end-of-live summary (Phase 5 wave 2): duration,
 * peak and unique viewers, likes, the followers and fan club
 * members who joined during the live, gift money with the host
 * net read from coin_ledger itself, top gifters with the shared
 * leaders masking, the live's best minute, and her next
 * scheduled live. The computation lives in lib/live/summary and
 * is shared with the Live Center, so the numbers can never
 * drift between the two surfaces.
 *
 * Auth: the session's own host only. Reads run on the service
 * client after that check, because gift_transactions and the
 * ledger are parties-only under RLS.
 */
export async function GET(req: NextRequest) {
  try {
    const supabase = createClient();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) {
      return NextResponse.json({ error: 'Sign in required' }, { status: 401 });
    }
    const sessionId =
      req.nextUrl.searchParams.get('sessionId') ?? req.nextUrl.searchParams.get('id');
    if (!sessionId) {
      return NextResponse.json({ error: 'sessionId required' }, { status: 400 });
    }

    const service = serviceDb();
    const { data: session } = await service
      .from('live_sessions')
      .select('id, provider_id, title, status, started_at, ended_at, peak_viewers, like_count')
      .eq('id', sessionId)
      .maybeSingle();
    if (!session) {
      return NextResponse.json({ error: 'Stream not found' }, { status: 404 });
    }
    if ((session as SessionRow).provider_id !== user.id) {
      return NextResponse.json(
        { error: 'Only the host can read this summary.' },
        { status: 403 }
      );
    }

    const { data: host } = await service
      .from('profiles')
      .select('display_name, gender')
      .eq('id', user.id)
      .maybeSingle();

    const summary = await sessionSummary(service, session as SessionRow);
    return NextResponse.json({
      summary,
      host: {
        name: (host as { display_name?: string | null } | null)?.display_name ?? 'Companion',
        gender: (host as { gender?: string | null } | null)?.gender ?? null,
      },
    });
  } catch (e) {
    console.error('[live/summary]', e);
    return NextResponse.json({ error: 'Could not load the summary' }, { status: 500 });
  }
}
