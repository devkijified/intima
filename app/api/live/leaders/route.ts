import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { createClient as createServiceClient } from '@supabase/supabase-js';
import { sessionLeaders } from '@/lib/live/leaders';

/**
 * GET /api/live/leaders?sessionId=
 * Top gifters for one live session, aggregated on the server.
 *
 * gift_transactions reads are restricted to the parties of each
 * gift (migration 093), so clients can no longer total the room
 * themselves; this endpoint does it with the service client and
 * returns only names, avatars, levels, and totals. Auth required.
 * Cached briefly: the board also updates live from gift packets.
 *
 * The aggregation and the anonymous masking live in
 * lib/live/leaders, shared with /api/live/rankings so the two
 * surfaces can never disagree: anonymous gifts total per real
 * sender for the rank math but display as "A Patron" with no
 * avatar and a synthetic id.
 */
export async function GET(req: NextRequest) {
  try {
    const supabase = createClient();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) {
      return NextResponse.json({ error: 'Sign in required' }, { status: 401 });
    }

    const sessionId = req.nextUrl.searchParams.get('sessionId');
    if (!sessionId) {
      return NextResponse.json({ error: 'sessionId required' }, { status: 400 });
    }

    const service = createServiceClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.SUPABASE_SERVICE_ROLE_KEY!
    );

    const leaders = await sessionLeaders(service, sessionId);

    return NextResponse.json(
      { leaders },
      { headers: { 'Cache-Control': 'private, max-age=2' } }
    );
  } catch (e) {
    console.error('[live/leaders]', e);
    return NextResponse.json({ error: 'Could not load leaders' }, { status: 500 });
  }
}
