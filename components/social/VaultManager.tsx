'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { createClient } from '@/lib/supabase/client';
import { reencodeImage } from '@/lib/uploads/reencode';
import { showToast } from '@/lib/toast';
import { HelpTip } from '@/components/ui/Tooltip';
import { POST_COPY, BUSINESS_COPY } from '@/lib/content/copy';
import { PerformerSection } from '@/components/content/PerformerSection';
import { Camera, Loader2, Play, Save, Trash2 } from '@/lib/icons';

/**
 * The vault manager (Phase 4), on the Companion's profile edit
 * page. Every upload lands in vault_items (the store private
 * snaps became in migration 115) and waits for the same human
 * review. Each item shows where it is used (posts and messages),
 * carries a folder and tags she can edit, and deletes with an
 * extra confirm when it sits inside a live pay to view post.
 * Thumbnails come from the private snaps detail read, which
 * already signs owner URLs for the same rows.
 */

const BUCKET = 'private-snaps';
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const MAX_VIDEO_BYTES = 50 * 1024 * 1024;

interface VaultItem {
  id: string;
  mediaType: 'image' | 'video';
  caption: string | null;
  folder: string;
  tags: string[];
  reviewStatus: string;
  rejectReason: string | null;
  featuresAnotherPerson?: boolean;
  durationSeconds: number | null;
  usedIn: { posts: number; messages: number };
  url?: string;
}

async function readVideoDuration(file: File): Promise<number | null> {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const v = document.createElement('video');
    const done = (val: number | null) => {
      URL.revokeObjectURL(url);
      resolve(val);
    };
    const timer = window.setTimeout(() => done(null), 6000);
    v.preload = 'metadata';
    v.onloadedmetadata = () => {
      window.clearTimeout(timer);
      done(Number.isFinite(v.duration) ? v.duration : null);
    };
    v.onerror = () => {
      window.clearTimeout(timer);
      done(null);
    };
    v.src = url;
  });
}

function extForBlob(blob: Blob, fallbackName: string): string {
  if (blob.type === 'image/png') return 'png';
  if (blob.type === 'image/jpeg') return 'jpg';
  if (blob.type === 'image/webp') return 'webp';
  if (blob.type === 'image/gif') return 'gif';
  return (
    (fallbackName.split('.').pop() || 'jpg').toLowerCase().replace(/[^a-z0-9]/g, '') ||
    'jpg'
  );
}

