# Security review: Standards Phase 7

Scope: every API route added or changed by the standards pass
(migrations 112 to 117): earnings, content reports, performers,
the two admin queues, the weekly payouts cron, chat voice
finalize, chat send, posts and post engagement, the vault,
tiers and the subscription routes, clubs settings and emotes,
and the live fan routes. Each route was read in full or in its
security relevant parts and checked for: a session check,
authorization that matches the route's purpose (owner,
participant, Companion role, or admin), server-side input
validation, leak scanning where member text enters, signed URL
TTLs on private media, and no service-role use before the
caller's own checks pass.

## Finding 1 (fixed in this phase): the subscriber list route

`GET /api/subscriptions/subscribers` returned the full
subscriber id list and fan levels for any `provider_id` to any
signed-in member. It never checked that the caller was the
Companion or one of her members. On an adult platform, who
pays for whose fan club is sensitive membership data, and the
route allowed harvesting it Companion by Companion.

Fix, the smallest change that closes it: the route now refuses
with 403 unless the caller is the Companion herself or holds a
currently effective subscription to her (active, in grace, or
cancelled but still inside the paid period). Both real callers
treat the fetch as best effort badges (the live room page and
the thread page check `res.ok` and carry on without badges),
so no surface breaks; a non-member simply gets no badge data.

## Routes checked and found clean

### GET /api/earnings (Phase 5)
Session first; every query, including the CSV statement, is
scoped to the caller's own id. The month parameter is pinned
to a `YYYY-MM` shape before it touches a query, and CSV cells
are quote-escaped. The service client is created after the
session check and only ever reads the caller's rows.

### POST /api/content-reports (Phase 5)
Public by design: it is the takedown path, and the takedown
page must work signed out. Target type and reason are closed
enums; the target id, the free-text details and the contact
email are length capped, and every member-typed field runs
`scanForLeaksV2` before the insert. A signed-in reporter is
recorded from the session, never from the body. Hardened on
2026-12-06 by the owner's decision: anonymous filings are
rate limited per IP (5 per hour, 20 per day, counted in the
rate_limits table, migration 118) and carry a Cloudflare
Turnstile check whenever the Turnstile keys are set; signed
in members skip both because their reports are accountable
through reporter_id. The route stays public by design, since
rights holders are not members.

### /api/performers (Phase 5)
Session on every method. Filing a record first proves the
caller owns the target post, vault item or story
(`ownsTarget`), a member performer is resolved by username, a
non-member performer's name is leak scanned, and both document
paths must sit inside the caller's own folder of the private
performer-docs bucket. The list returns only the caller's own
records, and withdraw deletes only her own pending records.

### /api/admin/content-reports and /api/admin/performers (Phase 5)
Both gate on a local `requireAdmin` (session, then the profile
role must be admin or super_admin) before the service client
is used; the database `is_admin()` helper backs the same rule
in RLS as the second layer. Actions are closed enums, decisions
only move rows out of the open or pending state, and the
reviewer id is stamped from the session. Performer documents
are signed at a 300 second TTL, for admin eyes only.

### POST and GET /api/cron/weekly-payouts (Phase 5)
Bearer auth against `CRON_SECRET` or the platform settings
cron secret (minimum length 16), the same pattern as the
other cron routes. Money moves only through the `spend_coins`
RPC with a per week idempotency ref, frozen members are
skipped, and a Companion with a request already waiting is
skipped.

### POST /api/chat/voice-finalize (Phase 6)
Session first. A fresh upload path must start with the
caller's own user id folder; the retry shape loads the message
and proves the caller is a participant of its thread before
converting anything, and answers 404 either way so ids cannot
be probed. ffmpeg runs through `execFile` with a fixed argument
array (no shell, no user input in arguments), temp files are
removed in a finally block, and failures are logged to
`error_logs` with a plain sentence to the caller. Observation:
the file is downloaded into memory whole; the practical cap is
the chat-media bucket's own upload limit, and ffmpeg output is
capped at 64 MB.

### POST /api/chat/send (Phases 1 and 6)
The strongest route in the set. Session, thread membership,
the thread writable rule (active, legacy grace window, meetup
confirmed or active), meetup bans, the per member rate limit
(8 per 10 seconds per thread), meetup-only refusals (no locked
media, no disappearing or view once messages), then the
contact and solicitation scans before any insert. Media paths
must sit in the sender's own folder. The Phase 6 client_id is
validated as a uuid, dedupe returns the stored row before the
rate limit is charged, the unique index race falls back to the
winner's row, and the waveform array is sanitised hard (at
most 64 whole numbers, 0 to 100). Push copy is fixed text; no
member text rides in a notification.

