import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { serviceDb } from '@/lib/supabase/service';
import { scanForLeaksV2 } from '@/lib/moderation/contactCheck';
import { requireAdult, ageRequiredResponse } from '@/lib/auth/adult';
import { notifyNewMessage } from '@/lib/chat/server';
import { POST_COPY } from '@/lib/content/copy';

/**
 * Mass messages (Phase 4): one message from a Companion to a
 * segment of her members.
 *
 * Segments: all (every effective subscriber), tier (effective
 * subscribers in one tier), expired (members whose subscription
 * lapsed or ended, with no current membership), top_spenders
 * (the 50 members who sent her the most gift coins in the last
 * 30 days).
 *
 * Each recipient gets the message as a normal message in the
 * pair's fan thread (connections kind 'fan'), created lazily on
 * first use. The text is scanned once here, before any thread is
 * touched. Media can be locked with a price; opening it runs
 * through the same unlock_ppv_message function as any locked
 * chat photo. Members who muted this Companion in fan_mutes get
 * the message in their thread but no push, and nothing opens on
 * its own for anyone.
 *
 * Rate limit: 3 sends per Companion per Lagos day, counted on
 * mass_messages rows.
 *
 * GET: her past sends with the report per send: delivered
 * (recipient rows), unlocked (recipients who opened the locked
 * media), earned (her ppv_receive credits for those messages).
 */

const DAILY_LIMIT = 3;
const DAY_MS = 24 * 60 * 60 * 1000;

function lagosDayStartIso(now: Date): string {
  // Africa/Lagos is UTC+1 all year (no daylight saving).
  const lagos = new Date(now.getTime() + 60 * 60 * 1000);
  const startUtc = Date.UTC(
    lagos.getUTCFullYear(),
    lagos.getUTCMonth(),
    lagos.getUTCDate()
  );
  return new Date(startUtc - 60 * 60 * 1000).toISOString();
}

interface SubLite {
  subscriber_id: string;
  status: string;
  current_period_end: string;
  tier_id: string | null;
}

function subIsEffective(row: SubLite, nowMs: number): boolean {
  if (row.status === 'active' || row.status === 'grace') return true;
  if (row.status === 'cancelled') {
    return new Date(row.current_period_end).getTime() > nowMs;
  }
  return false;
}

async function resolveRecipients(
  svc: ReturnType<typeof serviceDb>,
  providerId: string,
  segment: string,
  tierId: string | null
): Promise<string[]> {
  const nowMs = Date.now();
  const { data: subData } = await svc
    .from('subscriptions')
    .select('subscriber_id, status, current_period_end, tier_id')
    .eq('provider_id', providerId)
    .order('created_at', { ascending: false })
    .limit(2000);
  const subs = (subData ?? []) as SubLite[];

  if (segment === 'top_spenders') {
    const since = new Date(nowMs - 30 * DAY_MS).toISOString();
    const { data: gifts } = await svc
      .from('gift_transactions')
      .select('sender_id, coins')
      .eq('host_id', providerId)
      .gte('created_at', since)
      .limit(5000);
    const totals = new Map<string, number>();
    for (const g of (gifts ?? []) as { sender_id: string; coins: number }[]) {
      totals.set(g.sender_id, (totals.get(g.sender_id) ?? 0) + (g.coins ?? 0));
    }
    return Array.from(totals.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 50)
      .map(([id]) => id);
  }

  // One verdict per member: effective wins over expired.
  const effective = new Map<string, SubLite>();
  const expired = new Set<string>();
  for (const s of subs) {
    if (subIsEffective(s, nowMs)) {
      if (!effective.has(s.subscriber_id)) effective.set(s.subscriber_id, s);
    } else if (s.status === 'lapsed' || s.status === 'cancelled') {
      expired.add(s.subscriber_id);
    }
  }

  if (segment === 'all') return Array.from(effective.keys());
  if (segment === 'tier') {
    // A tier target matches the tier itself; members on a legacy
    // row with no tier count as tier 1.
    let rank = 1;
    if (tierId) {
      const { data: tierRow } = await svc
        .from('sub_tiers')
        .select('rank')
        .eq('id', tierId)
        .maybeSingle();
      if (tierRow) rank = (tierRow as { rank: number }).rank;
    }
    const out: string[] = [];
    for (const [memberId, s] of Array.from(effective.entries())) {
      if (rank === 1 && (!s.tier_id || s.tier_id === tierId)) out.push(memberId);
      else if (s.tier_id === tierId) out.push(memberId);
    }
    return out;
  }
  // expired: ended members who are not currently effective.
  return Array.from(expired).filter((id) => !effective.has(id));
}

