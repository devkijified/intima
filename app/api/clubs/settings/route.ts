import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { serviceDb } from '@/lib/supabase/service';
import { scanForLeaksV2 } from '@/lib/moderation/contactCheck';
import { CLUB_COPY } from '@/lib/content/copy';
import { clubNameError, isClubBadgeColor } from '@/lib/content/club';

/**
 * POST /api/clubs/settings { club_name?, badge_color? }
 * A Companion names her fan club and picks its badge colour
 * (Phase 3, item 3.2). The name is member-typed text, so it runs
 * through scanForLeaksV2 on the server and is refused on any leak
 * or solicitation hit. An empty name clears the club name (the
 * surfaces fall back to "<name>'s fan club"). Writes run on the
 * service client after the role check, so the profile row only
 * ever changes through this scanned path for these two fields.
 */
export async function POST(req: NextRequest) {
  try {
    const supabase = createClient();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) {
      return NextResponse.json({ error: 'Sign in required' }, { status: 401 });
    }

    const { data: profile } = await supabase
      .from('profiles')
      .select('role')
      .eq('id', user.id)
      .maybeSingle();
    if (profile?.role !== 'model') {
      return NextResponse.json(
        { error: 'Only companions have a fan club' },
        { status: 403 }
      );
    }

    const body = (await req.json().catch(() => ({}))) as {
      club_name?: unknown;
      badge_color?: unknown;
    };
    const patch: { club_name?: string | null; club_badge_color?: string } = {};

    if (body.club_name !== undefined) {
      if (typeof body.club_name !== 'string') {
        return NextResponse.json(
          { error: CLUB_COPY.clubNameBadLength },
          { status: 400 }
        );
      }
      const name = body.club_name.trim();
      if (name === '') {
        patch.club_name = null;
      } else {
        if (clubNameError(name)) {
          return NextResponse.json(
            { error: CLUB_COPY.clubNameBadLength },
            { status: 400 }
          );
        }
        const scan = scanForLeaksV2(name);
        if (!scan.clean) {
          return NextResponse.json(
            { error: CLUB_COPY.clubNameBlocked },
            { status: 400 }
          );
        }
        patch.club_name = name;
      }
    }

    if (body.badge_color !== undefined) {
      if (!isClubBadgeColor(body.badge_color)) {
        return NextResponse.json(
          { error: 'Pick one of the six badge colours' },
          { status: 400 }
        );
      }
      patch.club_badge_color = body.badge_color;
    }

    if (Object.keys(patch).length === 0) {
      return NextResponse.json({ error: 'Nothing to save' }, { status: 400 });
    }

    const service = serviceDb();
    const { error } = await service
      .from('profiles')
      .update(patch)
      .eq('id', user.id);
    if (error) throw error;

    return NextResponse.json({ ok: true, ...patch });
  } catch (e) {
    console.error('[clubs/settings]', e);
    return NextResponse.json(
      { error: 'Could not save your club settings' },
      { status: 500 }
    );
  }
}
