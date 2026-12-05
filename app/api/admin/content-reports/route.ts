import { NextRequest, NextResponse } from 'next/server';
import { createClient as createServiceClient } from '@supabase/supabase-js';
import { createClient } from '@/lib/supabase/server';

/**
 * Admin content reports (Standards Phase 5): the one queue for
 * reports on posts, vault items, stories and comments, filed from
 * the in-app report actions and the public /takedown page.
 *
 * GET /api/admin/content-reports?status=open
 * POST { id, action: 'actioned' | 'dismissed' }
 * Actioned means the team dealt with the content (removed it,
 * warned the owner, or otherwise closed the loop by hand);
 * dismissed means the report did not hold up. This route only
 * records the decision: content changes stay with the surfaces
 * that own them.
 */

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

export async function GET(req: NextRequest) {
  const admin = await requireAdmin();
  if (!admin) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });

  const status = req.nextUrl.searchParams.get('status') ?? 'open';
  const { data } = await service()
    .from('content_reports')
    .select(
      'id, reporter_id, target_type, target_id, target_ref, provider_id, reason, details, contact_email, status, created_at'
    )
    .eq('status', status)
    .order('created_at', { ascending: true })
    .limit(100);

  const rows = data ?? [];
  const profileIds = Array.from(
    new Set(
      rows
        .flatMap((r) => [r.reporter_id, r.provider_id])
        .filter((v): v is string => !!v)
    )
  );
  const names = new Map<string, string>();
  if (profileIds.length > 0) {
    const { data: profiles } = await service()
      .from('profiles')
      .select('id, username, display_name')
      .in('id', profileIds);
    for (const p of profiles ?? []) {
      names.set(p.id as string, (p.username as string) ?? (p.display_name as string) ?? 'Member');
    }
  }

  return NextResponse.json({
    reports: rows.map((r) => ({
      ...r,
      reporter_name: r.reporter_id ? (names.get(r.reporter_id) ?? 'Member') : null,
      provider_name: r.provider_id ? (names.get(r.provider_id) ?? 'Companion') : null,
    })),
  });
}

export async function POST(req: NextRequest) {
  const admin = await requireAdmin();
  if (!admin) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });

  const body = await req.json().catch(() => null);
  if (!body || typeof body.id !== 'string' || typeof body.action !== 'string') {
    return NextResponse.json({ error: 'id and action are required' }, { status: 400 });
  }
  const status =
    body.action === 'actioned' ? 'actioned' : body.action === 'dismissed' ? 'dismissed' : null;
  if (!status) {
    return NextResponse.json({ error: 'Unknown action' }, { status: 400 });
  }

  const { error } = await service()
    .from('content_reports')
    .update({
      status,
      reviewed_at: new Date().toISOString(),
      reviewed_by: admin.id,
    })
    .eq('id', body.id)
    .eq('status', 'open');
  if (error) {
    return NextResponse.json({ error: 'Could not save that decision.' }, { status: 500 });
  }
  return NextResponse.json({ ok: true });
}
