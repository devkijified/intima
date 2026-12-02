'use client';

import { useEffect, useState } from 'react';
import { createClient } from '@/lib/supabase/client';
import { Bell, Radio } from '@/lib/icons';
import { showToast } from '@/lib/toast';
import { AddToCalendarButton, StartsIn } from '@/components/live/NextLive';

interface NextScheduled {
  id: string;
  title: string;
  scheduledFor: string;
}

function formatWhen(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleString(undefined, {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

/**
 * The companion profile's next-live card (pack 5.1): her next
 * scheduled live with a ticking countdown inside the last day,
 * the Remind me promise (live_reminders, the same one the end
 * screen sets) and an Add to calendar download. Renders nothing
 * when she has nothing scheduled. The host sees the card without
 * the Remind me button; she does not remind herself.
 */
export function ProfileNextLive({
  providerId,
  hostName,
}: {
  providerId: string;
  hostName: string;
}) {
  const [next, setNext] = useState<NextScheduled | null>(null);
  const [reminding, setReminding] = useState(false);
  const [busy, setBusy] = useState(false);
  const [isOwner, setIsOwner] = useState(false);
  const [signedIn, setSignedIn] = useState(false);
  const supabase = createClient();

  useEffect(() => {
    let live = true;
    (async () => {
      const {
        data: { user },
      } = await supabase.auth.getUser();
      if (!live) return;
      setSignedIn(!!user);
      setIsOwner(!!user && user.id === providerId);

      const { data: rows } = await supabase
        .from('live_sessions')
        .select('id, title, scheduled_for')
        .eq('provider_id', providerId)
        .eq('status', 'scheduled')
        .gt('scheduled_for', new Date().toISOString())
        .order('scheduled_for', { ascending: true })
        .limit(1);
      if (!live) return;
      const row = (rows ?? [])[0] as
        | { id: string; title: string; scheduled_for: string }
        | undefined;
      if (!row) {
        setNext(null);
        return;
      }
      setNext({ id: row.id, title: row.title, scheduledFor: row.scheduled_for });
      if (user && user.id !== providerId) {
        const { data: mine } = await supabase
          .from('live_reminders')
          .select('id')
          .eq('scheduled_session_id', row.id)
          .eq('user_id', user.id)
          .maybeSingle();
        if (live) setReminding(!!mine);
      }
    })();
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [providerId]);

  const toggleRemind = async () => {
    if (!next || busy) return;
    if (!signedIn) {
      showToast('Log in to get notified');
      return;
    }
    setBusy(true);
    const target = !reminding;
    setReminding(target);
    try {
      const res = await fetch('/api/live/remind', {
        method: target ? 'POST' : 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId: next.id }),
      });
      if (!res.ok) throw new Error('remind failed');
      if (target) showToast(`We'll remind you before ${hostName} starts`);
    } catch {
      setReminding(!target);
      showToast('Could not update. Please try again.');
    } finally {
      setBusy(false);
    }
  };

  if (!next) return null;

  return (
    <section className="card-luxe mt-4 p-4">
      <p className="flex items-center gap-1.5 text-[13px] font-bold uppercase tracking-[0.1em] text-neutral-400">
        <Radio className="h-4 w-4 text-red-600" aria-hidden /> Next live
      </p>
      <p className="mt-2 truncate text-sm font-semibold text-charcoal">{next.title}</p>
      <p className="mt-0.5 text-sm text-neutral-500">
        {hostName} · {formatWhen(next.scheduledFor)}
      </p>
      <StartsIn
        iso={next.scheduledFor}
        className="mt-1 block text-sm font-semibold text-red-600"
      />
      <div className="mt-3 flex flex-wrap items-center gap-2">
        {!isOwner && (
          <button
            onClick={toggleRemind}
            disabled={busy}
            aria-pressed={reminding}
            className={`flex min-h-[44px] items-center gap-1.5 rounded-full px-4 text-sm font-bold transition-colors active:scale-[0.98] disabled:opacity-50 ${
              reminding
                ? 'bg-primary text-white'
                : 'border border-primary/30 bg-primary/5 text-primary'
            }`}
          >
            <Bell className="h-4 w-4" aria-hidden />
            {reminding ? "You'll be reminded" : 'Remind me'}
          </button>
        )}
        <AddToCalendarButton
          entry={{
            sessionId: next.id,
            title: next.title,
            hostName,
            startsAt: next.scheduledFor,
          }}
        />
      </div>
    </section>
  );
}
