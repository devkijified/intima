import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { createClient as createServiceClient } from '@supabase/supabase-js';

/**
 * GET /api/earnings
 * The Companion business view (Standards Phase 5): earnings by
 * source from the creator_earnings_daily view, pending versus
 * available under the payout hold window, subscriber analytics,
 * and per-post and per-live-session stats where the data exists.
 *
 * GET /api/earnings?format=csv&month=YYYY-MM downloads the
 * monthly statement as CSV: one row per day and source, plus the
 * month's cash-outs. Without a month it returns the current
 * month. There is no PDF path in the repo, so statements are CSV
 * only.
 *
 * Pending versus available: an earning counts as pending until
 * it is payout_hold_days old (the window covers earnings from
 * card-funded coins, which are the reversible ones), then it
 * counts as available. Available is the wallet balance minus
 * what is still pending, never below zero. Cash-out rules do not
 * change: this split is what she sees, the gates stay as they
 * were.
 */

const EARNING_KINDS = [
  'gift_receive',
  'ppv_receive',
  'post_receive',
  'subscription_earning',
  'tip_receive',
  'private_show_receive',
  'contest_prize',
  'creator_referral',
];

const SOURCE_LABELS: Record<string, string> = {
  gifts: 'Gifts',
  tickets: 'Live tickets',
  ppv: 'Paid posts and messages',
  subscriptions: 'Subscriptions',
  tips: 'Tips',
  private_shows: 'Private shows',
  contest_prizes: 'Contest prizes',
  creator_referral: 'Creator referral',
};

function service() {
  return createServiceClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!
  );
}

