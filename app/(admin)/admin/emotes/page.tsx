'use client';

import { useCallback, useEffect, useState } from 'react';

interface PendingEmote {
  id: string;
  hostId: string;
  hostName: string;
  name: string;
  imageUrl: string;
  createdAt: string;
}

/**
 * Club emote review queue (Phase 3, item 3.3). Companions upload
 * emotes from their fan club settings; nothing is usable in live
 * chat until a row here is approved. Rejected emotes never
 * render anywhere.
 */
export default function AdminEmotesPage() {
  const [emotes, setEmotes] = useState<PendingEmote[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/admin/emotes');
      if (!res.ok) throw new Error('load failed');
      const j = await res.json();
      setEmotes((j.emotes ?? []) as PendingEmote[]);
    } catch {
      setError('Could not load the emote queue.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const decide = async (id: string, status: 'approved' | 'rejected') => {
    if (busyId) return;
    setBusyId(id);
    setError('');
    try {
      const res = await fetch('/api/admin/emotes', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id, status }),
      });
      if (!res.ok) {
        const j = await res.json().catch(() => ({}));
        setError(j.error || 'Could not save that decision.');
        return;
      }
      setEmotes((prev) => prev.filter((e) => e.id !== id));
    } catch {
      setError('Could not save that decision.');
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="mx-auto w-full max-w-3xl p-4 sm:p-6">
      <h1 className="font-display text-xl font-bold text-charcoal">
        Club emotes
      </h1>
      <p className="mt-1 text-sm text-charcoal/60">
        Emotes wait here until you approve them. Only approved emotes
        can be used in live chat.
      </p>
      {error && <p className="mt-3 text-sm text-red-600">{error}</p>}
      {loading ? (
        <p className="mt-6 text-sm text-charcoal/60">Loading the queue...</p>
      ) : emotes.length === 0 ? (
        <p className="mt-6 text-sm text-charcoal/60">
          No emotes are waiting for review.
        </p>
      ) : (
        <ul className="mt-5 space-y-3">
          {emotes.map((e) => (
            <li
              key={e.id}
              className="flex items-center gap-3 rounded-2xl border border-cream-dark bg-white p-3"
            >
              <img
                src={e.imageUrl}
                alt={`:${e.name}:`}
                className="h-12 w-12 shrink-0 rounded-xl bg-cream object-cover"
                draggable={false}
              />
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-bold text-charcoal">
                  :{e.name}:
                </p>
                <p className="truncate text-sm text-charcoal/55">
                  {e.hostName}
                </p>
              </div>
              <button
                type="button"
                onClick={() => void decide(e.id, 'approved')}
                disabled={busyId === e.id}
                className="shrink-0 rounded-full bg-primary px-4 py-2 text-sm font-bold text-white disabled:opacity-50"
              >
                Approve
              </button>
              <button
                type="button"
                onClick={() => void decide(e.id, 'rejected')}
                disabled={busyId === e.id}
                className="shrink-0 rounded-full bg-white px-4 py-2 text-sm font-semibold text-charcoal ring-1 ring-black/10 disabled:opacity-50"
              >
                Reject
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
