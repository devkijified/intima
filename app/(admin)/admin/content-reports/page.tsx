'use client';

import { useCallback, useEffect, useState } from 'react';

interface ContentReport {
  id: string;
  reporter_name: string | null;
  target_type: string;
  target_id: string | null;
  target_ref: string | null;
  provider_name: string | null;
  reason: string;
  details: string | null;
  contact_email: string | null;
  created_at: string;
}

const REASON_LABELS: Record<string, string> = {
  posted_without_permission: 'Posted without permission',
  underage: 'Someone under 18',
  harassment: 'Harassment or threats',
  contact_or_solicitation: 'Contact details or selling meetings',
  violence_or_self_harm: 'Violence or self-harm',
  spam: 'Spam',
  other: 'Something else',
};

const TYPE_LABELS: Record<string, string> = {
  post: 'Post',
  vault_item: 'Vault item',
  story: 'Story',
  comment: 'Comment',
};

/**
 * Content reports queue (Standards Phase 5): reports on posts,
 * vault items, stories and comments from the in-app report
 * actions and the public /takedown page. Actioned means the team
 * dealt with the content by hand (removed it, warned the owner);
 * this page records the decision only.
 */
export default function AdminContentReportsPage() {
  const [reports, setReports] = useState<ContentReport[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/admin/content-reports?status=open');
      if (!res.ok) throw new Error('load failed');
      const j = await res.json();
      setReports((j.reports ?? []) as ContentReport[]);
    } catch {
      setError('Could not load the content reports queue.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const decide = async (id: string, action: 'actioned' | 'dismissed') => {
    if (busyId) return;
    setBusyId(id);
    setError('');
    try {
      const res = await fetch('/api/admin/content-reports', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id, action }),
      });
      if (!res.ok) {
        const j = await res.json().catch(() => ({}));
        setError(j.error || 'Could not save that decision.');
        return;
      }
      setReports((prev) => prev.filter((r) => r.id !== id));
    } catch {
      setError('Could not save that decision.');
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="mx-auto w-full max-w-3xl p-4 sm:p-6">
      <h1 className="font-display text-xl font-bold text-charcoal">Content reports</h1>
      <p className="mt-1 text-sm text-charcoal/60">
        Reports on posts, vault items, stories and comments, from the app and from the
        public takedown page. Deal with the content first (remove it, warn the owner),
        then mark the report actioned. Dismiss the ones that do not hold up.
      </p>
      {error && <p className="mt-3 text-sm text-red-600">{error}</p>}
      {loading ? (
        <p className="mt-6 text-sm text-charcoal/60">Loading the queue...</p>
      ) : reports.length === 0 ? (
        <p className="mt-6 text-sm text-charcoal/60">No content reports are waiting.</p>
      ) : (
        <ul className="mt-5 space-y-3">
          {reports.map((r) => (
            <li key={r.id} className="rounded-2xl border border-cream-dark bg-white p-4">
              <div className="flex flex-wrap items-center gap-2">
                <span className="rounded-full bg-primary/10 px-2.5 py-1 text-xs font-bold text-primary">
                  {TYPE_LABELS[r.target_type] ?? r.target_type}
                </span>
                <span className="rounded-full bg-amber-50 px-2.5 py-1 text-xs font-semibold text-amber-700 ring-1 ring-amber-200">
                  {REASON_LABELS[r.reason] ?? r.reason}
                </span>
                <span className="text-xs text-charcoal/45">
                  {new Date(r.created_at).toLocaleString([], {
                    day: 'numeric',
                    month: 'short',
                    hour: '2-digit',
                    minute: '2-digit',
                  })}
                </span>
              </div>
              <p className="mt-2 text-sm text-charcoal">
                Owner: {r.provider_name ?? 'Unknown'}
                {r.reporter_name ? ` · Reported by ${r.reporter_name}` : ' · Reported from the takedown page'}
              </p>
              {r.target_ref && (
                <p className="mt-1 break-all text-xs text-charcoal/55">Locator: {r.target_ref}</p>
              )}
              {r.target_id && (
                <p className="mt-1 break-all text-xs text-charcoal/55">Content id: {r.target_id}</p>
              )}
              {r.details && (
                <p className="mt-2 whitespace-pre-wrap text-sm text-charcoal/75">{r.details}</p>
              )}
              {r.contact_email && (
                <p className="mt-1 text-xs text-charcoal/55">Reply to: {r.contact_email}</p>
              )}
              <div className="mt-3 flex gap-2">
                <button
                  type="button"
                  onClick={() => void decide(r.id, 'actioned')}
                  disabled={busyId === r.id}
                  className="rounded-full bg-primary px-4 py-2 text-sm font-bold text-white disabled:opacity-50"
                >
                  Mark actioned
                </button>
                <button
                  type="button"
                  onClick={() => void decide(r.id, 'dismissed')}
                  disabled={busyId === r.id}
                  className="rounded-full bg-white px-4 py-2 text-sm font-semibold text-charcoal ring-1 ring-black/10 disabled:opacity-50"
                >
                  Dismiss
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
