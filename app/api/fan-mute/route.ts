import { NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { serviceDb } from '@/lib/supabase/service';

/**
 * Fan message mute (Phase 4). A member can mute a Companion's
 * fan (mass) messages: the messages still land in the fan thread,
 * but they never push and never auto-open. GET reads the state,
 * POST sets it. Rows live in fan_mutes; the mass send route reads
 * them before pushing.
 */

export async function GET(req: Request) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    return NextResponse.json({ error: 'Not signed in.' }, { status: 401 });
  }
  const providerId = new URL(req.url).searchParams.get('provider_id');
  if (!providerId) {
    return NextResponse.json({ error: 'Missing provider_id.' }, { status: 400 });
  }
  const svc = serviceDb();
  const { data } = await svc
    .from('fan_mutes')
    .select('member_id')
    .eq('member_id', user.id)
    .eq('provider_id', providerId)
    .maybeSingle();
  return NextResponse.json({ muted: !!data });
}

export async function POST(req: Request) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    return NextResponse.json({ error: 'Not signed in.' }, { status: 401 });
  }
  let body: { provider_id?: string; muted?: boolean };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'Invalid request.' }, { status: 400 });
  }
  const providerId = body.provider_id;
  if (!providerId || typeof body.muted !== 'boolean') {
    return NextResponse.json({ error: 'Missing provider_id or muted.' }, { status: 400 });
  }
  if (providerId === user.id) {
    return NextResponse.json({ error: 'That is your own account.' }, { status: 400 });
  }
  const svc = serviceDb();
  if (body.muted) {
    const { error } = await svc
      .from('fan_mutes')
      .upsert(
        { member_id: user.id, provider_id: providerId },
        { onConflict: 'member_id,provider_id' }
      );
    if (error) {
      return NextResponse.json({ error: 'Could not save that.' }, { status: 500 });
    }
  } else {
    const { error } = await svc
      .from('fan_mutes')
      .delete()
      .eq('member_id', user.id)
      .eq('provider_id', providerId);
    if (error) {
      return NextResponse.json({ error: 'Could not save that.' }, { status: 500 });
    }
  }
  return NextResponse.json({ ok: true, muted: body.muted });
}
