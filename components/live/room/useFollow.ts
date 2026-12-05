'use client'

import { useCallback, useEffect, useState } from 'react'
import { createClient } from '@/lib/supabase/client'

/**
 * Follow state for one host, on broadcast_follows (migration 027):
 * a row { provider_id, follower_id } means the follower follows
 * the host. Reads the current state and the host's follower count
 * on mount, then toggles with an optimistic flip. Shared by the
 * room TopBar (the Follow pill) and the companion sheet.
 */
export function useFollow(hostId: string | null, myId: string | null) {
  const supabase = createClient()
  const [following, setFollowing] = useState(false)
  const [followerCount, setFollowerCount] = useState<number | null>(null)

  useEffect(() => {
    let live = true
    if (!hostId) {
      setFollowing(false)
      setFollowerCount(null)
      return
    }
    ;(async () => {
      const [countRes, mineRes] = await Promise.all([
        supabase
          .from('broadcast_follows')
          .select('*', { count: 'exact', head: true })
          .eq('provider_id', hostId),
        myId && myId !== hostId
          ? supabase
              .from('broadcast_follows')
              .select('provider_id')
              .eq('provider_id', hostId)
              .eq('follower_id', myId)
              .maybeSingle()
          : Promise.resolve({ data: null }),
      ])
      if (!live) return
      setFollowerCount(countRes.count ?? null)
      setFollowing(!!(mineRes as { data: unknown } | null)?.data)
    })()
    return () => {
      live = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hostId, myId])

  const toggleFollow = useCallback(async () => {
    if (!hostId || !myId || myId === hostId) return
    const nowFollowing = !following
    if (following) {
      setFollowing(false)
      setFollowerCount((c) => (c === null ? c : Math.max(0, c - 1)))
      await supabase
        .from('broadcast_follows')
        .delete()
        .eq('provider_id', hostId)
        .eq('follower_id', myId)
    } else {
      setFollowing(true)
      setFollowerCount((c) => (c === null ? c : c + 1))
      await supabase
        .from('broadcast_follows')
        .insert({ provider_id: hostId, follower_id: myId })
    }
    // Ranking signal (Phase 2, item 2.2): the follow state feeds
    // this host's affinity score for this viewer. Best effort:
    // the daily affinity cron recomputes from broadcast_follows
    // either way, so a missed call never sticks.
    void fetch('/api/live/affinity', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        hostId,
        action: nowFollowing ? 'follow' : 'unfollow',
        language: typeof navigator !== 'undefined' ? navigator.language : null,
      }),
    }).catch(() => {})
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hostId, myId, following])

  return { following, followerCount, toggleFollow }
}
