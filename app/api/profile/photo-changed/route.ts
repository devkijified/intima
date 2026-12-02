import { NextResponse } from 'next/server';
import { createClient as createServiceClient } from '@supabase/supabase-js';
import { createClient } from '@/lib/supabase/server';
import { requireIdentityRecheck } from '@/lib/verification/recheck';

/**
 * POST /api/profile/photo-changed
 * The profile page saves photos straight to Supabase from the
 * browser, so it pings here after a save where the primary photo
 * changed. For a verified companion that makes an identity
 * recheck due (migration 091): the face on the profile is part of
 * what clients trust, so a new one re-proves it is still her.
 * Fire-and-forget from the client; every answer is { ok: true }
 * once signed in, and the helper itself never throws.
 */
export async function POST() {
  const supabase = createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: 'Sign in required' }, { status: 401 });

  const service = createServiceClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!
  );
  const { data: profile } = await service
    .from('profiles')
    .select('role, verification_status')
    .eq('id', user.id)
    .maybeSingle();
  if (profile?.role === 'model' && profile?.verification_status === 'verified') {
    await requireIdentityRecheck(service, user.id, 'photo_change');
  }
  return NextResponse.json({ ok: true });
}
