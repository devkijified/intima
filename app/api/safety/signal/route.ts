import { NextRequest, NextResponse } from 'next/server';
import { createClient as createServiceClient } from '@supabase/supabase-js';
import { createClient } from '@/lib/supabase/server';
import { recordSignal } from '@/lib/safety/signals';
import { detectFlagsForUser } from '@/lib/safety/detect';

/**
 * POST /api/safety/signal
 * The dashboard pings this once per session with a device id the
 * browser keeps in local storage. The server adds the caller's IP
 * from the proxy headers. Only hashes are stored (migration 091).
 * For companions, the ping also runs shared-account detection, so
 * a shared device or IP lands in the admin review queue without
 * anyone watching by hand. Always { ok: true } once signed in.
 */
export async function POST(req: NextRequest) {
  const supabase = createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: 'Sign in required' }, { status: 401 });

  const service = createServiceClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!
  );

  const body = await req.json().catch(() => ({}));
  const deviceId =
    typeof body?.deviceId === 'string' ? body.deviceId.slice(0, 100) : '';
  if (deviceId.trim()) {
    await recordSignal(service, user.id, 'device', deviceId);
  }

  const forwardedFor = req.headers.get('x-forwarded-for');
  const ip = forwardedFor?.split(',')[0]?.trim() || req.headers.get('x-real-ip')?.trim();
  if (ip) {
    await recordSignal(service, user.id, 'ip', ip);
  }

  try {
    const { data: profile } = await service
      .from('profiles')
      .select('role')
      .eq('id', user.id)
      .maybeSingle();
    if (profile?.role === 'model') {
      await detectFlagsForUser(service, user.id);
    }
  } catch {
    /* detection is best effort */
  }

  return NextResponse.json({ ok: true });
}
