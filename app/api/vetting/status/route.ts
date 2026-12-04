import { NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import {
  createVettingDb,
  loadLatestRow,
  vettingStatePayload,
} from '@/lib/vetting';

/**
 * GET /api/vetting/status
 * The signed-in member's Verification state: the latest row,
 * the fee for their role, and the validity and retry dates.
 * Read only; POST /api/vetting/start is what opens a row.
 */
export async function GET() {
  const supabase = createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: 'Sign in required' }, { status: 401 });

  const svc = createVettingDb();
  const row = await loadLatestRow(svc, user.id);
  const payload = await vettingStatePayload(svc, user.id, row);
  return NextResponse.json(payload);
}
