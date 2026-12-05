import { NextResponse, type NextRequest } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { createClient as createServiceClient } from '@supabase/supabase-js';

async function requireAdmin() {
  const supabase = createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return null;
  const { data: profile } = await supabase
    .from('profiles')
    .select('role')
    .eq('id', user.id)
    .single();
  return profile?.role === 'admin' || profile?.role === 'super_admin' ? user : null;
}

function service() {
  return createServiceClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!
  );
}

/**
 * GET /api/admin/emotes
 * The club emote review queue (Phase 3, item 3.3): every pending
 * emote with its Companion's name, oldest first. Nothing becomes
 * usable in chat until a row here is approved.
 */
export async function GET() {
  const admin = await requireAdmin();
  if (!admin) return NextResponse.json({ error: 'Admins only' }, { status: 403 });
  const svc = service();
  const { data, error } = await svc
    .from('club_emotes')
    .select('id, host_id, name, image_url, status, created_at')
    .eq('status', 'pending')
    .order('created_at', { ascending: true })
    .limit(100);
  if (error) {
    return NextResponse.json({ error: 'Could not load the emote queue' }, { status: 500 });
  }
  const rows = data ?? [];
  const hostIds = [...new Set(rows.map((r) => r.host_id as string))];
  const names = new Map<string, string>();
  if (hostIds.length > 0) {
    const { data: profs } = await svc
      .from('profiles')
      .select('id, display_name, username')
      .in('id', hostIds);
    for (const p of (profs ?? []) as {
      id: string;
      display_name: string | null;
      username: string | null;
    }[]) {
      names.set(p.id, p.display_name || p.username || 'Companion');
    }
  }
  return NextResponse.json({
    emotes: rows.map((r) => ({
      id: r.id,
      hostId: r.host_id,
      hostName: names.get(r.host_id as string) ?? 'Companion',
      name: r.name,
      imageUrl: r.image_url,
      createdAt: r.created_at,
    })),
  });
}

/**
 * PATCH /api/admin/emotes { id, status }
 * Approve or reject a pending emote. Approval is the moment the
 * emote becomes visible and usable in live chat.
 */
export async function PATCH(req: NextRequest) {
  const admin = await requireAdmin();
  if (!admin) return NextResponse.json({ error: 'Admins only' }, { status: 403 });
  const body = (await req.json().catch(() => null)) as {
    id?: string;
    status?: string;
  } | null;
  if (!body?.id || (body.status !== 'approved' && body.status !== 'rejected')) {
    return NextResponse.json(
      { error: 'Say which emote and whether it is approved or rejected' },
      { status: 400 }
    );
  }
  const { data, error } = await service()
    .from('club_emotes')
    .update({
      status: body.status,
      reviewed_at: new Date().toISOString(),
      reviewed_by: admin.id,
    })
    .eq('id', body.id)
    .eq('status', 'pending')
    .select('id, status')
    .maybeSingle();
  if (error) {
    return NextResponse.json({ error: 'Could not save that decision' }, { status: 500 });
  }
  if (!data) {
    return NextResponse.json(
      { error: 'That emote is not waiting for review' },
      { status: 409 }
    );
  }
  return NextResponse.json({ emote: data });
}
