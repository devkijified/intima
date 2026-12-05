import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { createClient as createServiceClient } from '@supabase/supabase-js';

function service() {
  return createServiceClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!
  );
}

/**
 * POST /api/subscriptions/auto-renew { provider_id, auto_renew }
 * The Auto renew switch (Phase 3, item 3.6). Default is on. When
 * a member turns it off, the renewal cron lets the subscription
 * run to the end of its paid period and then ends it, instead of
 * charging. Turning it back on re-arms renewal for the next due
 * date. Only the caller's own live subscription row changes.
 */
export async function POST(req: NextRequest) {
  try {
    const supabase = createClient();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) {
      return NextResponse.json({ error: 'Sign in required' }, { status: 401 });
    }
    const body = (await req.json().catch(() => ({}))) as {
      provider_id?: string;
      auto_renew?: boolean;
    };
    if (!body.provider_id || typeof body.auto_renew !== 'boolean') {
      return NextResponse.json(
        { error: 'provider_id and auto_renew are required' },
        { status: 400 }
      );
    }

    const svc = service();
    const { data: row } = await svc
      .from('subscriptions')
      .select('id, status')
      .eq('subscriber_id', user.id)
      .eq('provider_id', body.provider_id)
      .in('status', ['active', 'grace'])
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    if (!row) {
      return NextResponse.json(
        { error: 'No live subscription to change' },
        { status: 404 }
      );
    }
    const { error } = await svc
      .from('subscriptions')
      .update({ auto_renew: body.auto_renew })
      .eq('id', row.id);
    if (error) throw error;
    return NextResponse.json({ ok: true, autoRenew: body.auto_renew });
  } catch (e) {
    console.error('[subscriptions/auto-renew]', e);
    return NextResponse.json({ error: 'Could not save that' }, { status: 500 });
  }
}
