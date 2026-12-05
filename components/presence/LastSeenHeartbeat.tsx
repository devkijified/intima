'use client'

import { useEffect } from 'react'
import { createClient } from '@/lib/supabase/client'
import { setOnlineUserIds, clearOnlineUserIds, setShowLastActivePref } from '@/lib/presence/online'

const KEY = 'intima_last_seen_ping'

/**
 * Presence, WhatsApp shape, in one root-mounted component:
 *
 * ONLINE is live: every visitor, signed in or not, joins a
 * Supabase Realtime Presence channel (a websocket) and
 * receives the online set, which feeds useIsOnline for the
 * chat header, the map pins and the recency lines. The
 * channel key is a throwaway per-tab id; identity rides in
 * the tracked payload (user_id), so signing in or out never
 * rebuilds the channel, it just tracks or untracks. Only
 * signed-in users are ever tracked, so the set only ever
 * names signed-in people.
 *
 * LAST SEEN is the stamp: profiles.last_seen_at is written
 * on sign-in, about once a minute while the app is in use,
 * and once more at the moment of leaving (tab hidden or
 * page closing), that last write going through a keepalive
 * fetch so it still lands while the page is going away.
 *
 * Backgrounding the app untracks presence, like WhatsApp:
 * online means in the app, looking at it, now. Every error
 * is swallowed; presence is best effort and must never
 * disturb the page.
 */
