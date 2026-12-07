# Launch checklist

The gate list for calling Intima launched. An item is ticked
only with evidence; everything else stays open with the reason
written beside it. Written 2026-12-05 at the end of Standards
Phase 7.

One note so nobody re-adds it: the LiveKit webhook is
registered in the LiveKit Cloud project and proven live
(viewer counts moved on a real join on 2026-12-05). It is not
a checklist item.

## Live capacity

- [ ] LiveKit plan limits read off the project settings and
  written into `docs/live-load-test.md`. Open: no plan limit
  is recorded anywhere yet, and the load runs at 50, 200 and
  500 viewers in that doc have not been run (no LiveKit
  credentials are held locally).
- [ ] `live_participant_limit` set to the plan's real value.
  Open: migration 113 seeded 1000 as a placeholder, still
  unverified against the plan. The admin live monitor warns at
  80 percent of this number, so a wrong seed means a wrong
  warning.

## Email

- [ ] Brevo authorized IP restriction turned off for the app
  API key (Brevo, Settings, Security, Authorized IPs). Open:
  this is the owner's click. Until it happens, every app email
  fails: Brevo answered 401 three times on 2026-12-05 and sent
  a verify-a-new-IP alert. Verification mail, live reminders
  and safety alerts are all affected; in-app notifications and
  push work.

## Cron health

