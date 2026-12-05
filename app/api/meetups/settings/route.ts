import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { isVetted } from '@/lib/vetting';
import {
  createMeetupsDb,
  loadOwnSettings,
  saveOwnSettings,
  meetupsLaunched,
  MeetupError,
  meetupErrorMessage,
  type SettingsUpdate,
} from '@/lib/meetups/server';
import { MEETUP_COPY } from '@/lib/meetups/copy';

/**
 * GET and PUT /api/meetups/settings
 * A member's own meetup settings. No row yet reads as off.
 * Turning meetups on requires Verification; switching off
 * cancels waiting incoming requests silently (in the helper).
 * The response carries the launch flag and the member's
 * Verified state so the profile card can say plainly where
 * things stand while meetups_launched stays false.
 */
export async function GET() {
  const supabase = createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: 'Sign in required' }, { status: 401 });

  const svc = createMeetupsDb();
  const [settings, launched, vetted] = await Promise.all([
    loadOwnSettings(svc, user.id),
    meetupsLaunched(svc),
    isVetted(svc, user.id),
  ]);
  return NextResponse.json({ settings, launched, vetted });
}

export async function PUT(req: NextRequest) {
  const supabase = createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: 'Sign in required' }, { status: 401 });

  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body) return NextResponse.json({ error: MEETUP_COPY.failed }, { status: 400 });

  const update: SettingsUpdate = {};
  if (typeof body.enabled === 'boolean') update.enabled = body.enabled;
  if (body.who === 'vetted' || body.who === 'vetted_with_history') update.who = body.who;
  if (typeof body.min_account_days === 'number') {
    update.min_account_days = Math.max(0, Math.min(365, Math.floor(body.min_account_days)));
  }
  if (typeof body.min_completed_meetups === 'number') {
    update.min_completed_meetups = Math.max(
      0,
      Math.min(20, Math.floor(body.min_completed_meetups))
    );
  }
  if (typeof body.max_pending === 'number') {
    update.max_pending = Math.max(1, Math.min(10, Math.floor(body.max_pending)));
  }
  if (body.paused_until === null) {
    update.paused_until = null;
  } else if (typeof body.paused_until === 'string') {
    const parsed = new Date(body.paused_until);
    if (!Number.isNaN(parsed.getTime())) update.paused_until = parsed.toISOString();
  }
  // Pause shortcuts: pause_days 7 or 30 from now.
  if (body.pause_days === 7 || body.pause_days === 30) {
    update.paused_until = new Date(
      Date.now() + (body.pause_days as number) * 24 * 3600 * 1000
    ).toISOString();
  }

  const svc = createMeetupsDb();
  try {
    const settings = await saveOwnSettings(svc, user.id, update);
    return NextResponse.json({ settings, message: MEETUP_COPY.saved });
  } catch (e) {
    if (e instanceof MeetupError) {
      const status = e.code === 'not_vetted' ? 403 : 500;
      return NextResponse.json(
        {
          error:
            e.code === 'not_vetted'
              ? MEETUP_COPY.turnOnNeedsVerified
              : meetupErrorMessage(e.code),
        },
        { status }
      );
    }
    return NextResponse.json({ error: MEETUP_COPY.failed }, { status: 500 });
  }
}