export function LastSeenHeartbeat() {
  useEffect(() => {
    const supabase = createClient()
    let stopped = false
    let tracked = false
    let subscribed = false
    let trackedUserId: string | null = null
    let sessionRef: { userId: string; accessToken: string } | null = null

    const channel = supabase.channel('online-presence', {
      config: { presence: { key: `tab-${Math.random().toString(36).slice(2, 10)}` } },
    })
    channel.on('presence', { event: 'sync' }, () => {
      if (stopped) return
      const ids = new Set<string>()
      for (const metas of Object.values(channel.presenceState())) {
        for (const meta of metas as Array<{ user_id?: string }>) {
          if (meta.user_id) ids.add(meta.user_id)
        }
      }
      setOnlineUserIds(ids)
    })
    channel.subscribe((status) => {
      if (status === 'SUBSCRIBED' && !stopped) {
        subscribed = true
        if (trackedUserId && !tracked) {
          trackAs(trackedUserId)
        }
      }
    })

    function trackAs(userId: string) {
      trackedUserId = userId
      // Presence privacy (Phase 6): a member who hides when
      // they were last active is not tracked at all, so nobody
      // sees them online. The id is still remembered, so
      // turning the setting back on resumes tracking at once.
      if (hidePresence) return
      // Tracking before the channel finishes subscribing does
      // not take; the subscribe callback re-tracks from
      // trackedUserId when it lands.
      if (subscribed && !tracked) {
        tracked = true
        void channel.track({ user_id: userId, online_at: new Date().toISOString() })
      }
    }

    function untrack() {
      trackedUserId = null
      if (tracked) {
        tracked = false
        void channel.untrack()
      }
    }

    // Presence privacy state for the signed-in member. While
    // hidePresence is true this tab neither tracks nor stamps.
    // The subscribe callback above re-checks through trackAs,
    // which honours the flag, so a hidden member never appears
    // in the online set even mid sign-in.
    let hidePresence = false
    let prefUserId: string | null = null
    let stampCleared = false

    async function refreshPref(userId: string) {
      try {
        const { data } = await supabase
          .from('profiles')
          .select('show_last_active')
          .eq('id', userId)
          .single()
        if (stopped) return
        const show = (data as { show_last_active?: boolean | null } | null)?.show_last_active ?? true
        prefUserId = userId
        setShowLastActivePref(show)
        if (!show && !hidePresence) {
          hidePresence = true
          untrack()
          // Clear the stamp once, so nobody keeps reading an
          // old "last active" time for a member who just hid.
          if (!stampCleared) {
            stampCleared = true
            try {
              await supabase.from('profiles').update({ last_seen_at: null }).eq('id', userId)
            } catch {
              /* best effort */
            }
          }
        } else if (show && hidePresence) {
          hidePresence = false
          stampCleared = false
          if (trackedUserId) trackAs(trackedUserId)
        } else if (!show) {
          hidePresence = true
        }
      } catch {
        /* presence is best effort */
      }
    }

    async function stamp(uid: string) {
      if (hidePresence) return
      try {
        await supabase
          .from('profiles')
          .update({ last_seen_at: new Date().toISOString() })
          .eq('id', uid)
      } catch {
        /* presence is best effort */
      }
    }

    // The leaving stamp must survive the page going away, so
    // it rides a keepalive fetch straight to PostgREST
    // instead of the supabase client.
    function stampAndGo() {
      if (hidePresence) return
      const s = sessionRef
      if (!s) return
      try {
        void fetch(
          `${process.env.NEXT_PUBLIC_SUPABASE_URL}/rest/v1/profiles?id=eq.${s.userId}`,
          {
            method: 'PATCH',
            keepalive: true,
            headers: {
              apikey: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? '',
              Authorization: `Bearer ${s.accessToken}`,
              'Content-Type': 'application/json',
              Prefer: 'return=minimal',
            },
            body: JSON.stringify({ last_seen_at: new Date().toISOString() }),
          },
        ).catch(() => {})
      } catch {
        /* presence is best effort */
      }
    }

    async function ping(force = false) {
      try {
        const last = Number(localStorage.getItem(KEY) ?? 0)
        if (!force && Date.now() - last < 50_000) return
        const {
          data: { user },
        } = await supabase.auth.getUser()
        if (!user || stopped) return
        localStorage.setItem(KEY, String(Date.now()))
        // The minute cadence doubles as the privacy pref
        // refresh: a toggle in settings takes hold here within
        // a minute even if nothing else pokes the heartbeat.
        await refreshPref(user.id)
        await stamp(user.id)
      } catch {
        /* presence is best effort */
      }
    }

    ping()
    // The root layout mounts once, possibly on the login page
    // while signed out, and never remounts across in-app
    // navigation. Act on the auth event itself, using the
    // session the event carries: calling auth methods from
    // inside this callback can deadlock in supabase-js.
    const { data: authSub } = supabase.auth.onAuthStateChange((event, session) => {
      if (session?.user) {
        sessionRef = { userId: session.user.id, accessToken: session.access_token }
      }
      if ((event === 'SIGNED_IN' || event === 'TOKEN_REFRESHED') && session?.user) {
        if (event === 'SIGNED_IN') {
          try {
            localStorage.setItem(KEY, String(Date.now()))
          } catch {
            /* storage unavailable */
          }
          // Read the privacy pref before stamping or tracking,
          // so a hidden member never flashes online at sign-in.
          void refreshPref(session.user.id).then(() => {
            if (stopped) return
            void stamp(session.user.id)
            trackAs(session.user.id)
          })
          return
        }
        trackAs(session.user.id)
      }
      if (event === 'SIGNED_OUT') {
        sessionRef = null
        untrack()
      }
    })
    // Already signed in at mount (a full page load): the auth
    // event for the restored session may have fired before
    // this listener attached, so track from the session too.
    void supabase.auth.getSession().then(({ data: { session } }) => {
      if (stopped || !session?.user) return
      sessionRef = { userId: session.user.id, accessToken: session.access_token }
      if (prefUserId !== session.user.id) {
        void refreshPref(session.user.id).then(() => {
          if (!stopped && session.user) trackAs(session.user.id)
        })
      } else {
        trackAs(session.user.id)
      }
    })

    const t = setInterval(() => ping(), 60_000)
    const onVis = () => {
      if (document.visibilityState === 'visible') {
        ping()
        if (trackedUserId && !tracked && subscribed) {
          trackAs(trackedUserId)
        }
      } else {
        // Backgrounded: no longer "online", and this moment
        // is exactly their last seen.
        if (tracked) {
          tracked = false
          void channel.untrack()
        }
        stampAndGo()
      }
    }
    const onHide = () => stampAndGo()
    document.addEventListener('visibilitychange', onVis)
    window.addEventListener('pagehide', onHide)
    return () => {
      stopped = true
      authSub?.subscription.unsubscribe()
      clearInterval(t)
      document.removeEventListener('visibilitychange', onVis)
      window.removeEventListener('pagehide', onHide)
      void supabase.removeChannel(channel)
      clearOnlineUserIds()
    }
  }, [])

  return null
}
