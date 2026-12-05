'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { HelpTip } from '@/components/ui/Tooltip';
import { CLUB_COPY } from '@/lib/content/copy';
import {
  EMOTE_MAX_BYTES,
  EMOTE_MAX_PER_CLUB,
  EMOTE_NAME_RE,
} from '@/lib/live/emotes';
import { imageSize } from '@/lib/uploads/imageSize';
import { createClient } from '@/lib/supabase/client';

interface ClubEmoteRow {
  id: string;
  name: string;
  imageUrl: string;
  status: 'pending' | 'approved' | 'rejected';
}

/**
 * Club emotes manager (Phase 3, item 3.3), on the Companion's
 * fan club settings surface. She uploads square 128 by 128
 * images under 60 KB; each one waits in the admin review queue
 * and only goes live in chat when approved. The same checks run
 * again on the server; the client checks exist so she hears
 * about a wrong file before it travels.
 */
export function ClubEmotesManager() {
  const [emotes, setEmotes] = useState<ClubEmoteRow[]>([]);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const fileRef = useRef<HTMLInputElement>(null);

  const loadFor = useCallback(async (hostId: string) => {
    try {
      const res = await fetch(
        `/api/clubs/emotes?hostId=${encodeURIComponent(hostId)}&manage=1`
      );
      if (!res.ok) return;
      const j = await res.json();
      setEmotes(
        ((j.emotes ?? []) as ClubEmoteRow[]).filter(
          (e) => e.status !== 'rejected'
        )
      );
    } catch {
      /* the manager is best effort */
    }
  }, []);

  const reloadMine = useCallback(async () => {
    const supabase = createClient();
    const { data: { user } } = await supabase.auth.getUser();
    if (user) await loadFor(user.id);
  }, [loadFor]);

  useEffect(() => {
    void reloadMine();
  }, [reloadMine]);

  const statusLabel = (s: ClubEmoteRow['status']) =>
    s === 'approved'
      ? CLUB_COPY.emoteApproved
      : s === 'rejected'
        ? CLUB_COPY.emoteRejected
        : CLUB_COPY.emotePending;

  const upload = async () => {
    const file = fileRef.current?.files?.[0];
    const emoteName = name.trim().toLowerCase();
    setError('');
    setNotice('');
    if (!EMOTE_NAME_RE.test(emoteName)) {
      setError(CLUB_COPY.emoteBadName);
      return;
    }
    if (!file) {
      setError(CLUB_COPY.emoteBadImage);
      return;
    }
    if (file.size > EMOTE_MAX_BYTES) {
      setError(CLUB_COPY.emoteBadImage);
      return;
    }
    const bytes = new Uint8Array(await file.arrayBuffer());
    const size = imageSize(bytes);
    if (!size || size.width !== 128 || size.height !== 128) {
      setError(CLUB_COPY.emoteBadImage);
      return;
    }
    setBusy(true);
    try {
      const form = new FormData();
      form.append('name', emoteName);
      form.append('file', file);
      const res = await fetch('/api/clubs/emotes', {
        method: 'POST',
        body: form,
      });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(j.error || 'Could not add that emote.');
        return;
      }
      setName('');
      if (fileRef.current) fileRef.current.value = '';
      setNotice(CLUB_COPY.emotePending);
      await reloadMine();
    } catch {
      setError('Could not add that emote.');
    } finally {
      setBusy(false);
    }
  };

  const remove = async (id: string) => {
    setBusy(true);
    setError('');
    try {
      const res = await fetch(
        `/api/clubs/emotes?id=${encodeURIComponent(id)}`,
        { method: 'DELETE' }
      );
      if (res.ok) {
        setEmotes((prev) => prev.filter((e) => e.id !== id));
      } else {
        setError('Could not remove that emote.');
      }
    } catch {
      setError('Could not remove that emote.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mt-5 border-t border-cream-dark pt-4">
      <p className="flex items-center gap-1 text-sm font-bold text-charcoal">
        {CLUB_COPY.emotesTitle}
        <HelpTip text={CLUB_COPY.emotesHint} />
      </p>
      {emotes.length > 0 && (
        <ul className="mt-3 space-y-2">
          {emotes.map((e) => (
            <li key={e.id} className="flex items-center gap-3">
              <img
                src={e.imageUrl}
                alt={`:${e.name}:`}
                className="h-9 w-9 shrink-0 rounded-lg bg-cream object-cover"
                draggable={false}
              />
              <span className="min-w-0 flex-1 truncate text-sm font-semibold text-charcoal">
                :{e.name}:
              </span>
              <span
                className={`shrink-0 rounded-full px-2 py-1 text-[11px] font-bold ${
                  e.status === 'approved'
                    ? 'bg-gold/20 text-charcoal'
                    : 'bg-cream-dark/60 text-charcoal/60'
                }`}
              >
                {statusLabel(e.status)}
              </span>
              <button
                type="button"
                onClick={() => void remove(e.id)}
                disabled={busy}
                className="shrink-0 text-sm font-semibold text-primary disabled:opacity-50"
              >
                Remove
              </button>
            </li>
          ))}
        </ul>
      )}
      {emotes.length < EMOTE_MAX_PER_CLUB ? (
        <div className="mt-3 space-y-2">
          <label className="block">
            <span className="text-sm font-semibold text-charcoal">
              {CLUB_COPY.emoteNameLabel}
            </span>
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="wave"
              className="mt-1 w-full rounded-2xl border border-cream-dark bg-white px-3.5 py-2.5 text-base text-charcoal outline-none focus:border-primary"
            />
          </label>
          <input
            ref={fileRef}
            type="file"
            accept="image/png,image/gif,image/jpeg,image/webp"
            className="block w-full text-sm text-charcoal/70"
          />
          <button
            type="button"
            onClick={() => void upload()}
            disabled={busy}
            className="inline-flex min-h-[44px] items-center rounded-full bg-primary px-5 py-2 text-sm font-bold text-white transition-all active:scale-[0.98] disabled:opacity-50"
          >
            {busy ? 'Adding...' : 'Add emote'}
          </button>
        </div>
      ) : (
        <p className="mt-2 text-sm text-charcoal/60">{CLUB_COPY.emoteLimit}</p>
      )}
      {notice && <p className="mt-2 text-sm text-charcoal/70">{notice}</p>}
      {error && <p className="mt-2 text-sm text-red-600">{error}</p>}
    </div>
  );
}
