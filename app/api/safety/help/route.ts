import { NextRequest, NextResponse } from 'next/server';
import { createClient as createServiceClient } from '@supabase/supabase-js';
import { createClient } from '@/lib/supabase/server';

/**
 * POST /api/safety/help
 * A companion's private line to the support team, from the
 * "I need help" sheet on her profile. Opens (or reuses) her
 * safety support ticket: nothing about it is shown anywhere but
 * her own ticket thread and the admin queue, and no other member
 * is ever told. Body: { message?: string }.
 */

function svc() {
  return createServiceClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!
  );
}

const DEFAULT_MESSAGE = 'I need help. Please reply to me privately in this thread.';

export async function POST(req: NextRequest) {
  const supabase = createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: 'Sign in required' }, { status: 401 });

  const db = svc();
  const { data: profile } = await db
    .from('profiles')
    .select('role')
    .eq('id', user.id)
    .maybeSingle();
  if (profile?.role !== 'model') {
    return NextResponse.json({ error: 'This private help line is for companions.' }, { status: 403 });
  }

  const body = await req.json().catch(() => ({}));
  const message =
    typeof body?.message === 'string' ? body.message.trim().slice(0, 1000) : '';

  // One live safety thread per companion: reuse it if she already
  // has one open, so repeat taps never scatter her messages.
  const { data: existing } = await db
    .from('support_tickets')
    .select('id')
    .eq('user_id', user.id)
    .eq('category', 'safety')
    .in('status', ['open', 'answered'])
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();
  if (existing) {
    // Reuse the thread, but never swallow a fresh message: if she
    // wrote something new, it joins the same private thread.
    if (message) {
      await db.from('ticket_messages').insert({
        ticket_id: existing.id,
        sender_id: user.id,
        sender_role: 'user',
        body: message,
      });
      await db
        .from('support_tickets')
        .update({ last_message_at: new Date().toISOString(), status: 'open' })
        .eq('id', existing.id);
    }
    return NextResponse.json({ ticketId: existing.id, reused: true });
  }

  const { data: ticket, error } = await db
    .from('support_tickets')
    .insert({ user_id: user.id, subject: 'Private help request', category: 'safety', status: 'open' })
    .select('id')
    .single();
  if (error || !ticket) {
    return NextResponse.json(
      { error: 'We could not send that just now. Please try again.' },
      { status: 500 }
    );
  }
  const { error: msgErr } = await db.from('ticket_messages').insert({
    ticket_id: ticket.id,
    sender_id: user.id,
    sender_role: 'user',
    body: message || DEFAULT_MESSAGE,
  });
  if (msgErr) {
    return NextResponse.json(
      { error: 'We could not save your message just now. Please try again.' },
      { status: 500 }
    );
  }
  return NextResponse.json({ ticketId: ticket.id });
}
