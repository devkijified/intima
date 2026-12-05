import type { SupabaseClient } from '@supabase/supabase-js';

/**
 * Paid posts: shared server helpers (Phase 4).
 *
 * Access rule, resolved here once for every surface:
 *  - the owner always opens her own post;
 *  - a free post opens for any signed-in member (the routes still
 *    stand requireAdult in front of the media itself);
 *  - a subscribers post opens for an effective subscriber whose
 *    tier rank is at least the post's tier_min (a subscription
 *    with no tier row is the original fan club, rank 1);
 *  - a pay to view post opens only for the owner and members with
 *    a row in post_unlocks.
 *
 * A viewer who cannot open a post receives only the blurred
 * derivative for its media (made on the server at post creation,
 * see lib/content/blur.ts), never the original path or a signed
 * URL for it, and only the counts for likes and comments.
 */

type ServiceClient = SupabaseClient;

export const POST_MEDIA_TTL_SECONDS = 3600;

/** Paid post media signs for one minute only (Standards Phase 5):
 * a fresh URL is minted on every feed load and every open, so a
 * copied link dies almost at once. Free posts keep the long TTL. */
export const PAID_MEDIA_TTL_SECONDS = 60;

export interface PostRow {
  id: string;
  provider_id: string;
  caption: string | null;
  access: 'free' | 'subscribers' | 'ppv';
  ppv_price_coins: number | null;
  tier_min: number;
  status: string;
  review_status: string;
  reject_reason: string | null;
  scheduled_for: string | null;
  published_at: string | null;
  created_at: string;
}

export interface PostMediaRow {
  id: string;
  post_id: string;
  vault_item_id: string | null;
  storage_path: string;
  bucket: string;
  media_type: 'image' | 'video';
  blur_path: string | null;
  position: number;
  duration_seconds: number | null;
}

export interface ShapedMedia {
  id: string;
  mediaType: 'image' | 'video';
  url: string | null;
  blurUrl: string | null;
  locked: boolean;
  durationSeconds: number | null;
}

export interface ShapedPost {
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
  media: ShapedMedia[];
  likeCount: number;
  likedByMe: boolean;
  commentCount: number;
}

interface SubLite {
  status: string;
  current_period_end: string;
  tier_id: string | null;
}

function subIsEffective(row: SubLite, nowMs: number): boolean {
  if (row.status === 'active' || row.status === 'grace') return true;
  if (row.status === 'cancelled') {
    return new Date(row.current_period_end).getTime() > nowMs;
  }
  return false;
}

/**
 * The viewer's tier rank with this Companion: 0 when she has no
 * effective subscription, otherwise the rank of her subscription
 * tier (1 for a legacy row with no tier, the original fan club).
 */
export async function getViewerTierRank(
  svc: ServiceClient,
  userId: string,
  providerId: string
): Promise<number> {
  const { data: subs } = await svc
    .from('subscriptions')
    .select('status, current_period_end, tier_id')
    .eq('subscriber_id', userId)
    .eq('provider_id', providerId)
    .order('created_at', { ascending: false })
    .limit(10);
  const nowMs = Date.now();
  const effective = ((subs ?? []) as SubLite[]).filter((s) =>
    subIsEffective(s, nowMs)
  );
  if (effective.length === 0) return 0;
  const tierIds = effective
    .map((s) => s.tier_id)
    .filter((t): t is string => !!t);
  if (tierIds.length === 0) return 1;
  const { data: tiers } = await svc
    .from('sub_tiers')
    .select('id, rank')
    .in('id', tierIds);
  let rank = 1;
  for (const t of (tiers ?? []) as { id: string; rank: number }[]) {
    if (t.rank > rank) rank = t.rank;
  }
  return rank;
}

export async function canOpenPost(
  svc: ServiceClient,
  post: PostRow,
  viewerId: string | null,
  tierRank?: number
): Promise<boolean> {
  if (!viewerId) return false;
  if (post.provider_id === viewerId) return true;
  if (post.access === 'free') return true;
  if (post.access === 'subscribers') {
    const rank = tierRank ?? (await getViewerTierRank(svc, viewerId, post.provider_id));
    return rank >= post.tier_min;
  }
  // ppv
  const { data } = await svc
    .from('post_unlocks')
    .select('post_id')
    .eq('post_id', post.id)
    .eq('user_id', viewerId)
    .maybeSingle();
  return !!data;
}

