import { NextRequest, NextResponse } from 'next/server';
import { createClient as createServiceClient } from '@supabase/supabase-js';
import { createClient } from '@/lib/supabase/server';
import { detectFlagsAll } from '@/lib/safety/detect';

async function requireAdmin() {
  const supabase = createClient();
  const { data: { user } } = await supabase.auth.getUser();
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

interface NameRow {
  id: string;
  display_name: string | null;
  username: string | null;
}

function nameOf(row: NameRow | undefined, fallbackId: string): string {
  if (!row) return fallbackId.slice(0, 8);
  return row.display_name || (row.username ? `@${row.username}` : fallbackId.slice(0, 8));
}

/**
 * GET /api/admin/safety: the shared-account review queue (open
 * flags, newest first) plus every companion whose identity
 * recheck is due. The recheck read is defensive: before migration
 * 091 the columns do not exist and the list simply reads empty.
 */
export async function GET() {
  const admin = await requireAdmin();
  if (!admin) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });

  const db = service();
  const { data: flagRows } = await db
    .from('account_flags')
    .select('id, user_id, flag_type, detail, status, created_at')
    .eq('status', 'open')
    .order('created_at', { ascending: false })
    .limit(100);
  const flags = flagRows ?? [];

  const ids = new Set<string>();
  for (const f of flags) {
    ids.add(f.user_id);
    const sharedWith = (f.detail as { shared_with?: unknown } | null)?.shared_with;
    if (typeof sharedWith === 'string') ids.add(sharedWith);
  }
  const names = new Map<string, NameRow>();
  if (ids.size > 0) {
    const { data: profiles } = await db
      .from('profiles')
      .select('id, display_name, username')
      .in('id', [...ids]);
    for (const p of profiles ?? []) names.set(p.id, p as NameRow);
  }

  let recheckDue: Array<{
    id: string;
    display_name: string | null;
    username: string | null;
    identity_recheck_due_at: string;
    identity_recheck_reason: string | null;
  }> = [];
  try {
    const { data, error } = await db
      .from('profiles')
      .select('id, display_name, username, identity_recheck_due_at, identity_recheck_reason')
      .eq('role', 'model')
      .lte('identity_recheck_due_at', new Date().toISOString())
      .order('identity_recheck_due_at', { ascending: true })
      .limit(100);
    if (!error && data) {
      recheckDue = data as typeof recheckDue;
    }
  } catch {
    recheckDue = [];
  }

  return NextResponse.json({
    flags: flags.map((f) => {
      const sharedWith = (f.detail as { shared_with?: unknown } | null)?.shared_with;
      return {
        ...f,
        userName: nameOf(names.get(f.user_id), f.user_id),
        sharedWithName:
          typeof sharedWith === 'string' ? nameOf(names.get(sharedWith), sharedWith) : null,
      };
    }),
    recheckDue,
  });
}

/**
 * POST /api/admin/safety
 * Body: { flagId, action: 'reviewed' | 'dismissed' } to close out
 * one flag, or { rescan: true } to rerun shared-account detection
 * across every companion.
 */
export async function POST(req: NextRequest) {
  const admin = await requireAdmin();
  if (!admin) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });

  const body = await req.json().catch(() => null);
  const db = service();

  if (body?.rescan === true) {
    await detectFlagsAll(db);
    return NextResponse.json({ ok: true, rescanned: true });
  }

  const flagId = typeof body?.flagId === 'string' ? body.flagId : '';
  const action = body?.action;
  if (!flagId || (action !== 'reviewed' && action !== 'dismissed')) {
    return NextResponse.json({ error: 'flagId and a valid action are required' }, { status: 400 });
  }
  const { error } = await db
    .from('account_flags')
    .update({
      status: action,
      reviewed_by: admin.id,
      reviewed_at: new Date().toISOString(),
    })
    .eq('id', flagId);
  if (error) {
    return NextResponse.json({ error: 'Could not save that. Please try again.' }, { status: 500 });
  }
  return NextResponse.json({ ok: true });
}
