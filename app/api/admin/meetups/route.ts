import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { createClient as createServiceClient } from '@supabase/supabase-js';

/**
 * /api/admin/meetups
 * The meetup safety queue (Phase 3). GET returns the open and
 * recent incidents (open first, high severity first, then
 * oldest), today's and upcoming meetups, the meetup-linked
 * reports, and the people whose meetups are currently paused.
 * POST works the queue: acknowledge or resolve an incident
 * (resolve takes a note), and pause or lift a person's
 * meetups. Every action writes admin_audit_logs.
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

async function audit(
  db: ReturnType<typeof service>,
  adminId: string,
  action: string,
  targetType: string,
  targetId: string,
  details: Record<string, unknown>
) {
  await db.from('admin_audit_logs').insert({
    admin_id: adminId,
    action,
    target_type: targetType,
    target_id: targetId,
    details,
  });
}

export async function GET() {
  const gate = await requireAdmin();
  if ('error' in gate) {
    return NextResponse.json({ error: gate.error }, { status: gate.status });
  }
  const db = service();
  const nowIso = new Date().toISOString();
  const dayStart = new Date();
  dayStart.setHours(0, 0, 0, 0);

  const [incidentsRes, meetupsRes, reportsRes, suspendedRes, slaRes] = await Promise.all([
    db
      .from('safety_incidents')
      .select('*')
      .order('status', { ascending: true })
      .order('created_at', { ascending: true })
      .limit(100),
    db
      .from('meetups')
      .select('id, person_a, person_b, venue_id, starts_at, ends_at, status, created_at')
      .gte('starts_at', dayStart.toISOString())
      .order('starts_at', { ascending: true })
      .limit(50),
    db
      .from('reports')
      .select('id, reporter_id, reported_provider_id, reason, details, status, meetup_id, created_at')
      .not('meetup_id', 'is', null)
      .order('created_at', { ascending: false })
      .limit(50),
    db
      .from('profiles')
      .select('id, display_name, meetup_suspended_until')
      .gt('meetup_suspended_until', nowIso)
      .order('meetup_suspended_until', { ascending: true })
      .limit(50),
    db.from('platform_settings').select('value').eq('key', 'safety_sla_minutes').maybeSingle(),
  ]);

  // Open first, high severity first, then oldest. The status
  // ordering in SQL puts 'acknowledged' before 'open', so the
  // final sort happens here where the rule is explicit.
  const incidents = ((incidentsRes.data as Record<string, unknown>[] | null) ?? []).sort(
    (a, b) => {
      const rank = (r: Record<string, unknown>) =>
        (r.status === 'open' ? 0 : r.status === 'acknowledged' ? 1 : 2) * 10 +
        (r.severity === 'high' ? 0 : 1);
      const d = rank(a) - rank(b);
      if (d !== 0) return d;
      return String(a.created_at).localeCompare(String(b.created_at));
    }
  );

  const personIds = new Set<string>();
  for (const m of (meetupsRes.data as { person_a: string; person_b: string }[] | null) ?? []) {
    personIds.add(m.person_a);
    personIds.add(m.person_b);
  }
  for (const i of incidents as { subject_id?: string; reporter_id?: string }[]) {
    if (i.subject_id) personIds.add(i.subject_id);
    if (i.reporter_id) personIds.add(i.reporter_id);
  }
  for (const r of (reportsRes.data as { reporter_id: string; reported_provider_id: string }[] | null) ?? []) {
    personIds.add(r.reporter_id);
    personIds.add(r.reported_provider_id);
  }
  for (const s of (suspendedRes.data as { id: string }[] | null) ?? []) personIds.add(s.id);

  const names: Record<string, string> = {};
  if (personIds.size > 0) {
    const { data: profs } = await db
      .from('profiles')
      .select('id, display_name')
      .in('id', [...personIds]);
    for (const p of (profs as { id: string; display_name: string | null }[] | null) ?? []) {
      names[p.id] = p.display_name ?? 'Member';
    }
  }

  const venueIds = [
    ...new Set(
      ((meetupsRes.data as { venue_id: string }[] | null) ?? []).map((m) => m.venue_id)
    ),
  ];
  const venues: Record<string, string> = {};
  if (venueIds.length > 0) {
    const { data: vs } = await db
      .from('safe_venues')
      .select('id, name, area')
      .in('id', venueIds);
    for (const v of (vs as { id: string; name: string; area: string | null }[] | null) ?? []) {
      venues[v.id] = v.area ? `${v.name}, ${v.area}` : v.name;
    }
  }

  const slaRaw = Number((slaRes.data as { value?: unknown } | null)?.value);
  const slaMinutes = Number.isFinite(slaRaw) && slaRaw > 0 ? slaRaw : 10;

  return NextResponse.json({
    incidents,
    meetups: meetupsRes.data ?? [],
    reports: reportsRes.data ?? [],
    suspended: suspendedRes.data ?? [],
    names,
    venues,
    slaMinutes,
  });
}

export async function POST(req: NextRequest) {
  const gate = await requireAdmin();
  if ('error' in gate) {
    return NextResponse.json({ error: gate.error }, { status: gate.status });
  }
  const admin = gate.user;
  const body = (await req.json().catch(() => null)) as {
    action?: string;
    incidentId?: string;
    userId?: string;
    days?: number;
    resolution?: string;
  } | null;
  if (!body?.action) {
    return NextResponse.json({ error: 'action is required' }, { status: 400 });
  }
  const db = service();
  const nowIso = new Date().toISOString();

  if (body.action === 'acknowledge' || body.action === 'resolve') {
    if (!body.incidentId) {
      return NextResponse.json({ error: 'incidentId is required' }, { status: 400 });
    }
    const resolution = (body.resolution ?? '').trim().slice(0, 500);
    if (body.action === 'resolve' && !resolution) {
      return NextResponse.json({ error: 'A short resolution note is required' }, { status: 400 });
    }
    const patch =
      body.action === 'acknowledge'
        ? { status: 'acknowledged', acknowledged_at: nowIso, assigned_to: admin.id }
        : { status: 'resolved', resolved_at: nowIso, resolution, assigned_to: admin.id };
    const { data, error } = await db
      .from('safety_incidents')
      .update(patch)
      .eq('id', body.incidentId)
      .select('id, kind, status')
      .single();
    if (error || !data) {
      return NextResponse.json({ error: 'Incident not found' }, { status: 404 });
    }
    await audit(db, admin.id, `meetup_incident_${body.action}`, 'safety_incident', body.incidentId, {
      resolution: body.action === 'resolve' ? resolution : undefined,
    });
    return NextResponse.json({ ok: true, incident: data });
  }

  if (body.action === 'suspend') {
    if (!body.userId) {
      return NextResponse.json({ error: 'userId is required' }, { status: 400 });
    }
    const days = Math.min(90, Math.max(1, Number(body.days) || 14));
    const until = new Date(Date.now() + days * 86_400_000).toISOString();
    const { error } = await db
      .from('profiles')
      .update({ meetup_suspended_until: until })
      .eq('id', body.userId);
    if (error) {
      return NextResponse.json({ error: 'Person not found' }, { status: 404 });
    }
    await audit(db, admin.id, 'meetup_suspend', 'profile', body.userId, { until, days });
    return NextResponse.json({ ok: true, until });
  }

  if (body.action === 'lift_suspension') {
    if (!body.userId) {
      return NextResponse.json({ error: 'userId is required' }, { status: 400 });
    }
    const { error } = await db
      .from('profiles')
      .update({ meetup_suspended_until: null })
      .eq('id', body.userId);
    if (error) {
      return NextResponse.json({ error: 'Person not found' }, { status: 404 });
    }
    await audit(db, admin.id, 'meetup_suspension_lift', 'profile', body.userId, {});
    return NextResponse.json({ ok: true });
  }

  return NextResponse.json({ error: 'Unknown action' }, { status: 400 });
}
