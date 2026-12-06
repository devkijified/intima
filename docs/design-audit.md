# Design audit: Standards Phase 7

Run on 2026-12-05 over the `app`, `components` and `lib` trees
with ripgrep. Every count below is the count the search actually
returned, before and after the fixes in this phase. The type
floors are the standing ones: body copy never under 14px, meta
never under 11px.

## (a) Tiny text classes: text-[8px], text-[9px], text-[10px]

Before: 11 hits. After: 0.

All eleven were meta labels (status pills, a watermark tag, a
reaction count, admin panel labels), so each was raised to the
11px meta floor, `text-[11px]`, with no other change:

- `app/comics/page.tsx` (2: a featured status pill, a series status pill)
- `app/comics/series/[id]/page.tsx` (1: status pill)
- `app/companion/[slug]/page.tsx` (1: media count badge on a photo)
- `app/globals.css` (1: a shared pill class)
- `components/media/PhotoWatermark.tsx` (1: the watermark tag itself)
- `components/map/DiscoverySheet.tsx` (1: availability pill)
- `components/map/ProviderSheet.tsx` (1: media count badge)
- `app/(dashboard)/messages/[id]/page.tsx` (1: reaction count)
- `app/(admin)/admin/comics/page.tsx` (2: panel label, status pill)

## (b) lucide-react imports

0 before, 0 after. Clean. Every icon in the app goes through
the IconSax wrapper in `lib/icons.tsx`, and `lucide-react` is
not in `package.json`.

## (c) Em dashes in user-facing copy

0 before, 0 after, across every `.ts`, `.tsx` and `.css` file
in `app`, `components` and `lib`. Clean. Copy files
(`lib/content/copy.ts`, `lib/live/copy.ts`,
`lib/meetups/copy.ts`) are included in that zero.

## (d) Coin prices through the one CoinPrice component

The one component is `components/ui/CoinPrice.tsx`
(`components/live/CoinPrice.tsx` only re-exports it). It renders
the exact coin amount with its exact naira twin (1 coin = 10
naira, never compact). 25 files already render prices through
it, including the gift panel, ticket gate, private show sheet,
fan club surfaces, post composer and feed, tip sheet, tier
manager, subscribe card and earnings insights.

Hand-formatted prices found and converted to CoinPrice in this
phase:

- `components/verification/VettingFlow.tsx`: the pay with coins
  button built its label as a string with the twin typed by
  hand. It now renders CoinPrice inside the button.
- `components/live/GiftPanel.tsx`: the combo total line
  formatted coins and the twin by hand. Now CoinPrice.
- `components/social/SubscribeCard.tsx`: the renewal line and
  the join line used the `coinsWithNgn` string helper, and the
  bundle option total did too. All three now render CoinPrice.
- `components/referrals/ReferralCard.tsx`: the reward amounts
  (the per friend reward line and the reward paid line). Now
  CoinPrice.
- `components/social/MassMessageSender.tsx`: the earned amount
  in the send report. Now CoinPrice.
- `components/profile/BoostPanel.tsx`: the boost cost in the
  explainer line and on the button. Now CoinPrice.
- `app/(dashboard)/perks/page.tsx` and
  `app/(dashboard)/perks/[id]/page.tsx`: contest prize amounts.
  Now CoinPrice.
- `app/(dashboard)/coins/page.tsx`: the referral earnings
  amount. Now CoinPrice. (The wallet balance hero keeps its own
  twin line, which is the standing exempt surface, and it does
  show the twin.)
- `app/(dashboard)/earnings/page.tsx`: the lifetime earned
  amount. Now CoinPrice. (The cash-out history rows print the
  stored `amount_ngn` from the request itself, the actual
  payout amount, not a computed twin; left as is on purpose.)
- `app/(dashboard)/private-show/[id]/page.tsx`: the running
  "coins so far" total and the balance pill showed coins with
  no twin. Both now render CoinPrice.
- `app/(dashboard)/messages/[id]/page.tsx`: the pay to view
  unlock price line in the composer. Now CoinPrice.
- `components/live/GiftFx.tsx`: the gift burst, stage and
  takeover overlays printed the gift cost with the string
  helper. Now CoinPrice.

Still hand-formatted, with the reason recorded:

- Plain text strings cannot hold a component: toast messages,
  push and notification bodies, server notes and HelpTip text
  props. Those use the shared `coinsWithNgn` helper, which
  produces the same "X coins (₦Y)" wording with the exact
  twin. Examples: `lib/content/copy.ts` notification copy, the
  tip note in `app/api/tips/route.ts`, renewal bodies in
  `app/api/cron/subscriptions/route.ts`, the ticket and replay
  shortfall sentences ("You need X more for this ticket"),
  the private show rate range hint in
  `components/live/PrivateShowRateCard.tsx` (now also on
  `coinsWithNgn`, so the range carries both twins), and the
  gift line the live room builds as a chat body string in
  `app/(dashboard)/live/[id]/page.tsx` (also moved to
  `coinsWithNgn` in this phase).
- Coin package tiles (TicketGate, GiftPanel, the private show
  top-up sheet): a package shows its coin count and its own
  naira price from `COIN_PACKAGES`. Coin packages are the
  standing exempt surface; the naira shown is the package
  price, not a computed twin.