function csvCell(value: string | number): string {
  const s = String(value);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export async function GET(req: NextRequest) {
  const supabase = createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    return NextResponse.json({ error: 'Sign in required' }, { status: 401 });
  }
  const svc = service();
  const format = req.nextUrl.searchParams.get('format');

  if (format === 'csv') {
    const monthParam = req.nextUrl.searchParams.get('month');
    const now = new Date();
    const month =
      monthParam && /^\d{4}-\d{2}$/.test(monthParam)
        ? monthParam
        : `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
    const start = `${month}-01`;
    const [y, m] = month.split('-').map(Number);
    const endDate = new Date(Date.UTC(y, m, 1));
    const end = endDate.toISOString().slice(0, 10);

    const { data: daily } = await svc
      .from('creator_earnings_daily')
      .select('day, source, coins, events')
      .eq('user_id', user.id)
      .gte('day', start)
      .lt('day', end)
      .order('day', { ascending: true });
    const { data: cashouts } = await svc
      .from('cashout_requests')
      .select('created_at, coins, amount_ngn, status')
      .eq('user_id', user.id)
      .gte('created_at', `${start}T00:00:00Z`)
      .lt('created_at', `${end}T00:00:00Z`)
      .order('created_at', { ascending: true });

    const lines: string[] = [];
    lines.push(`Intima earnings statement,${month}`);
    lines.push('Day,Source,Payments,Coins,Naira');
    let totalCoins = 0;
    for (const row of daily ?? []) {
      totalCoins += Number(row.coins ?? 0);
      lines.push(
        [
          row.day,
          SOURCE_LABELS[row.source as string] ?? row.source,
          row.events,
          row.coins,
          Number(row.coins ?? 0) * 10,
        ]
          .map(csvCell)
          .join(',')
      );
    }
    lines.push(['Total', '', '', totalCoins, totalCoins * 10].map(csvCell).join(','));
    lines.push('');
    lines.push('Cash-outs in the month');
    lines.push('Date,Coins,Naira,Status');
    for (const c of cashouts ?? []) {
      lines.push(
        [
          String(c.created_at).slice(0, 10),
          c.coins,
          c.amount_ngn,
          c.status,
        ]
          .map(csvCell)
          .join(',')
      );
    }
    return new NextResponse(lines.join('\n'), {
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="intima-earnings-${month}.csv"`,
      },
    });
  }

  const now = Date.now();
  const dayMs = 24 * 60 * 60 * 1000;
  const since30 = new Date(now - 30 * dayMs).toISOString();

  const { data: setting } = await svc
    .from('platform_settings')
    .select('value')
    .eq('key', 'payout_hold_days')
    .maybeSingle();
  const holdDaysRaw = Number(setting?.value);
  const holdDays = Number.isFinite(holdDaysRaw) && holdDaysRaw >= 0 ? holdDaysRaw : 3;
  const holdCutoff = new Date(now - holdDays * dayMs).toISOString();

  const [
    balanceRes,
    dailyRes,
    pendingRes,
    subsRes,
    postsRes,
    livesRes,
  ] = await Promise.all([
    svc.from('coin_balances').select('balance').eq('user_id', user.id).maybeSingle(),
    svc
      .from('creator_earnings_daily')
      .select('day, source, coins, events')
      .eq('user_id', user.id),
    svc
      .from('coin_ledger')
      .select('delta')
      .eq('user_id', user.id)
      .in('kind', EARNING_KINDS)
      .gt('delta', 0)
      .gte('created_at', holdCutoff),
    svc
      .from('subscriptions')
      .select('status, created_at, current_period_end, is_trial')
      .eq('provider_id', user.id),
    svc
      .from('posts')
      .select('id, caption, status, access, created_at')
      .eq('provider_id', user.id)
      .eq('status', 'published')
      .order('created_at', { ascending: false })
      .limit(20),
    svc
      .from('live_sessions')
      .select('id, title, status, started_at, ended_at, viewer_count, peak_viewers, ticket_coins')
      .eq('provider_id', user.id)
      .order('created_at', { ascending: false })
      .limit(10),
  ]);

  const balance = Number(balanceRes.data?.balance ?? 0);

  // Earnings by source, lifetime and last 30 days, from the view.
  const bySourceLifetime: Record<string, { coins: number; events: number }> = {};
  const bySource30: Record<string, { coins: number; events: number }> = {};
  const cutoff30 = new Date(now - 30 * dayMs).toISOString().slice(0, 10);
  for (const row of dailyRes.data ?? []) {
    const src = row.source as string;
    bySourceLifetime[src] = bySourceLifetime[src] ?? { coins: 0, events: 0 };
    bySourceLifetime[src].coins += Number(row.coins ?? 0);
    bySourceLifetime[src].events += Number(row.events ?? 0);
    if (String(row.day) >= cutoff30) {
      bySource30[src] = bySource30[src] ?? { coins: 0, events: 0 };
      bySource30[src].coins += Number(row.coins ?? 0);
      bySource30[src].events += Number(row.events ?? 0);
    }
  }
  const lifetimeTotal = Object.values(bySourceLifetime).reduce((s, r) => s + r.coins, 0);

  const pendingCoins = (pendingRes.data ?? []).reduce(
    (s, r) => s + Number(r.delta ?? 0),
    0
  );
  const availableCoins = Math.max(0, balance - pendingCoins);

  // Subscriber analytics.
  const subs = subsRes.data ?? [];
  const active = subs.filter((s) => s.status === 'active');
  const new30 = subs.filter((s) => String(s.created_at) >= since30);
  const lapsed30 = subs.filter(
    (s) =>
      s.status !== 'active' &&
      s.current_period_end &&
      String(s.current_period_end) >= since30 &&
      String(s.current_period_end) <= new Date(now).toISOString()
  );
  const eligible = subs.filter(
    (s) => now - new Date(String(s.created_at)).getTime() > 30 * dayMs
  );
  const renewed = eligible.filter((s) => {
    if (s.status === 'active') return true;
    const created = new Date(String(s.created_at)).getTime();
    const end = s.current_period_end
      ? new Date(String(s.current_period_end)).getTime()
      : created;
    return end - created > 30 * dayMs;
  });
  const renewalRate =
    eligible.length > 0 ? Math.round((renewed.length / eligible.length) * 100) : null;
  const churnBase = active.length + lapsed30.length;
  const churn30 =
    churnBase > 0 ? Math.round((lapsed30.length / churnBase) * 1000) / 10 : null;
  const avgMonths =
    subs.length > 0
      ? Math.round(
          (subs.reduce((s, r) => {
            const created = new Date(String(r.created_at)).getTime();
            const end = r.current_period_end
              ? new Date(String(r.current_period_end)).getTime()
              : now;
            return s + Math.max(0, (end - created) / (30 * dayMs));
          }, 0) /
            subs.length) *
            10
        ) / 10
      : null;

  // Per-post stats: likes, comments, unlocks and unlock earnings.
  const posts = postsRes.data ?? [];
  const postStats: Array<Record<string, unknown>> = [];
  if (posts.length > 0) {
    const postIds = posts.map((p) => p.id as string);
    const [likesRes, commentsRes, unlocksRes] = await Promise.all([
      svc.from('post_likes').select('post_id').in('post_id', postIds),
      svc
        .from('post_comments')
        .select('post_id')
        .in('post_id', postIds)
        .eq('hidden', false),
      svc
        .from('post_unlocks')
        .select('post_id, price_coins')
        .in('post_id', postIds),
    ]);
    const countBy = (rows: Array<{ post_id: string }> | null) => {
      const map = new Map<string, number>();
      for (const r of rows ?? []) map.set(r.post_id, (map.get(r.post_id) ?? 0) + 1);
      return map;
    };
    const likesBy = countBy(likesRes.data as Array<{ post_id: string }> | null);
    const commentsBy = countBy(commentsRes.data as Array<{ post_id: string }> | null);
    const unlockCoinsBy = new Map<string, number>();
    const unlockCountBy = new Map<string, number>();
    for (const u of unlocksRes.data ?? []) {
      unlockCoinsBy.set(
        u.post_id as string,
        (unlockCoinsBy.get(u.post_id as string) ?? 0) + Number(u.price_coins ?? 0)
      );
      unlockCountBy.set(
        u.post_id as string,
        (unlockCountBy.get(u.post_id as string) ?? 0) + 1
      );
    }
    for (const p of posts) {
      postStats.push({
        id: p.id,
        caption: p.caption,
        access: p.access,
        createdAt: p.created_at,
        likes: likesBy.get(p.id as string) ?? 0,
        comments: commentsBy.get(p.id as string) ?? 0,
        unlocks: unlockCountBy.get(p.id as string) ?? 0,
        unlockCoinsGross: unlockCoinsBy.get(p.id as string) ?? 0,
      });
    }
  }

  // Per-live-session stats: viewers, gifts and ticket coins.
  const lives = livesRes.data ?? [];
  const liveStats: Array<Record<string, unknown>> = [];
  if (lives.length > 0) {
    const sessionIds = lives.map((s) => s.id as string);
    const { data: giftRows } = await svc
      .from('gift_transactions')
      .select('session_id, host_earnings_coins')
      .eq('host_id', user.id)
      .in('session_id', sessionIds);
    const { data: ticketRows } = await svc
      .from('live_tickets')
      .select('session_id, host_coins')
      .in('session_id', sessionIds);
    const giftBy = new Map<string, number>();
    for (const g of giftRows ?? []) {
      if (!g.session_id) continue;
      giftBy.set(
        g.session_id as string,
        (giftBy.get(g.session_id as string) ?? 0) + Number(g.host_earnings_coins ?? 0)
      );
    }
    const ticketBy = new Map<string, number>();
    for (const t of ticketRows ?? []) {
      ticketBy.set(
        t.session_id as string,
        (ticketBy.get(t.session_id as string) ?? 0) + Number(t.host_coins ?? 0)
      );
    }
    for (const s of lives) {
      liveStats.push({
        id: s.id,
        title: s.title,
        status: s.status,
        startedAt: s.started_at,
        endedAt: s.ended_at,
        viewers: s.viewer_count ?? 0,
        peakViewers: s.peak_viewers ?? 0,
        giftCoins: giftBy.get(s.id as string) ?? 0,
        ticketCoins: ticketBy.get(s.id as string) ?? 0,
      });
    }
  }

  return NextResponse.json({
    balance,
    holdDays,
    pendingCoins,
    availableCoins,
    lifetime: { total: lifetimeTotal, bySource: bySourceLifetime },
    last30: bySource30,
    subscribers: {
      active: active.length,
      new30: new30.length,
      lapsed30: lapsed30.length,
      renewalRate,
      churn30,
      avgMonths,
    },
    posts: postStats,
    lives: liveStats,
    sourceLabels: SOURCE_LABELS,
  });
}
