import { NextResponse } from 'next/server';
import { serviceDb } from '@/lib/supabase/service';
import { LIVE_COPY } from '@/lib/live/copy';

/**
 * The server-side adult check for paid and locked content.
 * Reads profiles.age_confirmed_at, the same stamp the live age
 * gate writes (POST /api/live/age), and refuses with the same
 * sentence and the same error code, so every client can answer
 * with the existing age confirm sheet.
 */
export async function requireAdult(userId: string): Promise<boolean> {
  const svc = serviceDb();
  const { data } = await svc
    .from('profiles')
    .select('age_confirmed_at')
    .eq('id', userId)
    .maybeSingle();
  return !!(data as { age_confirmed_at?: string | null } | null)
    ?.age_confirmed_at;
}

/** The refusal every gated route returns when requireAdult fails. */
export function ageRequiredResponse() {
  return NextResponse.json(
    { error: 'age_required', message: LIVE_COPY.ageRequired },
    { status: 403 },
  );
}
