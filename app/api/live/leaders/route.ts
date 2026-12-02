import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { createClient as createServiceClient } from '@supabase/supabase-js';
import { ANON_PATRON_NAME } from '@/lib/live/access';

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
 * Anonymous gifts are totalled per real sender for the rank math
 * but displayed masked: the entry is named "A Patron", carries no
 * avatar, and its userId is a synthetic per-response key, so an
 * anonymous patron's identity never leaves this endpoint. A
 * sender's public gifts keep their normal named entry; the two
 * never merge, so the named total can never reveal the masked
 * one.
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

    const { data: txs, error: txErr } = await service
      .from('gift_transactions')
      .select('sender_id, coin_cost, anonymous')
      .eq('session_id', sessionId)
      .order('created_at', { ascending: false })
      .limit(5000);
    if (txErr) throw txErr;

    // Two buckets per sender: public gifts under their name, and
    // anonymous gifts under a masked key. Both total exactly; the
    // masked bucket is keyed by the real id only inside this
    // request, for the rank math.
    const totals = new Map<string, { coins: number; gifts: number }>();
    const anonTotals = new Map<string, { coins: number; gifts: number }>();
    for (const t of (txs ?? []) as {
      sender_id: string;
      coin_cost: number;
      anonymous?: boolean | null;
    }[]) {
      const bucket = t.anonymous ? anonTotals : totals;
      const cur = bucket.get(t.sender_id) ?? { coins: 0, gifts: 0 };
      cur.coins += t.coin_cost;
      cur.gifts += 1;
      bucket.set(t.sender_id, cur);
    }

    const ids = [...new Set([...totals.keys(), ...anonTotals.keys()])];
    if (ids.length === 0) {
      return NextResponse.json(
        { leaders: [] },
        { headers: { 'Cache-Control': 'private, max-age=2' } }
      );
    }

    const [{ data: profs }, { data: stats }] = await Promise.all([
      service.from('profiles').select('id, display_name, avatar_url').in('id', ids),
      service.from('gifter_stats').select('user_id, level').in('user_id', ids),
    ]);
    const names = new Map<string, string>();
    const avatars = new Map<string, string | null>();
    for (const p of (profs ?? []) as { id: string; display_name: string | null; avatar_url: string | null }[]) {
      names.set(p.id, p.display_name ?? 'Someone');
      avatars.set(p.id, p.avatar_url ?? null);
    }
    const levels = new Map<string, number>();
    for (const s of (stats ?? []) as { user_id: string; level: number }[]) {
      levels.set(s.user_id, s.level);
    }

    const named = [...totals.keys()].map((id) => ({
      userId: id,
      name: names.get(id) ?? 'Someone',
      coins: totals.get(id)!.coins,
      gifts: totals.get(id)!.gifts,
      level: levels.get(id) ?? 1,
      avatar: avatars.get(id) ?? null,
    }));
    // Masked entries: no name, no avatar, no real id. The level
    // (the VIP tier) still shows, as the pack asks: an anonymous
    // patron appears as "A Patron" with their tier.
    const masked = [...anonTotals.keys()].map((id, i) => ({
      userId: `patron-${i + 1}`,
      name: ANON_PATRON_NAME,
      coins: anonTotals.get(id)!.coins,
      gifts: anonTotals.get(id)!.gifts,
      level: levels.get(id) ?? 1,
      avatar: null as string | null,
    }));
    const leaders = [...named, ...masked]
      .sort((a, b) => b.coins - a.coins)
      .slice(0, 10);

    return NextResponse.json(
      { leaders },
      { headers: { 'Cache-Control': 'private, max-age=2' } }
    );
  } catch (e) {
    console.error('[live/leaders]', e);
    return NextResponse.json({ error: 'Could not load leaders' }, { status: 500 });
  }
}
