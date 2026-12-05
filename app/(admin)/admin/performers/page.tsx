'use client';

import { useCallback, useEffect, useState } from 'react';

interface PerformerRow {
  id: string;
  owner_name: string;
  target_type: string;
  target_id: string;
  performer_user_id: string | null;
  performer_name: string | null;
  performer_member_name: string | null;
  performer_member_verified: boolean | null;
  id_doc_url: string | null;
  release_url: string | null;
  created_at: string;
}

const TYPE_LABELS: Record<string, string> = {
  post: 'Post',
  vault_item: 'Vault item',
  story: 'Story',
};

/**
 * Co-performer consent queue (Standards Phase 5). A post, vault
 * item or story flagged as featuring another person cannot
 * publish until every consent record on it is approved here.
 * Member performers are covered by their own member Verification
 * (no documents); everyone else needs an ID document and a
 * signed release on file. These records are never shown to
 * members.
 */
export default function AdminPerformersPage() {
  const [rows, setRows] = useState<PerformerRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/admin/performers?status=pending');
      if (!res.ok) throw new Error('load failed');
      const j = await res.json();
      setRows((j.performers ?? []) as PerformerRow[]);
    } catch {
      setError('Could not load the consent queue.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const decide = async (id: string, action: 'approve' | 'reject') => {
    if (busyId) return;
    setBusyId(id);
    setError('');
    try {
      const res = await fetch('/api/admin/performers', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id, action }),
      });
      if (!res.ok) {
        const j = await res.json().catch(() => ({}));
        setError(j.error || 'Could not save that decision.');
        return;
      }
      setRows((prev) => prev.filter((r) => r.id !== id));
    } catch {
      setError('Could not save that decision.');
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="mx-auto w-full max-w-3xl p-4 sm:p-6">
      <h1 className="font-display text-xl font-bold text-charcoal">Performer consent</h1>
      <p className="mt-1 text-sm text-charcoal/60">
        When a Companion flags a post, vault item or story as featuring another person,
        it cannot publish until every person named on it has an approved record here.
        Members of Intima are covered by their own Verification. Anyone else needs an
        ID document and a signed release on file. These records are never shown to
        members.
      </p>
      <p className="mt-3 rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
        Note: the exact record keeping duties for content featuring other people depend
        on the jurisdiction and must be confirmed by counsel before launch. This queue
        is the operational record only.
      </p>
      {error && <p className="mt-3 text-sm text-red-600">{error}</p>}
      {loading ? (
        <p className="mt-6 text-sm text-charcoal/60">Loading the queue...</p>
      ) : rows.length === 0 ? (
        <p className="mt-6 text-sm text-charcoal/60">No consent records are waiting.</p>
      ) : (
        <ul className="mt-5 space-y-3">
          {rows.map((r) => (
            <li key={r.id} className="rounded-2xl border border-cream-dark bg-white p-4">
              <div className="flex flex-wrap items-center gap-2">
                <span className="rounded-full bg-primary/10 px-2.5 py-1 text-xs font-bold text-primary">
                  {TYPE_LABELS[r.target_type] ?? r.target_type}
                </span>
                <span className="text-xs text-charcoal/45">
                  Filed by {r.owner_name} ·{' '}
                  {new Date(r.created_at).toLocaleString([], {
                    day: 'numeric',
                    month: 'short',
                    hour: '2-digit',
                    minute: '2-digit',
                  })}
                </span>
              </div>
              <p className="mt-2 text-sm text-charcoal">
                Performer:{' '}
                {r.performer_user_id
                  ? `${r.performer_member_name ?? 'Intima member'} (member, ${
                      r.performer_member_verified
                        ? 'Verification stands'
                        : 'Verification NOT standing: check before approving'
                    })`
                  : (r.performer_name ?? 'Unnamed')}
              </p>
              <p className="mt-1 break-all text-xs text-charcoal/55">
                Content id: {r.target_id}
              </p>
              {(r.id_doc_url || r.release_url) && (
                <p className="mt-2 flex gap-3 text-sm font-semibold">
                  {r.id_doc_url && (
                    <a href={r.id_doc_url} target="_blank" rel="noreferrer" className="text-primary underline">
                      View ID document
                    </a>
                  )}
                  {r.release_url && (
                    <a href={r.release_url} target="_blank" rel="noreferrer" className="text-primary underline">
                      View signed release
                    </a>
                  )}
                </p>
              )}
              <div className="mt-3 flex gap-2">
                <button
                  type="button"
                  onClick={() => void decide(r.id, 'approve')}
                  disabled={busyId === r.id}
                  className="rounded-full bg-primary px-4 py-2 text-sm font-bold text-white disabled:opacity-50"
                >
                  Approve
                </button>
                <button
                  type="button"
                  onClick={() => void decide(r.id, 'reject')}
                  disabled={busyId === r.id}
                  className="rounded-full bg-white px-4 py-2 text-sm font-semibold text-charcoal ring-1 ring-black/10 disabled:opacity-50"
                >
                  Reject
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
