'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { showToast } from '@/lib/toast';
import { formatCompactCount } from '@/lib/utils/helpers';
import { CoinPrice } from '@/components/ui/CoinPrice';
import { HelpTip } from '@/components/ui/Tooltip';
import { POST_COPY, BUSINESS_COPY } from '@/lib/content/copy';
import {
  ViewerWatermark,
  useViewerLabel,
  usePageHidden,
  PAID_MEDIA_GUARD_CLASS,
} from '@/components/media/ViewerWatermark';
import { TipSheet } from '@/components/social/TipSheet';
import { ReportSheet } from '@/components/content/ReportSheet';
import { PostComposer } from '@/components/social/PostComposer';
import {
  Clock,
  Flag,
  Gift,
  Heart,
  Loader2,
  Lock,
  MessageCircle,
  Plus,
  Trash2,
} from '@/lib/icons';

/**
 * The posts feed for a Companion profile (Phase 4). Published
 * posts arrive shaped by the server for this viewer: a locked
 * post carries only its blurred preview (a separate image made
 * on the server) and counts, never the original file or comment
 * bodies. The owner also sees her drafts, scheduled and
 * in-review posts, and the composer entry.
 */

export interface FeedMedia {
  id: string;
  mediaType: 'image' | 'video';
  url: string | null;
  blurUrl: string | null;
  locked: boolean;
  durationSeconds: number | null;
}

export interface FeedPost {
  id: string;
  providerId: string;
  caption: string | null;
  access: 'free' | 'subscribers' | 'ppv';
  ppvPriceCoins: number | null;
  tierMin: number;
  status: string;
  reviewStatus?: string;
  rejectReason?: string | null;
  scheduledFor?: string | null;
  publishedAt: string | null;
  createdAt: string;
  locked: boolean;
  media: FeedMedia[];
  likeCount: number;
  likedByMe: boolean;
  commentCount: number;
}

interface FeedComment {
  id: string;
  authorId: string;
  authorName: string;
  body: string;
  status: string;
  createdAt: string;
  mine: boolean;
}

function PostMediaView({ media, paid }: { media: FeedMedia; paid: boolean }) {
  // Paid media protection (Phase 5): a per-viewer watermark over
  // open paid media, no long-press save or drag, and a video
  // pauses blurred when the page hides. Locked media shows only
  // the server-made blur, so it needs none of this.
  const viewerLabel = useViewerLabel();
  const pageHidden = usePageHidden();
  const videoRef = useRef<HTMLVideoElement | null>(null);
  useEffect(() => {
    if (pageHidden) videoRef.current?.pause();
  }, [pageHidden]);

  if (media.locked) {
    if (media.blurUrl) {
      return (
        <div className="relative">
          <img
            src={media.blurUrl}
            alt=""
            className="max-h-[480px] w-full object-cover"
            draggable={false}
          />
          <span className="absolute inset-0 flex items-center justify-center">
            <span className="flex items-center gap-1.5 rounded-full bg-black/55 px-3 py-1.5 text-xs font-semibold text-white">
              <Lock className="h-3.5 w-3.5" /> Locked
            </span>
          </span>
        </div>
      );
    }
    return (
      <div className="flex h-56 items-center justify-center bg-neutral-800">
        <span className="flex items-center gap-1.5 rounded-full bg-black/55 px-3 py-1.5 text-xs font-semibold text-white">
          <Lock className="h-3.5 w-3.5" /> Locked
        </span>
      </div>
    );
  }
  if (!media.url) {
    return <div className="h-56 bg-neutral-100" />;
  }
  if (media.mediaType === 'video') {
    return (
      <div className="relative">
        <video
          ref={videoRef}
          src={media.url}
          className={`max-h-[480px] w-full object-cover ${paid ? PAID_MEDIA_GUARD_CLASS : ''} ${paid && pageHidden ? 'blur-md' : ''}`}
          controls
          playsInline
          preload="metadata"
        />
        {paid && <ViewerWatermark label={viewerLabel} />}
      </div>
    );
  }
  return (
    <div className="relative">
      <img
        src={media.url}
        alt=""
        className={`max-h-[480px] w-full object-cover ${paid ? PAID_MEDIA_GUARD_CLASS : ''} ${paid && pageHidden ? 'blur-md' : ''}`}
        draggable={false}
      />
      {paid && <ViewerWatermark label={viewerLabel} />}
    </div>
  );
}

