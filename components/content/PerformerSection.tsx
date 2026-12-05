'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { createClient } from '@/lib/supabase/client';
import { HelpTip } from '@/components/ui/Tooltip';
import { BUSINESS_COPY } from '@/lib/content/copy';
import { Loader2, Trash2, Users } from '@/lib/icons';

/**
 * Co-performer consent, Companion side (Standards Phase 5): the
 * section shown for a post, vault item or story flagged as
 * featuring another person. She names each person here; a member
 * is named by username and covered by her own Verification,
 * anyone else needs an ID document and a signed release, which
 * upload to the private performer-docs bucket in her own folder.
 * The item stays in review until every record is approved; she
 * sees review state only, never the review notes.
 */

interface PerformerRecord {
  id: string;
  performer_user_id: string | null;
  performer_name: string | null;
  status: string;
}

const STATUS_LABEL: Record<string, string> = {
  pending: 'Waiting for approval',
  approved: 'Approved',
  rejected: 'Not approved',
};

export function PerformerSection({
  targetType,
  targetId,
}: {
  targetType: 'post' | 'vault_item' | 'story';
  targetId: string;
}) {
  const [records, setRecords] = useState<PerformerRecord[] | null>(null);
  const [mode, setMode] = useState<'member' | 'guest'>('member');
  const [username, setUsername] = useState('');
  const [fullName, setFullName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const idFileRef = useRef<HTMLInputElement>(null);
  const releaseFileRef = useRef<HTMLInputElement>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch(
        `/api/performers?targetType=${targetType}&targetId=${encodeURIComponent(targetId)}`
      );
      if (!res.ok) return;
      const j = await res.json();
      setRecords((j.performers ?? []) as PerformerRecord[]);
    } catch {
      // The section simply stays in its loading state.
    }
  }, [targetType, targetId]);

  useEffect(() => {
    void load();
  }, [load]);

  async function uploadDoc(file: File, kind: 'id' | 'release'): Promise<string> {
    const supabase = createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) throw new Error('Sign in required');
    const ext = file.name.split('.').pop()?.toLowerCase().replace(/[^a-z0-9]/g, '') || 'jpg';
    const path = `${user.id}/${targetId}-${kind}-${Date.now()}.${ext}`;
    const { error: upErr } = await supabase.storage
      .from('performer-docs')
      .upload(path, file, { upsert: false });
    if (upErr) throw new Error('A document upload failed. Please try again.');
    return path;
  }

  async function add() {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      let payload: Record<string, unknown> = { targetType, targetId };
      if (mode === 'member') {
        if (!username.trim()) {
          setError('Add their Intima username.');
          return;
        }
        payload = { ...payload, performerUsername: username.trim() };
      } else {
        if (!fullName.trim()) {
          setError('Add their full name.');
          return;
        }
        const idFile = idFileRef.current?.files?.[0];
        const releaseFile = releaseFileRef.current?.files?.[0];
        if (!idFile || !releaseFile) {
          setError('Add both their ID and the signed release.');
          return;
        }
        const idDocPath = await uploadDoc(idFile, 'id');
        const releasePath = await uploadDoc(releaseFile, 'release');
        payload = { ...payload, performerName: fullName.trim(), idDocPath, releasePath };
      }
      const res = await fetch('/api/performers', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(j.error || 'That could not be saved.');
      setUsername('');
      setFullName('');
      if (idFileRef.current) idFileRef.current.value = '';
      if (releaseFileRef.current) releaseFileRef.current.value = '';
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'That could not be saved.');
    } finally {
      setBusy(false);
    }
  }

  async function remove(id: string) {
    try {
      await fetch('/api/performers', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id }),
      });
      await load();
    } catch {
      // Leave the list as it is.
    }
  }

  const inputCls =
    'w-full rounded-xl border border-neutral-200 px-3.5 py-2.5 text-base text-charcoal outline-none focus:border-[#AC244D]';
  const anyWaiting = (records ?? []).some((r) => r.status !== 'approved');

  return (
    <div className="rounded-2xl border border-neutral-200 bg-neutral-50 p-4">
      <h4 className="flex items-center gap-1 text-sm font-bold text-charcoal">
        <Users className="h-4 w-4" /> {BUSINESS_COPY.performersTitle}
        <HelpTip text={BUSINESS_COPY.performersHelp} />
      </h4>

      {records === null ? (
        <p className="mt-2 flex items-center gap-2 text-sm text-neutral-400">
          <Loader2 className="h-4 w-4 animate-spin" /> Loading
        </p>
      ) : (
        <>
          {records.length > 0 && (
            <ul className="mt-3 space-y-2">
              {records.map((r) => (
                <li
                  key={r.id}
                  className="flex items-center justify-between gap-2 rounded-xl bg-white px-3 py-2"
                >
                  <span className="min-w-0">
                    <span className="block truncate text-sm font-medium text-charcoal">
                      {r.performer_name ?? 'Intima member'}
                    </span>
                    <span
                      className={`text-xs ${
                        r.status === 'approved'
                          ? 'text-emerald-600'
                          : r.status === 'rejected'
                            ? 'text-red-500'
                            : 'text-amber-600'
                      }`}
                    >
                      {STATUS_LABEL[r.status] ?? r.status}
                    </span>
                  </span>
                  {r.status === 'pending' && (
                    <button
                      type="button"
                      onClick={() => remove(r.id)}
                      aria-label="Remove"
                      className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-neutral-400 active:scale-95"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  )}
                </li>
              ))}
            </ul>
          )}
          {records.length > 0 && anyWaiting && (
            <p className="mt-2 text-xs text-neutral-500">{BUSINESS_COPY.performerPendingNote}</p>
          )}
        </>
      )}

      <div className="mt-3 flex gap-2">
        {(
          [
            ['member', 'Intima member'],
            ['guest', 'Not a member'],
          ] as const
        ).map(([value, label]) => (
          <button
            key={value}
            type="button"
            onClick={() => setMode(value)}
            aria-pressed={mode === value}
            className={`min-h-[40px] flex-1 rounded-full border px-3 py-1.5 text-sm font-medium transition-all active:scale-95 ${
              mode === value
                ? 'border-charcoal bg-charcoal text-white'
                : 'border-neutral-200 bg-white text-neutral-700'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {mode === 'member' ? (
        <label className="mt-3 block">
          <span className="text-xs font-semibold text-neutral-500">
            {BUSINESS_COPY.performerMemberLabel}
          </span>
          <input
            className={`${inputCls} mt-1`}
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            placeholder="their username"
          />
        </label>
      ) : (
        <>
          <label className="mt-3 block">
            <span className="text-xs font-semibold text-neutral-500">
              {BUSINESS_COPY.performerNameLabel}
            </span>
            <input
              className={`${inputCls} mt-1`}
              value={fullName}
              onChange={(e) => setFullName(e.target.value)}
              placeholder="Full name on their ID"
            />
          </label>
          <label className="mt-3 block">
            <span className="text-xs font-semibold text-neutral-500">
              {BUSINESS_COPY.performerDocsLabel}: their ID
            </span>
            <input ref={idFileRef} type="file" accept="image/*,.pdf" className="mt-1 block w-full text-sm" />
          </label>
          <label className="mt-3 block">
            <span className="text-xs font-semibold text-neutral-500">
              {BUSINESS_COPY.performerDocsLabel}: the signed release
            </span>
            <input ref={releaseFileRef} type="file" accept="image/*,.pdf" className="mt-1 block w-full text-sm" />
          </label>
        </>
      )}

      {error && <p className="mt-2 text-sm text-red-600">{error}</p>}
      <button
        type="button"
        onClick={add}
        disabled={busy}
        className="mt-3 inline-flex min-h-[44px] items-center gap-2 rounded-full bg-charcoal px-4 py-2 text-sm font-semibold text-white disabled:opacity-50"
        style={{ touchAction: 'manipulation' }}
      >
        {busy && <Loader2 className="h-4 w-4 animate-spin" />}
        {BUSINESS_COPY.performerAdd}
      </button>
    </div>
  );
}