- `app/(dashboard)/analytics/page.tsx`: the two chart
  comparison labels ("X coins" for the current and previous
  period) carried no twin when this audit was written. CLOSED
  on 2026-12-06 by the owner's ruling that the law is every
  coin figure, no exceptions: both labels now render through
  `coinsWithNgn`, so each period shows its coins with the
  exact naira twin, and the separate "About" naira line under
  the card went away because the twin now sits on the figure
  itself. No known coin figure without a twin remains.
- `components/connections/RequestConnectionModal.tsx`: the
  "coins left" line on the legacy connection fee surface. The
  connection side is frozen by the meetups laws and the fee
  itself renders with its twin on the same screen; left
  untouched rather than churn a frozen surface.
- `app/(admin)/admin/perks/page.tsx`: the admin contest list
  prints prize amounts with the string helper. Staff surface;
  the twin is present and exact.

## (e) HelpTip coverage on priced, gated and stateful surfaces

Surfaces checked and already carrying a HelpTip: coins page
and the dedicated account card, earnings page and cash-out,
Verification (VettingFlow), gift panel, gift menu editor,
private show rate card, post composer, posts feed, vault
manager, private snaps, tier manager, subscribe card, tip
sheet, fan club sheet, club emotes manager, mass message
sender, performer section, meetup cards and safety card,
trusted contacts, boost panel, referral card, story manager
and viewer, profile and setup pages, tickets page, the map
filter and Companion sheets, and the admin settings, services
and comics pages.

Gaps found and fixed in this phase: three live room surfaces
carried inline explainer sentences but no HelpTip. Each now
has one, with the copy in `lib/live/copy.ts`:

- `components/live/room/TicketGate.tsx`: `ticketHint` (one
  ticket, this live only, no refund after entry).
- `components/live/room/PrivateShowSheet.tsx`: `privateShowHint`
  (per minute billing, 3 minute minimum, either side can end
  it, never recorded).
- `components/live/room/FanClubPrompt.tsx`: `fanClubHint`
  (monthly renewal from the balance, cancel anytime, access
  runs to the end of the paid month).

No other priced, gated or stateful surface checked was missing
an explainer.

## (f) Wording sweep: Model, Provider, client, escort

Zero user-facing uses of "Model", "Provider" or "escort" were
found (the word Provider survives only in code identifiers,
component names and one payment provider comment in
`lib/payments/provider.ts`, which is about Paystack and
Flutterwave policy, not about people). "client" was the real
find: a set of user-facing strings still called members
clients. All fixed in this phase:

- `lib/moderation/contactCheck.ts`: the shared leak warning
  read "Contact details are not allowed in public posts.
  Clients reach you through Intima after paying the connection
  fee." It now reads "Contact details are not allowed in
  public posts. Members reach you through Intima, so there is
  no need to share them." The connection fee wording is gone
  with the retired fee model.
- `app/(dashboard)/profile/page.tsx` (3) and
  `app/(dashboard)/setup/page.tsx` (1): "Clients reach you
  through Intima." now "Members reach you through Intima."
- `lib/board/board.ts`, `app/api/connections/route.ts`,
  `app/api/connections/apply-fee/route.ts`,
  `lib/payments/settleConnection.ts`: the notification body
  "A client just connected with you." now "A member just
  connected with you."
- `app/api/board/requests/[id]/counter/route.ts`: the
  notification title "The client countered your offer" now
  "A member countered your offer".
- `app/companion/[slug]/page.tsx` and
  `components/map/ProviderSheet.tsx`: the review author label
  "Verified client" now "Verified member".
- `app/companion/[slug]/page.tsx`: the toggle label "ID
  verified clients only" now "ID verified members only".
- `components/profile/TravelRequirementsPanel.tsx` and
  `app/(dashboard)/setup/page.tsx`: "Verified clients only"
  now "Verified members only", and "Any client in Nigeria can
  book you." now "Any member in Nigeria can book you."
- `app/(dashboard)/dashboard/page.tsx`: "Verified client
  feedback" now "Verified member feedback".
- `components/connections/ConnectionCare.tsx`: the dispute
  HelpTip said "refunded to the client"; now "refunded to the
  member".
- `lib/connections/eligibility.ts`: the label "ID verified
  client" now "ID verified member".
- `components/referrals/ReferralCard.tsx`: "as a client" now
  "as a member" (and "if you are a companion" now capitalises
  Companion).
- `components/profile/BoostPanel.tsx`: the HelpTip said "so
  more clients see you first"; now "so more members see you
  first".

What remains after the sweep: the role value `client` in code
and the database (allowed, it is an identifier), code comments
that use the word client in the software sense, and the
`createClient` family of function names. No user-facing string
in the app calls a member a client, a model, a provider or an
escort.

## Result

All six checks pass after this phase's fixes:
`npx tsc --noEmit` exits 0, tiny text classes are 0, lucide
imports are 0, em dashes are 0, the HelpTip gaps are closed,
the wording sweep is clean, and every coin price a member sees
renders through CoinPrice or, where the surface is plain text,
through the shared exact twin helper, with the bounded
exceptions named above.

## Follow-up, 2026-12-06

Two leftovers on the analytics page were closed the day after
this audit: the gift earnings comparison labels gained their
naira twins (see the analytics bullet above), and two strings
the sweep had missed, "Saved by clients" and "clients have
you saved in total", now read "Saved by members" and "members
have you saved in total".
