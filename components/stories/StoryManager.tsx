'use client';

import { useEffect, useRef, useState } from 'react';
import { createClient } from '@/lib/supabase/client';
import { Plus, Loader2, Trash2, Eye } from '@/lib/icons';
import { HelpTip } from '@/components/ui/Tooltip';
import { CONTACT_WARNING, scanForLeaks, leakWarning } from '@/lib/moderation/contactCheck';
import { resolveStoryList } from '@/lib/stories/media';
import { reencodeImage } from '@/lib/uploads/reencode';
import { BUSINESS_COPY } from '@/lib/content/copy';
import { PerformerSection } from '@/components/content/PerformerSection';

/**
 * Provider story manager: post a 24h story (photo/video + caption),
 * see active stories with view counts, delete.
 * Media hosting: upload the file and it lands in the private
 * story-media bucket (migration 112), served to viewers only
 * through signed URLs from the server route; pasting an outside
 * URL still works for public stories.
 */
export function StoryManager() {
  const [stories, setStories] = useState<{ id: string; media_url: string; media_type: string; caption: string | null; created_at: string; is_subscribers_only: boolean; views: number }[]>([]);
  const [url, setUrl] = useState('');
  const [caption, setCaption] = useState('');
  const [isVideo, setIsVideo] = useState(false);
  const [subscribersOnly, setSubscribersOnly] = useState(false);
  const [featuresAnother, setFeaturesAnother] = useState(false);
  // A story flagged as featuring another person is held back
  // (inserted already expired, so nobody can see it) until every
  // named performer holds an approved consent record; then she
  // publishes it from here and its 24 hours start.
  const [heldStoryId, setHeldStoryId] = useState<string | null>(null);
  const [publishingHeld, setPublishingHeld] = useState(false);
  const [heldMsg, setHeldMsg] = useState('');
  const [posting, setPosting] = useState(false);
  const [uploading, setUploading] = useState(false);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const [blocked, setBlocked] = useState(false);
  const [blockedMsg, setBlockedMsg] = useState('');
  const [loading, setLoading] = useState(true);

  const load = async () => {
    const supabase = createClient();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) { setLoading(false); return; }
    const { data } = await supabase
      .from('stories')
      .select('id, media_url, media_type, caption, created_at, is_subscribers_only')
      .eq('provider_id', user.id)
      .gt('expires_at', new Date().toISOString())
      .order('created_at', { ascending: false });
    const withViews = await Promise.all(
      (data ?? []).map(async (s) => {
        const { count } = await supabase
          .from('story_views')
          .select('story_id', { count: 'exact', head: true })
          .eq('story_id', s.id);
        return { ...s, views: count ?? 0 };
      })
    );
    // Her own bucket media resolves through the same server
    // route viewers use (she passes as the owner).
    setStories(await resolveStoryList(withViews));
    // A held story (flagged, waiting on consent) from an earlier
    // visit: surface it again so she can finish and publish it.
    const { data: held } = await supabase
      .from('stories')
      .select('id')
      .eq('provider_id', user.id)
      .eq('features_another_person', true)
      .lte('expires_at', new Date().toISOString())
      .gt('created_at', new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString())
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    setHeldStoryId(held?.id ?? null);
    setLoading(false);
  };

  useEffect(() => { load(); }, []);

  const post = async () => {
    const media = url.trim();
    if (!media || posting) return;
    const scan = scanForLeaks(caption);
    if (!scan.clean) {
      setBlockedMsg(leakWarning(scan.leaks));
      setBlocked(true);
      return;
    }
    setBlocked(false);
    setPosting(true);
    const supabase = createClient();
    const { data: { user } } = await supabase.auth.getUser();
    if (user) {
      const { data: inserted } = await supabase
        .from('stories')
        .insert({
          provider_id: user.id,
          media_url: media,
          media_type: isVideo ? 'video' : 'photo',
          caption: caption.trim() || null,
          is_subscribers_only: subscribersOnly,
          features_another_person: featuresAnother,
          // A flagged story starts already expired: invisible to
          // everyone until its consent records clear and she
          // publishes it from the held panel below.
          ...(featuresAnother ? { expires_at: new Date().toISOString() } : {}),
        })
        .select('id')
        .single();
      setUrl('');
      setCaption('');
      setSubscribersOnly(false);
      if (featuresAnother && inserted?.id) {
        setHeldStoryId(inserted.id as string);
        setFeaturesAnother(false);
      }
      await load();
    }
    setPosting(false);
  };

  const publishHeld = async () => {
    if (!heldStoryId || publishingHeld) return;
    setPublishingHeld(true);
    setHeldMsg('');
    try {
      const res = await fetch(
        `/api/performers?targetType=story&targetId=${encodeURIComponent(heldStoryId)}`
      );
      const j = res.ok ? await res.json() : { performers: [] };
      const records = (j.performers ?? []) as { status: string }[];
      if (records.length === 0 || records.some((r) => r.status !== 'approved')) {
        setHeldMsg(BUSINESS_COPY.performerPendingNote);
        return;
      }
      const supabase = createClient();
      const { error } = await supabase
        .from('stories')
        .update({
          expires_at: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
        })
        .eq('id', heldStoryId);
      if (error) throw error;
      setHeldStoryId(null);
      await load();
    } catch {
      setHeldMsg('That did not work. Please try again.');
    } finally {
      setPublishingHeld(false);
    }
  };

  const remove = async (id: string) => {
    const supabase = createClient();
    await supabase.from('stories').delete().eq('id', id);
    setStories((prev) => prev.filter((s) => s.id !== id));
  };

  /**
   * Upload the picked file into the private story-media bucket
   * under the Companion's own folder (the bucket policies only
   * allow that folder) and put the returned storage path in the
   * URL field, so the normal post flow stores the path. Images
   * are re-encoded before upload, like chat media.
   */
  const uploadStoryFile = async (file: File) => {
    if (uploading) return;
    setUploading(true);
    try {
      const supabase = createClient();
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) return;
      const isVideoFile = file.type.startsWith('video/');
      const rand = Math.random().toString(36).slice(2, 8);
      let body: Blob = file;
      let ext = (file.name.split('.').pop() ?? 'jpg').toLowerCase();
      if (!isVideoFile && file.type.startsWith('image/')) {
        body = await reencodeImage(file);
        ext =
          body.type === 'image/png'
            ? 'png'
            : body.type === 'image/gif'
              ? 'gif'
              : 'jpg';
      }
      const path = `${user.id}/${Date.now()}-${rand}.${ext}`;
      const { error } = await supabase.storage
        .from('story-media')
        .upload(path, body, { contentType: body.type || file.type, upsert: false });
      if (error) {
        alert('That file could not be uploaded. Please try again.');
        return;
      }
      setIsVideo(isVideoFile);
      setUrl(path);
    } catch {
      alert('That file could not be uploaded. Please try again.');
    } finally {
      setUploading(false);
    }
  };

  return (
    <div className="card-luxe p-6">
      <h2 className="mb-1 font-display text-lg font-semibold tracking-tight text-charcoal">Stories</h2>
      <p className="mb-4 text-xs text-neutral-500">
        Post 24-hour stories like WhatsApp Status. Clients see them in the story tray.
      </p>

      <div className="space-y-3">
        <div className="flex gap-2">
          <input
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            placeholder="Photo or video URL"
            className="w-full rounded-2xl border border-neutral-200 px-4 py-3 text-base outline-none focus:border-primary md:text-sm"
          />
          <input
            ref={fileRef}
            type="file"
            accept="image/*,video/*"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void uploadStoryFile(f);
              e.target.value = '';
            }}
          />
          <button
            type="button"
            onClick={() => fileRef.current?.click()}
            disabled={uploading}
            className="shrink-0 rounded-2xl bg-neutral-100 px-4 py-3 text-sm font-semibold text-charcoal disabled:opacity-50"
          >
            {uploading ? 'Uploading…' : 'Upload'}
          </button>
        </div>
        <p className="text-[11px] text-neutral-500">
          Uploading keeps your story inside Intima, where fan club stories stay members only. A pasted link is public to anyone who has it.
        </p>
        <input
          value={caption}
          onChange={(e) => setCaption(e.target.value)}
          placeholder="Caption (optional, 200 chars)"
          maxLength={200}
          className="w-full rounded-2xl border border-neutral-200 px-4 py-3 text-base outline-none focus:border-primary md:text-sm"
        />
        <div className="flex items-center gap-3">
          <label className="flex items-center gap-2 text-sm text-neutral-600">
            <input
              type="checkbox"
              checked={isVideo}
              onChange={(e) => setIsVideo(e.target.checked)}
              className="h-4 w-4 accent-[#AC244D]"
            />
            This is a video
          </label>
          <label className="flex items-center gap-2 text-sm text-neutral-600">
            <input
              type="checkbox"
              checked={subscribersOnly}
              onChange={(e) => setSubscribersOnly(e.target.checked)}
              className="h-4 w-4 accent-[#C9A84C]"
            />
            Subscribers only
          </label>
          <HelpTip text="Only your fan club members can open a subscribers only story. It stays hidden from everyone else." />
          <label className="flex items-center gap-2 text-sm text-neutral-600">
            <input
              type="checkbox"
              checked={featuresAnother}
              onChange={(e) => setFeaturesAnother(e.target.checked)}
              className="h-4 w-4 accent-[#AC244D]"
            />
            {BUSINESS_COPY.featuresAnotherLabel}
          </label>
          <HelpTip text={BUSINESS_COPY.performersHelp} />
          {blocked && (
            <p className="rounded-2xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
              {blockedMsg || CONTACT_WARNING}
            </p>
          )}
          <button
            onClick={post}
            disabled={posting || !url.trim()}
            className="ml-auto flex min-h-[44px] items-center gap-1.5 rounded-full bg-primary px-5 py-2.5 text-sm font-bold text-white disabled:opacity-50"
          >
            {posting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />}
            Post story
          </button>
        </div>
      </div>

      {heldStoryId && (
        <div className="mt-5">
          <p className="mb-2 text-sm font-semibold text-charcoal">
            A story is waiting on consent approval. It is not visible to anyone yet.
          </p>
          <PerformerSection targetType="story" targetId={heldStoryId} />
          {heldMsg && <p className="mt-2 text-sm text-amber-600">{heldMsg}</p>}
          <button
            onClick={publishHeld}
            disabled={publishingHeld}
            className="mt-3 flex min-h-[44px] items-center gap-1.5 rounded-full bg-primary px-5 py-2.5 text-sm font-bold text-white disabled:opacity-50"
            style={{ touchAction: 'manipulation' }}
          >
            {publishingHeld && <Loader2 className="h-4 w-4 animate-spin" />}
            Publish story
          </button>
        </div>
      )}

      <div className="mt-5">
        {loading ? (
          <Loader2 className="h-5 w-5 animate-spin text-neutral-300" />
        ) : stories.length === 0 ? (
          <p className="text-sm text-neutral-400">No active stories. They expire after 24 hours.</p>
        ) : (
          <div className="grid grid-cols-3 gap-2">
            {stories.map((s) => (
              <div key={s.id} className="relative aspect-[3/4] overflow-hidden rounded-xl bg-neutral-100">
                {s.media_type === 'video' ? (
                  <video src={s.media_url} className="h-full w-full object-cover" muted playsInline />
                ) : (
                  <img src={s.media_url} alt="" className="h-full w-full object-cover" />
                )}
                <span className="absolute bottom-1 left-1 flex items-center gap-1 rounded-full bg-black/55 px-2 py-0.5 text-[11px] font-medium text-white">
                  <Eye className="h-2.5 w-2.5" /> {s.views}
                </span>
                {s.is_subscribers_only && (
                  <span className="absolute left-1 top-1 rounded-full bg-gold px-2 py-0.5 text-[11px] font-bold text-charcoal">
                    Fan club
                  </span>
                )}
                <button
                  onClick={() => remove(s.id)}
                  aria-label="Delete story"
                  className="absolute right-1 top-1 flex h-11 w-11 items-center justify-center rounded-full bg-black/55 text-white"
                >
                  <Trash2 className="h-3 w-3" />
                </button>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