### /api/posts, /api/posts/[id], /api/posts/[id]/engage (Phase 4)
Create requires a session, the adult gate and the Companion
role, in that order, before the service client reads anything.
Items must be the caller's own approved vault items; captions
and comment bodies are leak scanned; prices and tier bounds
are validated server-side. The feed shapes locked posts with
`url: null` and only a server-made blurred derivative, and
strips all media URLs for anyone who has not passed the adult
gate. Unlock charges through the `unlock_post` RPC on the
caller's own client, so the function sees the real member.
Comment moderation actions check post ownership; a locked post
answers comment counts only, never bodies.

### /api/vault (Phase 4)
Session on every method; create also requires the Companion
role. Storage paths must sit in the caller's own folder,
captions are leak scanned on create and on edit, edits and
deletes are owner-scoped in the query itself, and deleting an
item inside a published pay to view post needs the explicit
confirm flag (409 `needs_confirm` without it).

### /api/tiers and /api/subscriptions (Phases 3 and 4)
Tier management requires the Companion role; tier names, perks
and promo codes are leak scanned server-side; promo codes are
unique on the uppercased code. Subscribing runs the adult gate,
trial rules are enforced server-side (verified members only,
one trial per member per Companion, read from redemption
history), and all money moves through the `spend_coins` and
`credit_coins` RPCs with idempotent refs. Tier changes act
only on the caller's own subscription; upgrades charge the
prorated difference through `spend_coins`, downgrades defer
to renewal. Cancel and auto-renew are scoped to
`subscriber_id = user.id` in the query. The one hole in this
family was the subscribers list route, Finding 1 above.

### /api/clubs/settings and /api/clubs/emotes (Phase 3)
Settings require the Companion role; the club name is length
checked and leak scanned, and the badge colour is a closed
set. Emote upload requires the Companion role, caps the file
at 60 KB, verifies a square 128 by 128 image from its own
bytes with the repo's header parser (the client-supplied type
is not trusted), stores it under the caller's own folder, and
the emote stays unusable until the admin review queue approves
it. The send gate rechecks club level on the server.

### /api/live/fan, checkin and weekly-claim (Phase 3)
Session on every route; every read and write is scoped to
`user_id = user.id` for the named host, check-in refuses the
host herself, and points are awarded by server functions, not
client claims.

## Signed URL TTLs on private media

- Paid post originals (subscribers and pay to view): 60
  seconds, in `lib/content/posts.ts` (`PAID_MEDIA_TTL_SECONDS`).
  Free post originals and locked blur previews: 3600 seconds;
  a locked post never receives an original URL at any TTL.
- Vault detail and story media: 60 seconds
  (`app/api/private-snaps/route.ts`, `app/api/stories/media/route.ts`).
- Performer documents in the admin queue: 300 seconds.
- Replays and highlight playback: 600 seconds, after the
  access check for that replay.
- Admin review queues (posts and snaps): 3600 seconds, behind
  the admin gate, for review work only.
- Chat media (`app/api/chat/media-urls/route.ts`): 600
  seconds, thread participants only. This was the one known
  exception to the 60 second paid rule in Phase 5 (kept at
  3600 seconds because a short TTL broke images mid-scroll in
  long thread views). The owner closed the exception on
  2026-12-06: the TTL is now 600 seconds, and the thread UI
  re-signs instead of ever showing dead media. The resolver in
  `components/chat/MediaImage.tsx` treats a cached URL as
  stale at 8 minutes, media elements re-sign on a load error,
  and the thread page refreshes any media bubble that scrolls
  back into view with a stale URL, so a signed URL never sits
  expired while someone reads the thread.
- Dispute evidence in ConnectionCare and the admin disputes
  route signs at 3600 seconds for the signed-in parties and
  admins respectively; both check the caller before signing.

## Service-role discipline

Every route above follows the same shape: the caller's session
is read with the cookie client first, role, ownership,
membership and validation checks run, and only then does the
service client act, always scoped by ids taken from the
session or proven against it. No route in scope creates the
service client before its session check. Cron routes are the
one exception by design: they hold no session, so the bearer
secret is the check, and it runs before any service use.

## Result

One real hole found and fixed (Finding 1). Two observations
recorded for the parent at the time (the public report
route's missing rate limit, since closed on 2026-12-06 with
the per IP limit and Turnstile check described above, and
voice finalize holding one file in memory, bounded by the
bucket limit). Everything else in scope checked clean against
the six checks.