/** Shape a page of posts for one viewer, signing media in bulk. */
export async function shapePosts(
  svc: ServiceClient,
  posts: PostRow[],
  viewerId: string | null
): Promise<ShapedPost[]> {
  if (posts.length === 0) return [];
  const postIds = posts.map((p) => p.id);

  const { data: mediaData } = await svc
    .from('post_media')
    .select('id, post_id, vault_item_id, storage_path, bucket, media_type, blur_path, position, duration_seconds')
    .in('post_id', postIds)
    .order('position', { ascending: true });
  const media = (mediaData ?? []) as PostMediaRow[];
  const mediaByPost = new Map<string, PostMediaRow[]>();
  for (const m of media) {
    const list = mediaByPost.get(m.post_id) ?? [];
    list.push(m);
    mediaByPost.set(m.post_id, list);
  }

  // Tier ranks per provider, resolved once per provider.
  const rankByProvider = new Map<string, number>();
  if (viewerId) {
    const providers = Array.from(new Set(posts.map((p) => p.provider_id)));
    for (const providerId of providers) {
      rankByProvider.set(
        providerId,
        await getViewerTierRank(svc, viewerId, providerId)
      );
    }
  }

  // Unlocks for this viewer across the page.
  const unlocked = new Set<string>();
  if (viewerId) {
    const { data: unlockData } = await svc
      .from('post_unlocks')
      .select('post_id')
      .eq('user_id', viewerId)
      .in('post_id', postIds);
    for (const u of (unlockData ?? []) as { post_id: string }[]) {
      unlocked.add(u.post_id);
    }
  }

  // Like and comment counts, plus the viewer's own likes.
  const likeCounts = new Map<string, number>();
  const commentCounts = new Map<string, number>();
  const myLikes = new Set<string>();
  const [{ data: likeData }, { data: commentData }] = await Promise.all([
    svc.from('post_likes').select('post_id, user_id').in('post_id', postIds),
    svc
      .from('post_comments')
      .select('post_id')
      .in('post_id', postIds)
      .eq('status', 'visible'),
  ]);
  for (const l of (likeData ?? []) as { post_id: string; user_id: string }[]) {
    likeCounts.set(l.post_id, (likeCounts.get(l.post_id) ?? 0) + 1);
    if (viewerId && l.user_id === viewerId) myLikes.add(l.post_id);
  }
  for (const c of (commentData ?? []) as { post_id: string }[]) {
    commentCounts.set(c.post_id, (commentCounts.get(c.post_id) ?? 0) + 1);
  }

  // Decide openness per post before signing anything.
  const openByPost = new Map<string, boolean>();
  for (const p of posts) {
    let open = false;
    if (viewerId) {
      if (p.provider_id === viewerId) open = true;
      else if (p.access === 'free') open = true;
      else if (p.access === 'subscribers') {
        open = (rankByProvider.get(p.provider_id) ?? 0) >= p.tier_min;
      } else open = unlocked.has(p.id);
    }
    openByPost.set(p.id, open);
  }

  // Sign originals for open posts and blurs for locked ones,
  // grouped by bucket and TTL so each group signs in one call.
  // Paid originals (subscribers and PPV posts) sign at the short
  // paid TTL; free originals and locked blurs keep the long one.
  const accessByPost = new Map(posts.map((p) => [p.id, p.access]));
  const signJobs = new Map<string, { bucket: string; ttl: number; paths: Set<string> }>();
  const addJob = (bucket: string, p: string, ttl: number) => {
    const key = `${bucket}|${ttl}`;
    const job = signJobs.get(key) ?? { bucket, ttl, paths: new Set<string>() };
    job.paths.add(p);
    signJobs.set(key, job);
  };
  for (const m of media) {
    if (openByPost.get(m.post_id)) {
      const ttl =
        accessByPost.get(m.post_id) === 'free'
          ? POST_MEDIA_TTL_SECONDS
          : PAID_MEDIA_TTL_SECONDS;
      addJob(m.bucket, m.storage_path, ttl);
    } else if (m.blur_path) {
      addJob(m.bucket, m.blur_path, POST_MEDIA_TTL_SECONDS);
    }
  }
  const urlByPath = new Map<string, string>();
  for (const job of Array.from(signJobs.values())) {
    const { data: signed } = await svc.storage
      .from(job.bucket)
      .createSignedUrls(Array.from(job.paths), job.ttl);
    for (const s of signed ?? []) {
      if (s.path && s.signedUrl && !s.error) urlByPath.set(s.path, s.signedUrl);
    }
  }

  return posts.map((p) => {
    const open = openByPost.get(p.id) ?? false;
    const isOwner = !!viewerId && viewerId === p.provider_id;
    return {
      id: p.id,
      providerId: p.provider_id,
      caption: p.caption,
      access: p.access,
      ppvPriceCoins: p.ppv_price_coins,
      tierMin: p.tier_min,
      status: p.status,
      ...(isOwner
        ? {
            reviewStatus: p.review_status,
            rejectReason: p.reject_reason,
            scheduledFor: p.scheduled_for,
          }
        : {}),
      publishedAt: p.published_at,
      createdAt: p.created_at,
      locked: !open,
      media: (mediaByPost.get(p.id) ?? []).map((m) => ({
        id: m.id,
        mediaType: m.media_type,
        url: open ? urlByPath.get(m.storage_path) ?? null : null,
        blurUrl: !open && m.blur_path ? urlByPath.get(m.blur_path) ?? null : null,
        locked: !open,
        durationSeconds: m.duration_seconds,
      })),
      likeCount: likeCounts.get(p.id) ?? 0,
      likedByMe: myLikes.has(p.id),
      commentCount: commentCounts.get(p.id) ?? 0,
    };
  });
}