export async function GET() {
  try {
    const supabase = createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) {
      return NextResponse.json({ error: 'Sign in required' }, { status: 401 });
    }
    const svc = serviceDb();
    const { data: sends } = await svc
      .from('mass_messages')
      .select('id, segment, tier_id, body, media_path, media_type, ppv_price_coins, recipient_count, created_at')
      .eq('provider_id', user.id)
      .order('created_at', { ascending: false })
      .limit(30);
    const rows = (sends ?? []) as {
      id: string; segment: string; tier_id: string | null; body: string;
      media_path: string | null; media_type: string | null;
      ppv_price_coins: number | null; recipient_count: number; created_at: string;
    }[];

    const report = [];
    for (const send of rows) {
      const { data: recips } = await svc
        .from('mass_message_recipients')
        .select('user_id, message_id')
        .eq('mass_id', send.id);
      const recipRows = (recips ?? []) as { user_id: string; message_id: string | null }[];
      let unlocked = 0;
      let earned = 0;
      const messageIds = recipRows
        .map((r) => r.message_id)
        .filter((m): m is string => !!m);
      if (messageIds.length > 0) {
        const { data: msgs } = await svc
          .from('messages')
          .select('id, unlocked_by')
          .in('id', messageIds);
        const unlockedRefs: string[] = [];
        for (const m of (msgs ?? []) as { id: string; unlocked_by: string[] | null }[]) {
          for (const uid of m.unlocked_by ?? []) {
            unlocked += 1;
            unlockedRefs.push(`${m.id}:${uid}`);
          }
        }
        if (unlockedRefs.length > 0) {
          const { data: ledger } = await svc
            .from('coin_ledger')
            .select('delta')
            .eq('user_id', user.id)
            .eq('kind', 'ppv_receive')
            .in('ref', unlockedRefs);
          earned = ((ledger ?? []) as { delta: number }[]).reduce(
            (sum, r) => sum + (r.delta ?? 0),
            0
          );
        }
      }
      report.push({
        id: send.id,
        segment: send.segment,
        body: send.body,
        hasMedia: !!send.media_path,
        ppvPriceCoins: send.ppv_price_coins,
        createdAt: send.created_at,
        delivered: recipRows.length,
        unlocked,
        earnedCoins: earned,
      });
    }
    return NextResponse.json({ sends: report });
  } catch (e) {
    console.error('[mass-messages GET]', e);
    return NextResponse.json({ error: 'Could not load your member messages' }, { status: 500 });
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
    if (!(await requireAdult(user.id))) return ageRequiredResponse();

    const svc = serviceDb();
    const { data: profile } = await svc
      .from('profiles')
      .select('role')
      .eq('id', user.id)
      .maybeSingle();
    if (profile?.role !== 'model') {
      return NextResponse.json(
        { error: 'Only companions can message their members' },
        { status: 403 }
      );
    }

    const body = (await req.json().catch(() => null)) as {
      segment?: unknown;
      tierId?: unknown;
      body?: unknown;
      mediaPath?: unknown;
      mediaType?: unknown;
      ppvPriceCoins?: unknown;
    } | null;
    const segment = body?.segment;
    if (segment !== 'all' && segment !== 'tier' && segment !== 'expired' && segment !== 'top_spenders') {
      return NextResponse.json({ error: 'Choose who this goes to.' }, { status: 400 });
    }
    const text = typeof body?.body === 'string' ? body.body.trim().slice(0, 1000) : '';
    const mediaPath =
      typeof body?.mediaPath === 'string' && body.mediaPath ? body.mediaPath : null;
    const mediaType =
      body?.mediaType === 'image' || body?.mediaType === 'video' ? body.mediaType : null;
    if (!text && !mediaPath) {
      return NextResponse.json({ error: 'Write a message or add a photo first.' }, { status: 400 });
    }
    if (mediaPath && !mediaPath.startsWith(`${user.id}/`)) {
      return NextResponse.json(
        { error: 'That file is not in your own uploads.' },
        { status: 400 }
      );
    }
    let ppvPriceCoins: number | null = null;
    if (mediaPath && typeof body?.ppvPriceCoins === 'number' && body.ppvPriceCoins > 0) {
      ppvPriceCoins = Math.round(body.ppvPriceCoins);
    }

    // One scan for the whole send, before any thread is touched.
    if (text && !scanForLeaksV2(text).clean) {
      return NextResponse.json(
        { error: 'That message cannot be sent. Please remove any contact details and try again.' },
        { status: 400 }
      );
    }

    // Rate limit: 3 a day, Lagos days.
    const now = new Date();
    const { count: todayCount } = await svc
      .from('mass_messages')
      .select('id', { count: 'exact', head: true })
      .eq('provider_id', user.id)
      .gte('created_at', lagosDayStartIso(now));
    if ((todayCount ?? 0) >= DAILY_LIMIT) {
      return NextResponse.json({ error: POST_COPY.massLimit }, { status: 429 });
    }

    const tierId = typeof body?.tierId === 'string' ? body.tierId : null;
    const recipients = await resolveRecipients(svc, user.id, segment, tierId);
    if (recipients.length === 0) {
      return NextResponse.json(
        { error: 'Nobody is in that group yet.' },
        { status: 400 }
      );
    }

    const { data: mass, error: massErr } = await svc
      .from('mass_messages')
      .insert({
        provider_id: user.id,
        segment,
        tier_id: segment === 'tier' ? tierId : null,
        body: text || (mediaType === 'video' ? 'Video' : 'Photo'),
        media_path: mediaPath,
        media_type: mediaType,
        ppv_price_coins: ppvPriceCoins,
        recipient_count: recipients.length,
      })
      .select('id')
      .single();
    if (massErr) throw massErr;
    const massId = (mass as { id: string }).id;

    // Members who muted her: the message lands, the push does not.
    const { data: muteRows } = await svc
      .from('fan_mutes')
      .select('member_id')
      .eq('provider_id', user.id)
      .in('member_id', recipients);
    const muted = new Set(
      ((muteRows ?? []) as { member_id: string }[]).map((r) => r.member_id)
    );

    let delivered = 0;
    for (const memberId of recipients) {
      // The pair's fan thread, created lazily. The unique index
      // keeps one active fan thread per pair; a conflict means
      // the thread already exists and is read back below.
      const { data: inserted } = await svc
        .from('connections')
        .insert({
          client_id: memberId,
          provider_id: user.id,
          fee_ngn: 0,
          status: 'active',
          kind: 'fan',
          fee_state: 'none',
        })
        .select('id')
        .maybeSingle();
      let threadId = (inserted as { id: string } | null)?.id ?? null;
      if (!threadId) {
        const { data: existingThread } = await svc
          .from('connections')
          .select('id')
          .eq('client_id', memberId)
          .eq('provider_id', user.id)
          .eq('kind', 'fan')
          .eq('status', 'active')
          .maybeSingle();
        threadId = (existingThread as { id: string } | null)?.id ?? null;
      }
      if (!threadId) continue;

      const { data: msg, error: msgErr } = await svc
        .from('messages')
        .insert({
          connection_id: threadId,
          sender_id: user.id,
          body: text || (mediaType === 'video' ? 'Video' : 'Photo'),
          ...(mediaPath
            ? { media_url: mediaPath, media_type: mediaType ?? 'image' }
            : {}),
          ...(ppvPriceCoins ? { ppv_price_coins: ppvPriceCoins } : {}),
        })
        .select('id')
        .single();
      if (msgErr || !msg) continue;
      const messageId = (msg as { id: string }).id;

      await svc.from('mass_message_recipients').insert({
        mass_id: massId,
        user_id: memberId,
        message_id: messageId,
      });
      delivered += 1;

      if (!muted.has(memberId)) {
        await notifyNewMessage(
          { id: threadId, client_id: memberId, provider_id: user.id },
          user.id,
          mediaPath ? 'photo' : 'text'
        );
      }
    }

    await svc
      .from('mass_messages')
      .update({ recipient_count: delivered })
      .eq('id', massId);

    return NextResponse.json({
      ok: true,
      massId,
      delivered,
      note: POST_COPY.massSent(delivered),
    });
  } catch (e) {
    console.error('[mass-messages POST]', e);
    return NextResponse.json({ error: 'Could not send that message' }, { status: 500 });
  }
}