function CommentBlock({
  post,
  isOwner,
  onCountChange,
}: {
  post: FeedPost;
  isOwner: boolean;
  onCountChange: (count: number) => void;
}) {
  const [open, setOpen] = useState(false);
  const [comments, setComments] = useState<FeedComment[] | null>(null);
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    try {
      const res = await fetch(`/api/posts/${post.id}/engage`);
      if (!res.ok) return;
      const j = await res.json();
      setComments((j.comments ?? []) as FeedComment[]);
      if (typeof j.commentCount === 'number') onCountChange(j.commentCount);
    } catch {
      /* comments are best effort */
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [post.id]);

  useEffect(() => {
    if (open && comments === null) void load();
  }, [open, comments, load]);

  async function act(payload: Record<string, unknown>) {
    const res = await fetch(`/api/posts/${post.id}/engage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const j = await res.json().catch(() => ({}));
    return { res, j };
  }

  async function sendComment() {
    if (busy || !draft.trim()) return;
    setBusy(true);
    setError('');
    try {
      const { res, j } = await act({ action: 'comment', body: draft });
      if (!res.ok) {
        setError(j.error || 'Could not post that comment.');
        return;
      }
      setDraft('');
      setComments((prev) => [...(prev ?? []), j.comment as FeedComment]);
      onCountChange(post.commentCount + 1);
    } catch {
      setError('Could not post that comment.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="inline-flex min-h-[40px] items-center gap-1.5 text-sm font-medium text-neutral-600 active:scale-95"
        aria-expanded={open}
      >
        <MessageCircle className="h-5 w-5" />
        {formatCompactCount(post.commentCount)}
      </button>
      {open && (
        <div className="mt-2 border-t border-neutral-100 pt-3">
          {post.locked && !isOwner ? (
            <p className="text-sm text-neutral-500">{POST_COPY.commentsLockedNote}</p>
          ) : comments === null ? (
            <p className="flex items-center gap-2 text-sm text-neutral-400">
              <Loader2 className="h-4 w-4 animate-spin" /> Loading
            </p>
          ) : (
            <>
              <div className="space-y-3">
                {comments.map((c) => (
                  <div key={c.id} className="text-sm">
                    <p className="font-semibold text-charcoal">
                      {c.authorName}
                      {c.status === 'hidden' && (
                        <span className="ml-2 text-xs font-medium text-neutral-400">
                          {POST_COPY.commentHidden}
                        </span>
                      )}
                    </p>
                    <p className="text-neutral-700">{c.body}</p>
                    <span className="mt-0.5 flex gap-3 text-xs text-neutral-400">
                      <button
                        type="button"
                        className="inline-flex items-center gap-1 py-1"
                        onClick={async () => {
                          await act({ action: 'report_comment', commentId: c.id });
                          showToast(POST_COPY.reportThanks);
                        }}
                      >
                        <Flag className="h-3 w-3" /> {POST_COPY.reportComment}
                      </button>
                      {isOwner && c.status !== 'hidden' && (
                        <button
                          type="button"
                          className="py-1"
                          onClick={async () => {
                            await act({ action: 'hide_comment', commentId: c.id });
                            setComments((prev) =>
                              (prev ?? []).map((x) =>
                                x.id === c.id ? { ...x, status: 'hidden' } : x
                              )
                            );
                          }}
                        >
                          {POST_COPY.hideComment}
                        </button>
                      )}
                      {isOwner && !c.mine && (
                        <button
                          type="button"
                          className="py-1"
                          onClick={async () => {
                            await act({ action: 'block_commenter', commentId: c.id });
                            showToast('That member can no longer comment on your posts.');
                          }}
                        >
                          {POST_COPY.blockCommenter}
                        </button>
                      )}
                    </span>
                  </div>
                ))}
                {comments.length === 0 && (
                  <p className="text-sm text-neutral-400">No comments yet.</p>
                )}
              </div>
              <div className="mt-3 flex items-center gap-2">
                <input
                  className="min-h-[44px] flex-1 rounded-full border border-neutral-200 px-3.5 text-base text-charcoal outline-none focus:border-[#AC244D]"
                  placeholder={POST_COPY.commentPlaceholder}
                  value={draft}
                  maxLength={500}
                  onChange={(e) => setDraft(e.target.value)}
                />
                <button
                  type="button"
                  onClick={sendComment}
                  disabled={busy || !draft.trim()}
                  className="btn-luxe min-h-[44px] px-4 py-2 text-[13px] disabled:opacity-50"
                >
                  {POST_COPY.commentSend}
                </button>
              </div>
              {error && <p className="mt-2 text-sm text-red-600">{error}</p>}
            </>
          )}
        </div>
      )}
    </div>
  );
}

export function PostCard({
  post,
  providerName,
  isOwner,
  onChanged,
}: {
  post: FeedPost;
  providerName: string;
  isOwner: boolean;
  onChanged: () => void;
}) {
  const [liked, setLiked] = useState(post.likedByMe);
  const [likeCount, setLikeCount] = useState(post.likeCount);
  const [commentCount, setCommentCount] = useState(post.commentCount);
  const [unlocking, setUnlocking] = useState(false);
  const [unlockError, setUnlockError] = useState('');
  const [showTip, setShowTip] = useState(false);
  const [showReport, setShowReport] = useState(false);
  const [removing, setRemoving] = useState(false);

  async function toggleLike() {
    const next = !liked;
    setLiked(next);
    setLikeCount((c) => c + (next ? 1 : -1));
    try {
      const res = await fetch(`/api/posts/${post.id}/engage`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: next ? 'like' : 'unlike' }),
      });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) {
        setLiked(!next);
        setLikeCount((c) => c + (next ? -1 : 1));
        return;
      }
      if (typeof j.likeCount === 'number') setLikeCount(j.likeCount);
    } catch {
      setLiked(!next);
      setLikeCount((c) => c + (next ? -1 : 1));
    }
  }

  async function unlock() {
    if (unlocking) return;
    setUnlocking(true);
    setUnlockError('');
    try {
      const res = await fetch(`/api/posts/${post.id}/engage`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'unlock' }),
      });
      const j = await res.json().catch(() => ({}));
      if (res.status === 402) {
        setUnlockError('Not enough coins. Top up your coins and try again.');
        return;
      }
      if (!res.ok) {
        setUnlockError(j.error || 'Could not unlock this post.');
        return;
      }
      onChanged();
    } catch {
      setUnlockError('Could not unlock this post.');
    } finally {
      setUnlocking(false);
    }
  }

  async function remove() {
    if (removing) return;
    setRemoving(true);
    try {
      await fetch(`/api/posts/${post.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'remove' }),
      });
      onChanged();
    } finally {
      setRemoving(false);
    }
  }

  const statusChip =
    post.status === 'pending_review'
      ? POST_COPY.postPendingReview
      : post.status === 'scheduled'
        ? POST_COPY.postScheduledNote(
            post.scheduledFor
              ? new Date(post.scheduledFor).toLocaleString('en-NG', {
                  day: 'numeric',
                  month: 'short',
                  hour: 'numeric',
                  minute: '2-digit',
                  timeZone: 'Africa/Lagos',
                })
              : ''
          )
        : post.status === 'draft' && post.reviewStatus === 'rejected'
          ? `${POST_COPY.postRejected}${post.rejectReason ? ` ${post.rejectReason}` : ''}`
          : null;

  return (
    <article className="card-luxe overflow-hidden">
      {post.media.length > 0 && (
        <div>
          {post.media.map((m) => (
            <PostMediaView key={m.id} media={m} paid={post.access !== 'free'} />
          ))}
        </div>
      )}
      {post.access !== 'free' &&
        !isOwner &&
        post.media.some((m) => !m.locked && m.url) && (
          <p className="px-4 pt-2 text-[11px] text-neutral-400">
            {BUSINESS_COPY.screenshotLine}
          </p>
        )}
      <div className="p-4">
        {isOwner && statusChip && (
          <p className="mb-2 flex items-center gap-1.5 text-xs font-medium text-neutral-500">
            <Clock className="h-3.5 w-3.5" /> {statusChip}
          </p>
        )}
        {post.caption && (
          <p className="whitespace-pre-wrap text-sm text-charcoal">{post.caption}</p>
        )}
        {post.locked && !isOwner && (
          <div className="mt-3 rounded-xl bg-neutral-50 p-3">
            <p className="flex items-center gap-1 text-sm text-neutral-600">
              {post.access === 'ppv'
                ? 'This is a pay to view post.'
                : 'This post is for fan club members.'}
              <HelpTip text={POST_COPY.unlockHint} />
            </p>
            {post.access === 'ppv' && post.ppvPriceCoins ? (
              <button
                type="button"
                onClick={unlock}
                disabled={unlocking}
                className="btn-luxe mt-2 min-h-[44px] px-5 py-2 text-[13px] disabled:opacity-50"
              >
                {unlocking ? 'Unlocking...' : POST_COPY.unlockPost}{' '}
                <CoinPrice coins={post.ppvPriceCoins} twinClassName="ml-1.5 text-white/60" />
              </button>
            ) : (
              <p className="mt-1 text-xs text-neutral-500">
                {POST_COPY.lockedPostNote}
              </p>
            )}
            {unlockError && (
              <p className="mt-2 text-sm text-red-600">
                {unlockError}{' '}
                <Link href="/coins" className="font-semibold text-primary underline">
                  Top up
                </Link>
              </p>
            )}
          </div>
        )}
        <div className="mt-3 flex items-center gap-4">
          <button
            type="button"
            onClick={toggleLike}
            aria-pressed={liked}
            className="inline-flex min-h-[40px] items-center gap-1.5 text-sm font-medium text-neutral-600 active:scale-95"
          >
            <Heart
              className={`h-5 w-5 ${liked ? 'fill-[#AC244D] text-[#AC244D]' : ''}`}
            />
            {formatCompactCount(likeCount)}
          </button>
          <CommentBlock
            post={{ ...post, commentCount }}
            isOwner={isOwner}
            onCountChange={setCommentCount}
          />
          {!isOwner && (
            <button
              type="button"
              onClick={() => setShowTip(true)}
              className="inline-flex min-h-[40px] items-center gap-1.5 text-sm font-medium text-neutral-600 active:scale-95"
            >
              <Gift className="h-5 w-5" />
              {POST_COPY.tip}
            </button>
          )}
          {!isOwner && (
            <button
              type="button"
              onClick={() => setShowReport(true)}
              aria-label={BUSINESS_COPY.reportAction}
              className="ml-auto inline-flex min-h-[40px] items-center gap-1 text-sm text-neutral-400 active:scale-95"
            >
              <Flag className="h-4 w-4" /> {BUSINESS_COPY.reportAction}
            </button>
          )}
          {isOwner && post.status !== 'removed' && (
            <button
              type="button"
              onClick={remove}
              disabled={removing}
              className="ml-auto inline-flex min-h-[40px] items-center gap-1 text-sm text-neutral-400 active:scale-95"
            >
              <Trash2 className="h-4 w-4" /> Remove
            </button>
          )}
        </div>
      </div>
      {showTip && (
        <TipSheet
          to={post.providerId}
          toName={providerName}
          postId={post.id}
          onClose={() => setShowTip(false)}
        />
      )}
      {showReport && (
        <ReportSheet
          targetType="post"
          targetId={post.id}
          onClose={() => setShowReport(false)}
        />
      )}
    </article>
  );
}

