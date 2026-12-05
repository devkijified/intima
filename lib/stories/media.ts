/**
 * Client helpers for story media in the private story-media
 * bucket (migration 112). A story's media_url is either an
 * outside URL (the old paste-a-URL flow, still how public
 * stories mostly arrive) or a storage path inside the bucket.
 * Paths are never rendered directly: the server route checks
 * the story's audience and mints a short-lived signed URL.
 */

export function isStoryMediaPath(mediaUrl: string | null | undefined): boolean {
  return !!mediaUrl && !mediaUrl.startsWith('http://') && !mediaUrl.startsWith('https://');
}

/** Resolve one story's media to a renderable URL, or null. */
export async function resolveStoryMediaUrl(storyId: string): Promise<string | null> {
  try {
    const res = await fetch(`/api/stories/media?storyId=${encodeURIComponent(storyId)}`, {
      credentials: 'include',
    });
    if (!res.ok) return null;
    const j = (await res.json()) as { url?: string };
    return j.url ?? null;
  } catch {
    return null;
  }
}

/**
 * Resolve a list of stories in place: path media is swapped for
 * its signed URL, and a story the server refuses (locked for
 * this viewer, expired, missing) drops out of the list.
 */
export async function resolveStoryList<T extends { id: string; media_url: string }>(
  stories: T[],
): Promise<T[]> {
  const out: T[] = [];
  await Promise.all(
    stories.map(async (s) => {
      if (!isStoryMediaPath(s.media_url)) {
        out.push(s);
        return;
      }
      const url = await resolveStoryMediaUrl(s.id);
      if (url) out.push({ ...s, media_url: url });
    }),
  );
  // Promise.all resolves out of order; restore list order.
  const order = new Map(stories.map((s, i) => [s.id, i]));
  return out.sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0));
}
