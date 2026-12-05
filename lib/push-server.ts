// Server-only Web Push helpers for Intima.
// VAPID keys come from env: VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY.
// Never import this module from client components.
import webpush from 'web-push'
import { createClient as createServiceClient } from '@supabase/supabase-js'
import { sendWhatsAppText } from './notify/whatsapp'
import { sendEventEmails } from './mail/mailer'

let configured = false

function ensureConfigured(): void {
  if (configured) return
  const pub = process.env.VAPID_PUBLIC_KEY
  const priv = process.env.VAPID_PRIVATE_KEY
  if (!pub || !priv) throw new Error('VAPID keys not set')
  webpush.setVapidDetails('mailto:hello@intima.example', pub, priv)
  configured = true
}

function serviceDb() {
  return createServiceClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!,
    { auth: { persistSession: false } }
  )
}

export interface PushPayload {
  title: string
  body?: string
  url?: string
  tag?: string
}

// Quiet hours (Phase 6): members can silence push between two
// times of day (profiles.push_quiet_*, default off, 22:00 to
// 07:00 when on). The window is read in Africa/Lagos time and
// may wrap past midnight. Only the device push is silenced:
// notifyUsers still writes the in-app notification row, so
// nothing is lost, it just does not buzz. Any read failure
// fails open (the push goes out) rather than eating alerts.
async function usersInQuietHours(
  db: ReturnType<typeof serviceDb>,
  userIds: string[]
): Promise<Set<string>> {
  const quiet = new Set<string>()
  try {
    const { data } = await db
      .from('profiles')
      .select('id, push_quiet_enabled, push_quiet_start, push_quiet_end')
      .in('id', userIds)
      .eq('push_quiet_enabled', true)
    if (!data || data.length === 0) return quiet
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Africa/Lagos',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).formatToParts(new Date())
    const hh = Number(parts.find((p) => p.type === 'hour')?.value ?? '0') % 24
    const mm = Number(parts.find((p) => p.type === 'minute')?.value ?? '0')
    const nowMin = hh * 60 + mm
    const toMin = (t: unknown) => {
      const [h, m] = String(t ?? '').split(':').map(Number)
      return (h || 0) * 60 + (m || 0)
    }
    for (const row of data as Array<{
      id: string
      push_quiet_start: string | null
      push_quiet_end: string | null
    }>) {
      const start = toMin(row.push_quiet_start ?? '22:00')
      const end = toMin(row.push_quiet_end ?? '07:00')
      const inside =
        start <= end ? nowMin >= start && nowMin < end : nowMin >= start || nowMin < end
      if (inside) quiet.add(row.id)
    }
  } catch {
    // Fail open: a broken quiet-hours read must not eat pushes.
  }
  return quiet
}

// Send a push to every subscribed device of the given users.
// Best effort: expired/invalid subscriptions are pruned. Returns send count.
export async function sendPushToUsers(
  userIds: string[],
  payload: PushPayload
): Promise<number> {
  ensureConfigured()
  if (userIds.length === 0) return 0
  const db = serviceDb()
  const quiet = await usersInQuietHours(db, userIds)
  const targets = quiet.size > 0 ? userIds.filter((id) => !quiet.has(id)) : userIds
  if (targets.length === 0) return 0
  const { data: subs } = await db
    .from('push_subscriptions')
    .select('user_id, endpoint, p256dh, auth')
    .in('user_id', targets)
  if (!subs || subs.length === 0) return 0

  const body = JSON.stringify({
    title: payload.title,
    body: payload.body || '',
    url: payload.url || '/',
    tag: payload.tag || 'intima',
  })

  let sent = 0
  await Promise.all(
    subs.map(async (s: { endpoint: string; p256dh: string; auth: string }) => {
      try {
        await webpush.sendNotification(
          { endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } } as never,
          body
        )
        sent++
      } catch (err: unknown) {
        // 404/410 = subscription gone, prune it so we stop trying.
        const status = (err as { statusCode?: number })?.statusCode
        if (status === 404 || status === 410) {
          await db.from('push_subscriptions').delete().eq('endpoint', s.endpoint)
        }
      }
    })
  )
  return sent
}

export interface NotifyOpts {
  userIds: string[]
  type: string
  title: string
  body?: string
  link?: string
}

// Reusable primitive for app events: write notification rows for the
// recipients, then fan out push. Push is best effort and never throws,
// so a notification failure can never break the UX that triggered it.
export async function notifyUsers(opts: NotifyOpts): Promise<void> {
  if (opts.userIds.length === 0) return
  const db = serviceDb()
  try {
    await db.from('notifications').insert(
      opts.userIds.map((user_id) => ({
        user_id,
        type: opts.type,
        title: opts.title,
        body: opts.body ?? null,
        link: opts.link ?? null,
      }))
    )
  } catch {
    // A failed insert must not break the triggering UX either.
    return
  }
  try {
    await sendPushToUsers(opts.userIds, {
      title: opts.title,
      body: opts.body,
      url: opts.link,
      tag: `intima-${opts.type}`,
    })
  } catch {
    // Push is best effort; the in-app notification is the source of truth.
  }
  // Best-effort email pass: only transactional types in the mailer's
  // EMAIL_TYPES allowlist produce mail (money, disputes, account
  // standing), never chat, live, or call chatter. No-ops until
  // BREVO_API_KEY is set, and can never break the flow above.
  try {
    await sendEventEmails({
      userIds: opts.userIds,
      type: opts.type,
      title: opts.title,
      body: opts.body,
      link: opts.link,
    })
  } catch {
    // Email is best effort only.
  }
  // Best-effort WhatsApp pass for recipients who shared a phone
  // number. Dormant until WHATSAPP_TOKEN and WHATSAPP_PHONE_ID are
  // set (sendWhatsAppText returns not_configured and sends nothing),
  // and wrapped so it can never break the notification flow above.
  try {
    const { data: phoneRows } = await db
      .from('profiles')
      .select('id, phone')
      .in('id', opts.userIds)
    const text = opts.body
      ? `${opts.title}\n${opts.body}`
      : opts.title
    const fullText = opts.link ? `${text}\n${opts.link}` : text
    for (const row of phoneRows ?? []) {
      const phone = (row as { phone?: string | null }).phone
      if (phone) {
        await sendWhatsAppText(phone, fullText)
      }
    }
  } catch {
    // WhatsApp is best effort only.
  }
}

