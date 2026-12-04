import { NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import {
  createVettingDb,
  startVetting,
  vettingStatePayload,
} from '@/lib/vetting';

/**
 * POST /api/vetting/start
 * Opens (or returns) the signed-in member's Verification row,
 * priced by role from platform_settings. A Companion whose fee
 * is zero lands on a paid row immediately; a member already
 * Verified gets already_verified with the validity date.
 */
export async function POST() {
  const supabase = createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: 'Sign in required' }, { status: 401 });

  const svc = createVettingDb();
  try {
    const { row } = await startVetting(svc, user.id);
    const payload = await vettingStatePayload(svc, user.id, row);
    return NextResponse.json(payload);
  } catch {
    return NextResponse.json(
      { error: 'We could not start Verification just now. Please try again.' },
      { status: 500 }
    );
  }
}