export function VaultManager() {
  const [items, setItems] = useState<VaultItem[] | null>(null);
  const [myId, setMyId] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [featuresAnother, setFeaturesAnother] = useState(false);
  const [peopleOpenFor, setPeopleOpenFor] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [tagDrafts, setTagDrafts] = useState<Record<string, string>>({});
  const [folderDrafts, setFolderDrafts] = useState<Record<string, string>>({});
  const fileRef = useRef<HTMLInputElement>(null);

  const load = useCallback(async () => {
    try {
      const supabase = createClient();
      const {
        data: { user },
      } = await supabase.auth.getUser();
      if (!user) return;
      setMyId(user.id);
      const [vaultRes, snapsRes] = await Promise.all([
        fetch('/api/vault'),
        fetch(`/api/private-snaps?provider_id=${encodeURIComponent(user.id)}&detail=1`),
      ]);
      if (!vaultRes.ok) {
        setItems([]);
        return;
      }
      const vj = await vaultRes.json();
      const urlById = new Map<string, string>();
      if (snapsRes.ok) {
        const sj = await snapsRes.json();
        for (const s of (sj.snaps ?? []) as { id: string; url: string }[]) {
          urlById.set(s.id, s.url);
        }
      }
      setItems(
        ((vj.items ?? []) as VaultItem[]).map((i) => ({
          ...i,
          url: urlById.get(i.id),
        }))
      );
    } catch {
      setItems([]);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function upload(file: File) {
    if (!myId || uploading) return;
    setUploading(true);
    setError('');
    let uploadedPath: string | null = null;
    try {
      const supabase = createClient();
      const isImage = file.type.startsWith('image/');
      const isVideo = file.type.startsWith('video/');
      if (!isImage && !isVideo) throw new Error('Please choose a photo or a video file.');
      let data: Blob;
      let contentType: string;
      let ext: string;
      let durationSeconds: number | null = null;
      if (isImage) {
        if (file.size > MAX_IMAGE_BYTES) {
          throw new Error('That photo is too large. Please keep photos under 10MB.');
        }
        data = await reencodeImage(file);
        contentType = data.type || file.type || 'image/jpeg';
        ext = extForBlob(data, file.name);
      } else {
        if (file.size > MAX_VIDEO_BYTES) {
          throw new Error('That video is too large. Please keep videos under 50MB.');
        }
        durationSeconds = await readVideoDuration(file);
        if (durationSeconds === null) {
          throw new Error('We could not read that video. Please try another file.');
        }
        if (durationSeconds < 30) {
          throw new Error(
            `That video is ${Math.round(durationSeconds)} seconds. Videos here must be at least 30 seconds.`
          );
        }
        data = file;
        contentType = file.type || 'video/mp4';
        ext =
          (file.name.split('.').pop() || 'mp4').toLowerCase().replace(/[^a-z0-9]/g, '') ||
          'mp4';
      }
      const path = `${myId}/snap-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${ext}`;
      const { error: upErr } = await supabase.storage
        .from(BUCKET)
        .upload(path, data, { contentType, upsert: false });
      if (upErr) throw upErr;
      uploadedPath = path;
      const res = await fetch('/api/vault', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          storagePath: path,
          mediaType: isImage ? 'image' : 'video',
          durationSeconds: durationSeconds ?? undefined,
          featuresAnotherPerson: featuresAnother,
        }),
      });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(j.error || 'Could not add that to your vault.');
      showToast('Added to your vault. It joins your posts once our team approves it.');
      await load();
    } catch (err) {
      if (uploadedPath) {
        const supabase = createClient();
        void supabase.storage.from(BUCKET).remove([uploadedPath]);
      }
      setError(err instanceof Error ? err.message : 'Could not add that to your vault.');
    } finally {
      setUploading(false);
      if (fileRef.current) fileRef.current.value = '';
    }
  }

  async function saveMeta(item: VaultItem) {
    const tagsRaw = tagDrafts[item.id];
    const folderRaw = folderDrafts[item.id];
    const payload: Record<string, unknown> = { id: item.id };
    if (tagsRaw !== undefined) {
      payload.tags = tagsRaw.split(',').map((t) => t.trim()).filter(Boolean);
    }
    if (folderRaw !== undefined && folderRaw.trim()) payload.folder = folderRaw.trim();
    const res = await fetch('/api/vault', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (res.ok) {
      showToast('Saved.');
      await load();
    } else {
      const j = await res.json().catch(() => ({}));
      setError(j.error || 'Could not save that.');
    }
  }

  async function remove(item: VaultItem, confirmed: boolean) {
    const res = await fetch(
      `/api/vault?id=${encodeURIComponent(item.id)}${confirmed ? '&confirm=1' : ''}`,
      { method: 'DELETE' }
    );
    if (res.status === 409) {
      if (window.confirm(POST_COPY.vaultDeletePpvConfirm)) {
        await remove(item, true);
      }
      return;
    }
    if (res.ok) {
      showToast('Deleted from your vault.');
      await load();
    } else {
      const j = await res.json().catch(() => ({}));
      setError(j.error || 'Could not delete that item.');
    }
  }

  return (
    <div className="mt-6 border-t border-neutral-100 pt-5">
      <h3 className="flex items-center gap-1 font-display text-base font-semibold text-charcoal">
        {POST_COPY.vaultTitle}
        <HelpTip text={POST_COPY.vaultHint} />
      </h3>
      <div className="mt-3">
        <input
          ref={fileRef}
          type="file"
          accept="image/*,video/*"
          className="hidden"
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) void upload(f);
          }}
        />
        <button
          type="button"
          onClick={() => fileRef.current?.click()}
          disabled={uploading}
          className="inline-flex min-h-[44px] items-center gap-2 rounded-full bg-white px-5 py-2 text-[13px] font-semibold text-neutral-700 shadow-soft ring-1 ring-black/[0.08] transition-all active:scale-[0.98] disabled:opacity-50"
        >
          {uploading ? (
            <Loader2 className="h-4 w-4 animate-spin" />
          ) : (
            <Camera className="h-4 w-4" />
          )}
          {uploading ? 'Uploading...' : 'Add a photo or video'}
        </button>
        <label className="mt-3 flex items-center justify-between gap-3">
          <span className="flex items-center gap-1 text-xs font-semibold uppercase tracking-wider text-neutral-400">
            {BUSINESS_COPY.featuresAnotherLabel}
            <HelpTip text={BUSINESS_COPY.performersHelp} />
          </span>
          <button
            type="button"
            role="switch"
            aria-checked={featuresAnother}
            onClick={() => setFeaturesAnother(!featuresAnother)}
            className={`relative h-7 w-12 shrink-0 rounded-full transition-colors ${featuresAnother ? 'bg-[#AC244D]' : 'bg-neutral-300'}`}
            style={{ touchAction: 'manipulation' }}
          >
            <span
              className={`absolute top-0.5 h-6 w-6 rounded-full bg-white shadow transition-transform ${featuresAnother ? 'translate-x-[22px]' : 'translate-x-0.5'}`}
            />
          </button>
        </label>
        <p className="mt-2 text-xs text-neutral-400">
          Photos are cleaned of location data before they upload. New items wait for review before they can be posted.
        </p>
      </div>
      {error && <p className="mt-2 text-sm text-red-600">{error}</p>}
      {items === null ? (
        <p className="mt-4 flex items-center gap-2 text-sm text-neutral-400">
          <Loader2 className="h-4 w-4 animate-spin" /> Loading your vault
        </p>
      ) : items.length === 0 ? (
        <p className="mt-4 text-sm text-neutral-400">{POST_COPY.vaultEmpty}</p>
      ) : (
        <div className="mt-4 space-y-4">
          {items.map((item) => (
            <div key={item.id} className="flex gap-3 rounded-2xl border border-neutral-100 p-3">
              <div className="relative h-20 w-16 shrink-0 overflow-hidden rounded-xl bg-neutral-100">
                {item.url && item.mediaType === 'image' ? (
                  <img src={item.url} alt="" className="h-full w-full object-cover" draggable={false} />
                ) : item.url && item.mediaType === 'video' ? (
                  <span className="flex h-full w-full items-center justify-center text-neutral-400">
                    <Play className="h-6 w-6" />
                  </span>
                ) : null}
              </div>
              <div className="min-w-0 flex-1">
                <p className="text-xs font-medium text-neutral-500">
                  {item.reviewStatus === 'approved'
                    ? 'Live'
                    : item.reviewStatus === 'rejected'
                      ? 'Not approved'
                      : 'Waiting for review'}
                  {' · '}
                  {POST_COPY.vaultUsedIn(item.usedIn.posts, item.usedIn.messages)}
                </p>
                {item.rejectReason && (
                  <p className="mt-0.5 text-xs text-red-500">{item.rejectReason}</p>
                )}
                <label className="mt-2 block text-[11px] font-semibold uppercase tracking-wider text-neutral-400">
                  {POST_COPY.vaultFolderLabel}
                </label>
                <input
                  className="mt-1 w-full rounded-lg border border-neutral-200 px-2.5 py-2 text-base text-charcoal outline-none focus:border-[#AC244D]"
                  defaultValue={item.folder}
                  onChange={(e) =>
                    setFolderDrafts((d) => ({ ...d, [item.id]: e.target.value }))
                  }
                />
                <label className="mt-2 block text-[11px] font-semibold uppercase tracking-wider text-neutral-400">
                  {POST_COPY.vaultTagsLabel}
                </label>
                <input
                  className="mt-1 w-full rounded-lg border border-neutral-200 px-2.5 py-2 text-base text-charcoal outline-none focus:border-[#AC244D]"
                  placeholder={POST_COPY.vaultTagsPlaceholder}
                  defaultValue={item.tags.join(', ')}
                  onChange={(e) =>
                    setTagDrafts((d) => ({ ...d, [item.id]: e.target.value }))
                  }
                />
                <div className="mt-2 flex gap-2">
                  <button
                    type="button"
                    onClick={() => void saveMeta(item)}
                    className="inline-flex min-h-[40px] items-center gap-1 rounded-full bg-neutral-100 px-4 py-1.5 text-[13px] font-semibold text-neutral-700 active:scale-95"
                  >
                    <Save className="h-3.5 w-3.5" /> Save
                  </button>
                  {item.featuresAnotherPerson && (
                    <button
                      type="button"
                      onClick={() =>
                        setPeopleOpenFor(peopleOpenFor === item.id ? null : item.id)
                      }
                      className="inline-flex min-h-[40px] items-center gap-1 rounded-full bg-neutral-100 px-4 py-1.5 text-[13px] font-semibold text-neutral-700 active:scale-95"
                    >
                      {BUSINESS_COPY.performersTitle}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      if (window.confirm(POST_COPY.vaultDeleteConfirm)) {
                        void remove(item, false);
                      }
                    }}
                    className="inline-flex min-h-[40px] items-center gap-1 rounded-full bg-white px-4 py-1.5 text-[13px] font-semibold text-red-600 ring-1 ring-red-100 active:scale-95"
                  >
                    <Trash2 className="h-3.5 w-3.5" /> Delete
                  </button>
                </div>
                {item.featuresAnotherPerson && peopleOpenFor === item.id && (
                  <div className="mt-3">
                    <PerformerSection targetType="vault_item" targetId={item.id} />
                  </div>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