export function PostsFeed({
  providerId,
  providerName,
  isOwner,
}: {
  providerId: string;
  providerName: string;
  isOwner: boolean;
}) {
  const [posts, setPosts] = useState<FeedPost[] | null>(null);
  const [composerOpen, setComposerOpen] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await fetch(`/api/posts?provider_id=${encodeURIComponent(providerId)}`);
      if (!res.ok) {
        setPosts([]);
        return;
      }
      const j = await res.json();
      setPosts((j.posts ?? []) as FeedPost[]);
    } catch {
      setPosts([]);
    }
  }, [providerId]);

  useEffect(() => {
    void load();
  }, [load]);

  if (posts === null) return null;
  if (posts.length === 0 && !isOwner) return null;

  return (
    <section className="mb-4">
      <div className="mb-3 flex items-center justify-between">
        <h3 className="flex items-center gap-1 font-display text-base font-semibold text-charcoal">
          {POST_COPY.postsTitle}
          <HelpTip text="Posts are photos and videos a Companion shares with everyone, her fan club, or one member at a time for a price. Every post is reviewed by our team before it goes out." />
        </h3>
        {isOwner && (
          <button
            type="button"
            onClick={() => setComposerOpen(true)}
            className="btn-luxe inline-flex min-h-[40px] items-center gap-1 px-4 py-2 text-[13px]"
          >
            <Plus className="h-4 w-4" /> {POST_COPY.newPost}
          </button>
        )}
      </div>
      {posts.length === 0 ? (
        <p className="py-4 text-center text-sm text-neutral-400">{POST_COPY.postsEmpty}</p>
      ) : (
        <div className="space-y-4">
          {posts.map((p) => (
            <PostCard
              key={p.id}
              post={p}
              providerName={providerName}
              isOwner={isOwner}
              onChanged={load}
            />
          ))}
        </div>
      )}
      {composerOpen && (
        <PostComposer
          onClose={() => setComposerOpen(false)}
          onCreated={() => {
            setComposerOpen(false);
            void load();
          }}
        />
      )}
    </section>
  );
}
