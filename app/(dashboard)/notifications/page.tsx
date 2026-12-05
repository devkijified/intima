'use client'

import { PullToRefresh } from '@/components/shared/PullToRefresh'
import { IntimaLoader } from '@/components/shared/IntimaLoader'
import { useEffect, useState } from 'react'
import Link from 'next/link'
import { createClient } from '@/lib/supabase/client'
import { pushState, subscribePush, unsubscribePush, PushState, iosNeedsInstall } from '@/lib/push-client'
import { CHAT_COPY } from '@/lib/content/copy'
import { setShowLastActivePref } from '@/lib/presence/online'
import { Bell, Radio, Calendar, Star, MessageCircle, Info, CheckCheck, Smartphone, Phone } from '@/lib/icons'
import { PageHeader } from '@/app/(dashboard)/_components/PageHeader'
import { EmptyState } from '@/app/(dashboard)/_components/EmptyState'

interface Notif {
  id: string
  type: string
  title: string
  body: string | null
  link: string | null
  read: boolean
  created_at: string
}

const ICONS: Record<string, any> = {
  live_started: Radio,
  live_reminder: Bell,
  booking_request: Calendar,
  booking_accepted: Calendar,
  new_connection: Calendar,
  booking_message: MessageCircle,
  incoming_call: Phone,
  new_review: Star,
  system: Info,
}

function timeAgo(iso: string) {
  const s = Math.floor((Date.now() - new Date(iso).getTime()) / 1000)
  if (s < 60) return 'now'
  if (s < 3600) return Math.floor(s / 60) + 'm'
  if (s < 86400) return Math.floor(s / 3600) + 'h'
  return Math.floor(s / 86400) + 'd'
}

