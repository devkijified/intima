import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { serviceDb } from '@/lib/supabase/service';
import { scanForLeaksV2 } from '@/lib/moderation/contactCheck';
import { LIVE_COPY } from '@/lib/live/copy';
import {
  parseGoalPresets,
  parseGuestPolicyDefault,
  parseReplayMode,
  shapeHostSettings,
  type HostSettings,
} from '@/lib/live/hostSettings';

/**
 * /api/live/host-settings
 * A Companion's standing live settings (live_host_settings,
 * migration 103): goal presets, the guest policy her next lives
 * start with, and her replay default.
 *
 * GET   her settings, defaults filled in when she has no row
 *       yet. Any signed-in caller reads only their own record;
 *       the room's goal panel uses it for the preset picker.
 * PUT   companions only. Saves any subset of the three areas;
 *       every goal preset's reward line passes the fence scan
 *       like any other live surface, because the room shows it
 *       to everyone when the goal is set from the preset.
 *
 * Writes run on the service client after the role check, so the
 * upsert shape stays in one place; the table's own RLS also
 * limits every row to its host.
 */

const HOST_ROLES = ['model', 'admin', 'super_admin'];

async function loadSettings(
  service: ReturnType<typeof serviceDb>,
  hostId: string
): Promise<HostSettings> {
  const { data } = await service
    .from('live_host_settings')
    .select('goal_presets, guest_policy_default, replay_mode, replay_coins')
    .eq('host_id', hostId)
    .maybeSingle();
  return shapeHostSettings(data);
}

export async function GET() {
  try {
    const supabase = createClient();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) {
      return NextResponse.json({ error: 'Sign in required' }, { status: 401 });
    }
    const settings = await loadSettings(serviceDb(), user.id);
    return NextResponse.json({ settings });
  } catch (e) {
    console.error('[live/host-settings GET]', e);
    return NextResponse.json({ error: 'Could not load your live settings' }, { status: 500 });
  }
}

export async function PUT(req: NextRequest) {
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
    if (!HOST_ROLES.includes(profile?.role ?? '')) {
      return NextResponse.json({ error: 'Only companions have live settings' }, { status: 403 });
    }

    const body = await req.json().catch(() => ({}));
    const service = serviceDb();
    const current = await loadSettings(service, user.id);
    const next: HostSettings = { ...current };

    if (body.goalPresets !== undefined) {
      const presets = parseGoalPresets(body.goalPresets);
      if (!presets) {
        return NextResponse.json(
          { error: 'Presets must be up to three goals, each a gift count or a coin target.' },
          { status: 400 }
        );
      }
      for (const preset of presets) {
        if (preset.giftId) {
          const { data: gift } = await service
            .from('gift_catalog')
            .select('id, is_active')
            .eq('id', preset.giftId)
            .maybeSingle();
          if (!gift || (gift as { is_active?: boolean }).is_active === false) {
            return NextResponse.json({ error: 'That gift is not available.' }, { status: 400 });
          }
        }
        if (preset.rewardText && !scanForLeaksV2(preset.rewardText).clean) {
          return NextResponse.json({ error: LIVE_COPY.contactBlocked }, { status: 400 });
        }
      }
      next.goalPresets = presets;
    }

    if (body.guestPolicyDefault !== undefined) {
      const policy = parseGuestPolicyDefault(body.guestPolicyDefault);
      if (!policy) {
        return NextResponse.json(
          { error: 'Guest policy must be off, audio, or video.' },
          { status: 400 }
        );
      }
      next.guestPolicyDefault = policy;
    }

    if (body.replayMode !== undefined || body.replayCoins !== undefined) {
      const mode =
        body.replayMode === undefined ? next.replayMode : parseReplayMode(body.replayMode);
      if (!mode) {
        return NextResponse.json(
          { error: 'Replay mode must be off, free, coins, or fans.' },
          { status: 400 }
        );
      }
      const coinsRaw = body.replayCoins === undefined ? next.replayCoins : Number(body.replayCoins);
      if (!Number.isInteger(coinsRaw) || coinsRaw < 0 || coinsRaw > 1000000) {
        return NextResponse.json(
          { error: 'Replay price must be a whole number of coins, 0 or more.' },
          { status: 400 }
        );
      }
      if (mode === 'coins' && coinsRaw < 1) {
        return NextResponse.json(
          { error: 'Set the replay price in coins, or pick another replay choice.' },
          { status: 400 }
        );
      }
      next.replayMode = mode;
      next.replayCoins = coinsRaw;
    }

    const { error } = await service.from('live_host_settings').upsert(
      {
        host_id: user.id,
        goal_presets: next.goalPresets,
        guest_policy_default: next.guestPolicyDefault,
        replay_mode: next.replayMode,
        replay_coins: next.replayCoins,
        updated_at: new Date().toISOString(),
      },
      { onConflict: 'host_id' }
    );
    if (error) throw error;

    return NextResponse.json({ settings: next });
  } catch (e) {
    console.error('[live/host-settings PUT]', e);
    return NextResponse.json({ error: 'Could not save your live settings' }, { status: 500 });
  }
}
