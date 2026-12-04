import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { createClient as createServiceClient } from '@supabase/supabase-js';
import { markIdentityChecked } from '@/lib/verification/recheck';

function addMonths(from: Date, months: number): Date {
  const next = new Date(from);
  next.setMonth(next.getMonth() + months);
  return next;
}

/**
 * POST /api/admin/vetting
 * Manual review actions for the Phase 1 member vetting queue.
 * Body: { vettingId, action, reason?, scope? } with action one
 * of approve, reject, allow_retry, revoke, ban_id. Every action
 * is admin gated and written to admin_audit_logs. The queue
 * never holds a full ID number or a photo, so nothing here can
 * leak one: a manual approve creates no identity hash unless
 * the row's check already stored one.
 */
function service() {
  return createServiceClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!,
    { auth: { persistSession: false } }
  );
}

async function requireAdmin() {
  const supabase = createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { error: 'Sign in required', status: 401 as const };
  const { data: profile } = await supabase
    .from('profiles')
    .select('role')
    .eq('id', user.id)
    .single();
  if (!profile || !['admin', 'super_admin'].includes(profile.role as string)) {
    return { error: 'Admin access required', status: 403 as const };
  }
  return { user };
}

interface VettingRow {
  id: string;
  user_id: string;
  status: string;
  valid_until: string | null;
  id_type: string | null;
  id_last4: string | null;
}

export async function POST(req: NextRequest) {
  const gate = await requireAdmin();
  if ('error' in gate) {
    return NextResponse.json({ error: gate.error }, { status: gate.status });
  }
  const admin = gate.user;

  const body = (await req.json().catch(() => null)) as {
    vettingId?: string;
    action?: string;
    reason?: string;
    scope?: string;
  } | null;
  const vettingId = body?.vettingId;
  const action = body?.action;
  const reason = typeof body?.reason === 'string' ? body.reason.trim() : '';
  if (!vettingId || !action) {
    return NextResponse.json({ error: 'vettingId and action are required' }, { status: 400 });
  }
  if (action === 'ban_id' && !reason) {
    return NextResponse.json({ error: 'A reason is required to ban an ID' }, { status: 400 });
  }
  if (
    action === 'ban_id' &&
    body?.scope !== undefined &&
    body.scope !== 'meetups' &&
    body.scope !== 'platform'
  ) {
    return NextResponse.json({ error: 'scope must be meetups or platform' }, { status: 400 });
  }

  const db = service();
  const { data: row } = await db
    .from('member_vetting')
    .select('id, user_id, status, valid_until, id_type, id_last4')
    .eq('id', vettingId)
    .maybeSingle();
  if (!row) return NextResponse.json({ error: 'Vetting row not found' }, { status: 404 });
  const vetting = row as VettingRow;
  const now = new Date();
  const nowIso = now.toISOString();

  const audit = async (details: Record<string, unknown>) => {
    await db.from('admin_audit_logs').insert({
      admin_id: admin.id,
      action: `vetting.${action}`,
      target_type: 'member_vetting',
      target_id: vettingId,
      details,
    });
  };
  const touch = { updated_at: nowIso };

  if (action === 'approve') {
    // Manual verify: 12 months from today (the same window the
    // settings carry), mirroring completeVetting's profile
    // effects. No identity hash is invented here.
    const { data: settingRow } = await db
      .from('platform_settings')
      .select('value')
      .eq('key', 'vetting_valid_months')
      .maybeSingle();
    const monthsRaw = Number((settingRow as { value?: unknown } | null)?.value);
    const months = Number.isFinite(monthsRaw) && monthsRaw > 0 ? monthsRaw : 12;
    const validUntil = addMonths(now, months);
    const { error } = await db
      .from('member_vetting')
      .update({
        status: 'verified',
        valid_from: nowIso,
        valid_until: validUntil.toISOString(),
        failure_reason: null,
        ...touch,
      })
      .eq('id', vettingId);
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    await db
      .from('profiles')
      .update({
        verification_status: 'verified',
        is_verified: true,
        vetted_until: validUntil.toISOString(),
      })
      .eq('id', vetting.user_id);
    await markIdentityChecked(db, vetting.user_id);
    await audit({ months, reason: reason || undefined });
    return NextResponse.json({ ok: true, status: 'verified' });
  }

  if (action === 'reject') {
    const { error } = await db
      .from('member_vetting')
      .update({
        status: 'failed',
        failure_reason: reason ? `manual: ${reason}` : 'manual',
        ...touch,
      })
      .eq('id', vettingId);
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    await audit({ reason: reason || undefined });
    return NextResponse.json({ ok: true, status: 'failed' });
  }

  if (action === 'allow_retry') {
    const retryUntil = new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000);
    const { error } = await db
      .from('member_vetting')
      .update({
        status: 'paid',
        failure_reason: null,
        retry_until: retryUntil.toISOString(),
        ...touch,
      })
      .eq('id', vettingId);
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    await audit({ retry_until: retryUntil.toISOString() });
    return NextResponse.json({ ok: true, status: 'paid' });
  }

  if (action === 'revoke') {
    const { error } = await db
      .from('member_vetting')
      .update({
        status: 'revoked',
        failure_reason: reason ? `revoked: ${reason}` : 'revoked',
        ...touch,
      })
      .eq('id', vettingId);
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    if (vetting.valid_until) {
      await db
        .from('profiles')
        .update({ vetted_until: null })
        .eq('id', vetting.user_id)
        .eq('vetted_until', vetting.valid_until);
    }
    await audit({ reason: reason || undefined });
    return NextResponse.json({ ok: true, status: 'revoked' });
  }

  if (action === 'ban_id') {
    const { data: hashRow } = await db
      .from('identity_hashes')
      .select('id_hash')
      .eq('user_id', vetting.user_id)
      .maybeSingle();
    const idHash = (hashRow as { id_hash?: string } | null)?.id_hash ?? null;
    if (!idHash) {
      return NextResponse.json(
        { error: 'This member has no verified ID on file to ban' },
        { status: 409 }
      );
    }
    const scope = body?.scope === 'platform' ? 'platform' : 'meetups';
    const { error } = await db.from('account_bans').insert({
      user_id: vetting.user_id,
      id_hash: idHash,
      reason,
      scope,
      created_by: admin.id,
    });
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    await audit({ scope, reason });
    return NextResponse.json({ ok: true, banned: true });
  }

  return NextResponse.json({ error: 'Unknown action' }, { status: 400 });
}
