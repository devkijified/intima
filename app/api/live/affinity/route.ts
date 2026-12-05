import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { serviceDb } from '@/lib/supabase/service';
import {
  markNotInterested,
  refreshAffinityPair,
} from '@/lib/live/affinity';

/**
 * POST /api/live/affinity
 * The client side of per-viewer ranking (Phase 2, item 2.2).
 * Body: { hostId, action, language? } where action is 'follow',
 * 'unfollow', or 'not_interested'.
 *
 * Follows themselves are written by the client straight to
 * broadcast_follows (the useFollow hook); this route only keeps
 * the ranking signals honest afterwards: a follow or unfollow
 * refreshes the pair, and a not interested tap stores the strong
 * negative signal at once. The refresh is best effort: the daily
 * affinity cron recomputes from the source tables regardless, so
 * a missed call here never leaves a stale score for long.
 */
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
    const hostId = body.hostId as string | undefined;
    const action = body.action as string | undefined;
    const language =
      typeof body.language === 'string' ? body.language.slice(0, 35) : null;
    if (!hostId || typeof hostId !== 'string') {
      return NextResponse.json({ error: 'hostId required' }, { status: 400 });
    }
    if (hostId === user.id) {
      return NextResponse.json({ success: true, skipped: true });
    }
    if (
      action !== 'follow' &&
      action !== 'unfollow' &&
      action !== 'not_interested'
    ) {
      return NextResponse.json({ error: 'Unknown action' }, { status: 400 });
    }

    const service = serviceDb();
    if (action === 'not_interested') {
      await markNotInterested(service, user.id, hostId, language);
    } else {
      await refreshAffinityPair(service, user.id, hostId, {
        language,
        clearNotInterested: action === 'follow',
      });
    }
    return NextResponse.json({ success: true });
  } catch (e) {
    console.error('[live/affinity]', e);
    return NextResponse.json(
      { error: 'Could not save that just now' },
      { status: 500 }
    );
  }
}