export default function NotificationsPage() {
  const [notifs, setNotifs] = useState<Notif[]>([])
  const [loading, setLoading] = useState(true)
  const [push, setPush] = useState<PushState>('available')
  const [pushBusy, setPushBusy] = useState(false)
  const [pushMsg, setPushMsg] = useState<string | null>(null)
  const [iosInstallNeeded, setIosInstallNeeded] = useState(false)
  // Hide previews (profiles.hide_previews, migration 112): on,
  // a message push carries only fixed words, not even the
  // sender's name. Default on.
  const [hidePreviews, setHidePreviews] = useState(true)
  const [hideBusy, setHideBusy] = useState(false)
  // Quiet hours (Phase 6, profiles.push_quiet_*): push stays
  // silent between the two times (Lagos time). Default off.
  const [quietEnabled, setQuietEnabled] = useState(false)
  const [quietStart, setQuietStart] = useState('22:00')
  const [quietEnd, setQuietEnd] = useState('07:00')
  const [quietBusy, setQuietBusy] = useState(false)
  // Presence privacy (Phase 6, profiles.show_last_active):
  // the WhatsApp rule. Hide yours and you stop seeing
  // everyone else's too. Default on.
  const [showLastActive, setShowLastActive] = useState(true)
  const [lastActiveBusy, setLastActiveBusy] = useState(false)
  const supabase = createClient()

  async function load() {
    const { data: { user } } = await supabase.auth.getUser()
    if (!user) { window.location.href = '/login'; return }
    const { data } = await supabase.from('notifications')
      .select('*').eq('user_id', user.id).order('created_at', { ascending: false }).limit(50)
    setNotifs((data ?? []) as Notif[])
    const { data: prof } = await supabase
      .from('profiles')
      .select('hide_previews, show_last_active, push_quiet_enabled, push_quiet_start, push_quiet_end')
      .eq('id', user.id)
      .maybeSingle()
    if (prof) {
      const p = prof as {
        hide_previews: boolean
        show_last_active?: boolean | null
        push_quiet_enabled?: boolean | null
        push_quiet_start?: string | null
        push_quiet_end?: string | null
      }
      setHidePreviews(p.hide_previews)
      const show = p.show_last_active ?? true
      setShowLastActive(show)
      setShowLastActivePref(show)
      setQuietEnabled(!!p.push_quiet_enabled)
      setQuietStart((p.push_quiet_start ?? '22:00').slice(0, 5))
      setQuietEnd((p.push_quiet_end ?? '07:00').slice(0, 5))
    }
    setLoading(false)
  }

  useEffect(() => {
    load()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [supabase])

  const markAllRead = async () => {
    const { data: { user } } = await supabase.auth.getUser()
    if (!user) return
    await supabase.from('notifications').update({ read: true }).eq('user_id', user.id).eq('read', false)
    setNotifs((ns) => ns.map((n) => ({ ...n, read: true })))
  }

  useEffect(() => {
    pushState().then(setPush).catch(() => {})
    setIosInstallNeeded(iosNeedsInstall())
  }, [])

  async function togglePush() {
    setPushBusy(true)
    setPushMsg(null)
    if (push === 'subscribed') {
      await unsubscribePush()
      setPush(await pushState())
      setPushMsg('Push turned off on this device.')
    } else {
      const res = await subscribePush()
      setPush(await pushState())
      if (res.ok) {
        setPushMsg('Push is on. Alerts will pop up here even with the app closed.')
      } else if (res.reason === 'no-key') {
        setPushMsg("Push notifications are not available right now.")
      } else if (res.reason === 'denied') {
        setPushMsg('Notifications are blocked. Allow them in your browser settings, then try again.')
      } else if (res.reason === 'unsupported') {
        setPushMsg('This browser does not support push notifications.')
      } else {
        setPushMsg('Could not turn on push. Check your connection and try again.')
      }
    }
    setPushBusy(false)
  }

  async function sendTestPush() {
    setPushBusy(true)
    setPushMsg(null)
    try {
      const res = await fetch('/api/push/test', { method: 'POST' })
      const data = await res.json().catch(() => ({}))
      if (data?.ok && data?.sent > 0) {
        setPushMsg('Test sent. It should pop up on this device now.')
      } else if (data?.pushSkipped) {
        setPushMsg("Push notifications are not available right now.")
      } else if (data?.sent === 0) {
        setPushMsg('This device is not subscribed. Turn push on first.')
      } else {
        setPushMsg(data?.error || 'Test failed. Try again.')
      }
    } catch {
      setPushMsg('Test failed. Check your connection and try again.')
    }
    setPushBusy(false)
  }

  async function toggleHidePreviews() {
    setHideBusy(true)
    const next = !hidePreviews
    const { data: { user } } = await supabase.auth.getUser()
    if (user) {
      const { error } = await supabase
        .from('profiles')
        .update({ hide_previews: next })
        .eq('id', user.id)
      if (!error) setHidePreviews(next)
    }
    setHideBusy(false)
  }

  async function saveQuiet(patch: { enabled?: boolean; start?: string; end?: string }) {
    setQuietBusy(true)
    const { data: { user } } = await supabase.auth.getUser()
    if (user) {
      const { error } = await supabase
        .from('profiles')
        .update({
          ...(patch.enabled !== undefined ? { push_quiet_enabled: patch.enabled } : {}),
          ...(patch.start !== undefined ? { push_quiet_start: patch.start } : {}),
          ...(patch.end !== undefined ? { push_quiet_end: patch.end } : {}),
        })
        .eq('id', user.id)
      if (!error) {
        if (patch.enabled !== undefined) setQuietEnabled(patch.enabled)
        if (patch.start !== undefined) setQuietStart(patch.start)
        if (patch.end !== undefined) setQuietEnd(patch.end)
      }
    }
    setQuietBusy(false)
  }

  async function toggleLastActive() {
    setLastActiveBusy(true)
    const next = !showLastActive
    const { data: { user } } = await supabase.auth.getUser()
    if (user) {
      const { error } = await supabase
        .from('profiles')
        .update({ show_last_active: next })
        .eq('id', user.id)
      if (!error) {
        setShowLastActive(next)
        // The presence store flips at once: headers stop
        // showing other people's state the moment yours hides,
        // and the heartbeat stops tracking within the minute.
        setShowLastActivePref(next)
      }
    }
    setLastActiveBusy(false)
  }

  const openNotif = async (n: Notif) => {
    if (!n.read) {
      await supabase.from('notifications').update({ read: true }).eq('id', n.id)
      setNotifs((ns) => ns.map((x) => (x.id === n.id ? { ...x, read: true } : x)))
    }
  }

  if (loading) {
    return (
      <div data-page-loader className="flex min-h-[40vh] items-center justify-center">
        <IntimaLoader size="lg" />
      </div>
    )
  }

  return (
    <PullToRefresh onRefresh={load} className="mx-auto max-w-2xl animate-rise-in">
      <PageHeader
        title="Notifications"
        action={
          notifs.some((n) => !n.read) ? (
            <button onClick={markAllRead} className="flex min-h-[44px] items-center gap-1.5 rounded-full px-2 text-xs font-semibold text-primary transition-colors hover:bg-primary-muted">
              <CheckCheck aria-hidden className="h-4 w-4" /> Mark all read
            </button>
          ) : undefined
        }
      />

      {/* iPhone push banner (Phase 6): on iOS, a web app can
          only receive push when it sits on the Home Screen.
          Members in a plain Safari tab get the steps here, in
          the place they came to turn alerts on. */}
      {iosInstallNeeded && (
        <div className="card-luxe mt-6 border border-gold/40 bg-gold/10 p-5 sm:p-6">
          <p className="text-sm font-semibold text-charcoal">{CHAT_COPY.iosPushBannerTitle}</p>
          <p className="mt-1 text-sm leading-relaxed text-neutral-600">{CHAT_COPY.iosPushBannerBody}</p>
        </div>
      )}

      <div className="card-luxe mt-6 p-5 sm:p-6">
        <div className="flex items-center gap-3">
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-primary-muted text-primary">
            <Smartphone className="h-5 w-5" />
          </span>
          <div className="min-w-0 flex-1">
            <p className="text-sm font-semibold text-charcoal">Push notifications</p>
            <p className="mt-0.5 text-sm text-neutral-500">
              {iosInstallNeeded ? 'iPhone only supports push for web apps added to the Home Screen. Add Intima to your Home Screen, then turn push on here.'
                : push === 'unsupported' ? 'Not supported in this browser.'
                : push === 'denied' ? 'Blocked. Allow notifications in your browser settings to turn on.'
                : push === 'subscribed' ? 'On. Alerts will pop up here even with the app closed.'
                : 'Off. Turn on to get alerts on this device.'}
            </p>
          </div>
          {!iosInstallNeeded && push !== 'unsupported' && push !== 'denied' && (
            <button
              onClick={togglePush}
              disabled={pushBusy}
              className={'shrink-0 rounded-full px-4 py-2 min-h-[44px] text-xs font-semibold transition-all disabled:opacity-50 ' +
                (push === 'subscribed' ? 'border border-neutral-300 text-charcoal hover:bg-neutral-50 active:scale-[0.98]' : 'btn-luxe')}
            >
              {push === 'subscribed' ? 'Turn off' : 'Turn on'}
            </button>
          )}
        </div>
        {push === 'subscribed' && (
          <button onClick={sendTestPush} disabled={pushBusy} className="mt-3 inline-flex min-h-[44px] items-center text-xs font-semibold text-primary hover:underline disabled:opacity-50">
            Send me a test notification
          </button>
        )}
        {pushMsg && <p className="mt-2 text-xs text-neutral-500">{pushMsg}</p>}
        <div className="mt-4 flex items-center gap-3 border-t border-black/[0.05] pt-4">
          <div className="min-w-0 flex-1">
            <p className="text-sm font-semibold text-charcoal">Hide previews</p>
            <p className="mt-0.5 text-sm text-neutral-500">
              {hidePreviews
                ? 'On. A message alert says only "New message", with no name and no words from the chat.'
                : 'Off. A message alert can show who sent it, never what they wrote.'}
            </p>
          </div>
          <button
            onClick={toggleHidePreviews}
            disabled={hideBusy}
            className={'shrink-0 rounded-full px-4 py-2 min-h-[44px] text-xs font-semibold transition-all disabled:opacity-50 ' +
              (hidePreviews ? 'border border-neutral-300 text-charcoal hover:bg-neutral-50 active:scale-[0.98]' : 'btn-luxe')}
          >
            {hidePreviews ? 'Turn off' : 'Turn on'}
          </button>
        </div>
        <div className="mt-4 border-t border-black/[0.05] pt-4">
          <div className="flex items-center gap-3">
            <div className="min-w-0 flex-1">
              <p className="text-sm font-semibold text-charcoal">{CHAT_COPY.quietHoursTitle}</p>
              <p className="mt-0.5 text-sm text-neutral-500">
                {quietEnabled ? CHAT_COPY.quietHoursOn : CHAT_COPY.quietHoursOff}
              </p>
            </div>
            <button
              onClick={() => void saveQuiet({ enabled: !quietEnabled })}
              disabled={quietBusy}
              className={'shrink-0 rounded-full px-4 py-2 min-h-[44px] text-xs font-semibold transition-all disabled:opacity-50 ' +
                (quietEnabled ? 'border border-neutral-300 text-charcoal hover:bg-neutral-50 active:scale-[0.98]' : 'btn-luxe')}
            >
              {quietEnabled ? 'Turn off' : 'Turn on'}
            </button>
          </div>
          {quietEnabled && (
            <div className="mt-3 flex items-end gap-4">
              <label className="flex flex-col gap-1">
                <span className="text-sm font-medium text-neutral-500">{CHAT_COPY.quietFrom}</span>
                <input
                  type="time"
                  value={quietStart}
                  disabled={quietBusy}
                  onChange={(e) => setQuietStart(e.target.value)}
                  onBlur={() => {
                    if (quietStart) void saveQuiet({ start: quietStart })
                  }}
                  className="rounded-xl bg-cream px-3 py-2.5 text-base text-charcoal outline-none focus:ring-2 focus:ring-gold/60"
                />
              </label>
              <label className="flex flex-col gap-1">
                <span className="text-sm font-medium text-neutral-500">{CHAT_COPY.quietUntil}</span>
                <input
                  type="time"
                  value={quietEnd}
                  disabled={quietBusy}
                  onChange={(e) => setQuietEnd(e.target.value)}
                  onBlur={() => {
                    if (quietEnd) void saveQuiet({ end: quietEnd })
                  }}
                  className="rounded-xl bg-cream px-3 py-2.5 text-base text-charcoal outline-none focus:ring-2 focus:ring-gold/60"
                />
              </label>
            </div>
          )}
        </div>
        <div className="mt-4 flex items-center gap-3 border-t border-black/[0.05] pt-4">
          <div className="min-w-0 flex-1">
            <p className="text-sm font-semibold text-charcoal">{CHAT_COPY.lastActiveTitle}</p>
            <p className="mt-0.5 text-sm text-neutral-500">
              {showLastActive ? CHAT_COPY.lastActiveOn : CHAT_COPY.lastActiveOff}
            </p>
          </div>
          <button
            onClick={toggleLastActive}
            disabled={lastActiveBusy}
            className={'shrink-0 rounded-full px-4 py-2 min-h-[44px] text-xs font-semibold transition-all disabled:opacity-50 ' +
              (showLastActive ? 'border border-neutral-300 text-charcoal hover:bg-neutral-50 active:scale-[0.98]' : 'btn-luxe')}
          >
            {showLastActive ? 'Turn off' : 'Turn on'}
          </button>
        </div>
      </div>

      {notifs.length === 0 ? (
        <div className="mt-6">
          <EmptyState
            icon={Bell}
            title="No notifications yet"
            guidance="Live streams, bookings, and reviews will show up here."
          />
        </div>
      ) : (
        <div className="mt-4 space-y-2.5">
          {notifs.map((n) => {
            const Icon = ICONS[n.type] ?? Info
            const inner = (
              <div onClick={() => openNotif(n)}
                className={'flex items-start gap-3 rounded-3xl p-4 ring-1 transition-all duration-200 hover:shadow-lift ' + (!n.read ? 'bg-primary/[0.04] ring-primary/25 shadow-soft' : 'bg-white ring-black/[0.045] shadow-soft')}>
                <span className={'flex h-10 w-10 shrink-0 items-center justify-center rounded-full ' + (!n.read ? 'bg-primary-muted text-primary' : 'bg-neutral-100 text-neutral-500')}>
                  <Icon className="h-5 w-5" />
                </span>
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-semibold text-charcoal">{n.title}</p>
                  {n.body && <p className="mt-0.5 text-sm text-neutral-500">{n.body}</p>}
                  <p className="mt-1 text-xs text-neutral-400">{timeAgo(n.created_at)} ago</p>
                </div>
                {!n.read && <span className="mt-1 h-2 w-2 shrink-0 rounded-full bg-primary" />}
              </div>
            )
            return n.link ? <Link key={n.id} href={n.link}>{inner}</Link> : <div key={n.id}>{inner}</div>
          })}
        </div>
      )}
    </PullToRefresh>
  )
}
