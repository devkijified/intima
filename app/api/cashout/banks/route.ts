import { NextResponse } from 'next/server';
import { createClient as createServiceClient } from '@supabase/supabase-js';
import { createClient } from '@/lib/supabase/server';
import { listBanks, resolvePaystackConfig, type PaystackBank } from '@/lib/payments/paystack';

export const dynamic = 'force-dynamic';

/**
 * GET /api/cashout/banks: the bank list for the cash-out picker,
 * from Paystack (the same list account resolution works against).
 * Companions only. The list barely ever changes, so it is cached
 * in module memory for 24h; an empty result is never cached, so a
 * provider hiccup retries on the next load instead of sticking.
 * An empty list is a valid answer: the earnings page falls back
 * to its free-text bank field.
 */

const CACHE_MS = 24 * 60 * 60 * 1000;
let cache: { at: number; banks: PaystackBank[] } | null = null;

export async function GET() {
  const supabase = createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: 'Sign in required' }, { status: 401 });

  const { data: profile } = await supabase
    .from('profiles')
    .select('role')
    .eq('id', user.id)
    .single();
  if (profile?.role !== 'model') {
    return NextResponse.json({ error: 'Only companions can cash out' }, { status: 403 });
  }

  if (cache && Date.now() - cache.at < CACHE_MS) {
    return NextResponse.json({ banks: cache.banks });
  }

  const service = createServiceClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!
  );
  const config = await resolvePaystackConfig(service);
  const banks = await listBanks(config);
  if (banks.length > 0) cache = { at: Date.now(), banks };
  return NextResponse.json({ banks });
}