- [ ] Every cron job green on recent runs. Diagnosed on
  2026-12-06. Before: affinity 0 ok of 16 runs, comics-poll
  0 of 18, disputes 0 of 19, reconcile 0 of 19,
  subscriptions 0 of 19, poll-transfers 2 of 20, while
  live-reminders, meetup-watch and posts were always green.
  The GitHub Actions jobs themselves were never failing:
  their scheduled runs succeeded throughout (sweeps run 49
  on 2026-12-05, runs 50, 51 and 52 hand-triggered on
  2026-12-06, poll-comics 46, poll-transfers 187, all
  green). Every red row came from one unidentified caller
  that swept all six routes between 17:14 and 21:53 UTC on
  2026-12-05 and has not called since; its calls never
  reached Vercel's request logs, so its error text cannot
  be recovered and its identity is recorded as unknown, not
  guessed. After: the latest recorded run of every job is
  ok (2026-12-06, 05:40 WAT), the subscriptions machinery
  was proven with fixtures (one renewal charged and
  settled, one failed charge entered grace and recovered
  on the next sweep after a top-up, one trial reminder
  sent and stamped, all ledger rows and notifications
  read back), reconcile's three mismatches were fixture
  accounts whose baselines were re-based to their verified
  balances, and a failure alert now fires after 2
  consecutive failures of any job (admin notification plus
  an error log row; email stays blocked by the Brevo item
  below). One pattern did repeat on 2026-12-06: the six
  routes were swept together at 04:41, 04:44 and 04:49 UTC,
  each burst inside two minutes of a deployment going live,
  and every call in a burst failed inside its work. The
  same shape matches the 2026-12-05 window, which was a
  heavy shipping day, and no burst arrived during the quiet
  hours overnight. The caller is still unidentified (the
  calls never reach Vercel's request logs), so this is
  recorded as a pattern to watch, not a proven cause.
  Still open before this box can be ticked: one
  full 24 hours with every job green, including a daily
  sweeps run on schedule rather than by hand. Check of
  2026-12-07 09:05 WAT: zero failed runs in the last 24
  hours across every job, verified by database read. But
  the scheduled half is still pending: the 03:15 UTC
  sweeps run for 7 December had not fired by 08:08 UTC,
  and the GitHub runs page shows no run dated 7 December.
  GitHub delays the scheduled run by about 8.5 hours (the
  last two scheduled runs both started around 11:45 UTC),
  so re-check after 12:00 UTC. And per the owner's order
  of 7 December, this box also stays unticked until the
  burst caller is identified, whatever the cron record
  says.

## Payments

- [ ] The dispute events turned on for the Paystack webhook in
  the Paystack dashboard. Open: the app side is built and
  proven (freeze, clawback and the spend block were exercised
  live in Standards Phase 5), but the dashboard toggle is the
  owner's step, and a real dispute event cannot be produced
  from the app side to prove the last hop.
- [ ] Paystack business description updated for the meetups
  launch (see the meetups gate below). Open.

## Identity verification (Prembly)

- [ ] Prembly signup finished and live keys in hand. Open:
  the signup is parked at its final password step by the
  owner's word (leave for the end). The account profile is
  complete; no keys exist yet.
- [ ] `PREMBLY_API_KEY`, `PREMBLY_APP_ID` and
  `IDENTITY_HASH_SECRET` set in the production environment.
  Open: they land with the keys above. Rotating
  `IDENTITY_HASH_SECRET` later breaks hash continuity, so it
  is set once, before the first real verification.
- [ ] The sandbox acceptance list run end to end: a passing
  lookup plus selfie match sets vetted status for about 12
  months; a second request is free; the card rail charges
  5,000 naira; the webhook delivered twice settles once; name
  and date of birth mismatches are refused; a selfie mismatch
  is refused; an ID with no official photo is refused; the
  same ID on a second account is refused; a banned ID gets
  only the neutral sentence; a lookup stuck 7 days refunds in
  full on the original rail; a completed check refuses a
  refund; the database holds only the result, type, last 4
  digits and the hash. Open: all of it waits on the keys. The
  fail-closed behaviour with no keys is already proven on
  production (Standards Phase 1 of the meetups build).

## Legal

- [ ] Legal review of the record keeping terms (safety
  recordings kept 14 days, verification records) and of the
  paid content and tips terms. Open: the drafts do not exist
  yet. There is no `docs/legal/` directory in the repo; the
  meetups legal drafts (meetup terms and meetup privacy) were
  scoped in that build's Phase 6 and never started. Drafts get
  written there, reviewed, and stay unpublished until the
  owner says publish. Nothing legal ships on an agent's word.

## Moderation staffing

- [ ] A named person (or rota) works the post review queue.
  Open: posts, vault items and stories publish only after
  human approval, and the flagged performer consent records
  gate publishing too; an unstaffed queue is a launch blocker,
  not a delay.
- [ ] A named person (or rota) works the club emote queue.
  Open: emotes stay unusable until approved.
- [ ] A named person works the content reports queue
  (`/admin/content-reports`) and the performer queue
  (`/admin/performers`). Open, same reason.

## Meetups launch gate

`meetups_launched` stays false until every item here is done.
The flag being false is the current, correct state, verified
in settings through the meetups build.

- [ ] Meetup Terms and Privacy published (after the legal
  review above). Open.
- [ ] 3 or more real venues per launch city in `safe_venues`.
  Open: the table was seeded with 0 venues on purpose; nobody
  seeds venues by guesswork.
- [ ] A named on-call person for meetup safety incidents, with
  the admin safety queue watched. Open.
- [ ] Paystack business description updated to match the
  launched business. Open (also listed under Payments).

## Owner decisions still open

- [ ] Chat media signed URL TTL: paid post media signs at 60
  seconds, chat media still signs at 3600 seconds because a
  short TTL breaks images mid-scroll in long thread views
  (flagged in Standards Phase 5, recorded again in
  `docs/security-review.md`). Owner's call: keep the exception
  or accept the scroll break.
- [ ] HLS video delivery: not integrated. The Phase 5 cost
  note stands: the code change is small (a Mux asset id on
  upload, one webhook, signed playback URLs, an HLS player in
  the three video surfaces), but it needs a provider account
  and per-minute pricing, which is a provider decision.

## What is already done, with evidence

- Standards Phases 1 to 6 shipped to main and proven on
  production at phone size, fixtures removed after each phase
  and verified by database read (reports in chat, 2026-12-05;
  proof screenshots under `docs/proofs/`).
- The design audit and security review for this gate are
  written: `docs/design-audit.md` and
  `docs/security-review.md`. One real security hole (the
  subscriber list route) was found and fixed in Phase 7.
- Money rules verified to the coin in every phase's proofs:
  balances restored exactly after each phase, cuts read from
  settings, the floor split rule everywhere.
