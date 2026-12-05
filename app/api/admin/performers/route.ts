import { NextRequest, NextResponse } from 'next/server';
import { createClient as createServiceClient } from '@supabase/supabase-js';
import { createClient } from '@/lib/supabase/server';

/**
 * Admin co-performer consent queue (Standards Phase 5).
 *
 * GET /api/admin/performers?status=pending: consent records
 * waiting on review, with short-lived signed links to the ID
 * document and the signed release in the private performer-docs
 * bucket. Member performers are covered by their own member
 * Verification, so their records carry no documents: the row
 * names the member and approval confirms her verified standing.
 *
 * POST { id, action: 'approve' | 'reject', note? }: records the
 * decision. A post, vault item or story flagged as featuring
 * another person can only publish when every record on it is
 * approved; the publish gates read content_performers_ready.
 *
 * These records are never shown to members. The Companion who
 * filed one sees only its review state on her own content.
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

const DOC_TTL_SECONDS = 300;

export async function GET(req: NextRequest) {
  const admin = await requireAdmin();
  if (!admin) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });

  const status = req.nextUrl.searchParams.get('status') ?? 'pending';
  const svc = service();
  const { data } = await svc
    .from('content_performers')
    .select(
      'id, owner_id, target_type, target_id, performer_user_id, performer_name, id_doc_path, release_path, status, review_note, created_at'
    )
    .eq('status', status)
    .order('created_at', { ascending: true })
    .limit(100);

  const rows = data ?? [];
  const profileIds = Array.from(
    new Set(
      rows
        .flatMap((r) => [r.owner_id, r.performer_user_id])
        .filter((v): v is string => !!v)
    )
  );
  const names = new Map<string, { name: string; verified: boolean }>();
  if (profileIds.length > 0) {
    const { data: profiles } = await svc
      .from('profiles')
      .select('id, username, display_name, verification_status')
      .in('id', profileIds);
    for (const p of profiles ?? []) {
      names.set(p.id as string, {
        name: (p.username as string) ?? (p.display_name as string) ?? 'Member',
        verified: p.verification_status === 'verified',
      });
    }
  }

  const out = [];
  for (const r of rows) {
    let idDocUrl: string | null = null;
    let releaseUrl: string | null = null;
    if (r.id_doc_path) {
      const { data: signed } = await svc.storage
        .from('performer-docs')
        .createSignedUrl(r.id_doc_path as string, DOC_TTL_SECONDS);
      idDocUrl = signed?.signedUrl ?? null;
    }
    if (r.release_path) {
      const { data: signed } = await svc.storage
        .from('performer-docs')
        .createSignedUrl(r.release_path as string, DOC_TTL_SECONDS);
      releaseUrl = signed?.signedUrl ?? null;
    }
    out.push({
      ...r,
      owner_name: names.get(r.owner_id as string)?.name ?? 'Companion',
      performer_member_name: r.performer_user_id
        ? (names.get(r.performer_user_id as string)?.name ?? 'Member')
        : null,
      performer_member_verified: r.performer_user_id
        ? (names.get(r.performer_user_id as string)?.verified ?? false)
        : null,
      id_doc_url: idDocUrl,
      release_url: releaseUrl,
    });
  }

  return NextResponse.json({ performers: out });
}

export async function POST(req: NextRequest) {
  const admin = await requireAdmin();
  if (!admin) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });

  const body = await req.json().catch(() => null);
  if (!body || typeof body.id !== 'string' || typeof body.action !== 'string') {
    return NextResponse.json({ error: 'id and action are required' }, { status: 400 });
  }
  const status =
    body.action === 'approve' ? 'approved' : body.action === 'reject' ? 'rejected' : null;
  if (!status) {
    return NextResponse.json({ error: 'Unknown action' }, { status: 400 });
  }
  const note =
    typeof body.note === 'string' ? body.note.trim().slice(0, 500) : null;

  const { error } = await service()
    .from('content_performers')
    .update({
      status,
      review_note: note,
      reviewed_at: new Date().toISOString(),
      reviewed_by: admin.id,
    })
    .eq('id', body.id)
    .eq('status', 'pending');
  if (error) {
    return NextResponse.json({ error: 'Could not save that decision.' }, { status: 500 });
  }
  return NextResponse.json({ ok: true });
}
