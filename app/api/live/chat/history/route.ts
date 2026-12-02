import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { serviceDb } from '@/lib/supabase/service';
import { resolveLiveAccess } from '@/lib/live/access';

/**
 * GET /api/live/chat/history?sessionId=
 * The last 30 recorded chat messages for a live session, oldest
 * first, so a late joiner lands in a room that already has a
 * conversation in it. Same access gate as chat sending; deleted
 * messages never come back. Each message is shaped exactly like
 * the live 'chat' packet, with display data resolved server-side.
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

    const service = serviceDb();
    const { data: session } = await service
      .from('live_sessions')
      .select('id, provider_id, status, is_public, price_ngn, ticket_coins, fans_free, access_mode, livekit_room')
      .eq('id', sessionId)
      .single();
    if (!session) {
      return NextResponse.json({ error: 'Stream not found' }, { status: 404 });
    }

    const access = await resolveLiveAccess(service, session, user.id);
    if (!access.allowed) {
      return NextResponse.json(
        { error: 'You do not have access to this live.' },
        { status: 403 }
      );
    }

    const { data: rows } = await service
      .from('live_chat_log')
      .select('message_id, sender_id, body, created_at')
      .eq('session_id', sessionId)
      .eq('deleted', false)
      .order('created_at', { ascending: false })
      .limit(30);
    const ordered = [...(rows ?? [])].reverse();
    if (ordered.length === 0) {
      return NextResponse.json({ messages: [] });
    }

    // Resolve every sender's display in bulk: profiles, VIP tiers,
    // fan levels with this host, and fan badges.
    const senderIds = [...new Set(ordered.map((r) => r.sender_id as string))];
    const [profs, stats, fanRows, subs, modRows] = await Promise.all([
      service
        .from('profiles')
        .select('id, display_name, full_name, avatar_url')
        .in('id', senderIds),
      service.from('gifter_stats').select('user_id, level').in('user_id', senderIds),
      service
        .from('fan_points')
        .select('user_id, level')
        .eq('host_id', session.provider_id)
        .in('user_id', senderIds),
      service
        .from('subscriptions')
        .select('subscriber_id, status, current_period_end')
        .eq('provider_id', session.provider_id)
        .in('subscriber_id', senderIds),
      service
        .from('live_moderators')
        .select('user_id')
        .eq('host_id', session.provider_id)
        .in('user_id', senderIds),
    ]);

    const nameById = new Map<string, { name: string; avatar: string | null }>();
    for (const p of (profs.data ?? []) as {
      id: string;
      display_name: string | null;
      full_name: string | null;
      avatar_url: string | null;
    }[]) {
      nameById.set(p.id, {
        name: p.display_name || p.full_name || 'Guest',
        avatar: p.avatar_url ?? null,
      });
    }
    const tierById = new Map<string, number>();
    for (const s of (stats.data ?? []) as { user_id: string; level: number }[]) {
      tierById.set(s.user_id, s.level);
    }
    const fanLevelById = new Map<string, number>();
    for (const f of (fanRows.data ?? []) as { user_id: string; level: number }[]) {
      fanLevelById.set(f.user_id, f.level);
    }
    const nowMs = Date.now();
    const fanIds = new Set<string>();
    for (const s of (subs.data ?? []) as {
      subscriber_id: string;
      status: string;
      current_period_end: string;
    }[]) {
      if (
        s.status === 'active' ||
        (s.status === 'cancelled' &&
          new Date(s.current_period_end).getTime() > nowMs)
      ) {
        fanIds.add(s.subscriber_id);
      }
    }
    const modIds = new Set<string>();
    for (const m of (modRows.data ?? []) as { user_id: string }[]) {
      modIds.add(m.user_id);
    }
    const messages = ordered.map((r) => {
      const display = nameById.get(r.sender_id as string);
      const fan = fanIds.has(r.sender_id as string);
      return {
        topic: 'chat',
        id: r.message_id as string,
        uid: r.sender_id as string,
        name: display?.name ?? 'Guest',
        avatar: display?.avatar ?? null,
        tier: tierById.get(r.sender_id as string) ?? 1,
        level: fanLevelById.get(r.sender_id as string) ?? (fan ? 10 : 1),
        fan,
        mod: modIds.has(r.sender_id as string),
        body: r.body as string,
        ts: new Date(r.created_at as string).getTime(),
      };
    });

    return NextResponse.json({ messages });
  } catch (e) {
    console.error('[live/chat/history]', e);
    return NextResponse.json({ error: 'History failed' }, { status: 500 });
  }
}
