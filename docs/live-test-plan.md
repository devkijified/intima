# Intima LIVE test plan

Run this plan at the end of each phase of the LIVE rebuild, and in full before any live release is called done. Tick each box only when the check has actually been run on a device or against the database, not read in code.

## Test setup

- Devices: iPhone XR on iOS 16 Safari, iPhone 17 Pro Safari, one Android phone on Chrome, one desktop Chrome.
- Accounts: 2 Companion accounts, 4 viewer accounts (one brand new, one ticket buyer, one fan club member, one banned from the host's rooms).
- The script: both Companions go live, the 4 viewers join, hear audio, comment, try a spoofed chat message, send a 30 tap coin combo, complete a goal, buy a ticket, get kicked and banned, run a 3 minute match, take a 10 second network cut, swipe through 6 rooms, end the live, then compare the summary totals against the ledger.

## Phase 0: Repair and secure the foundation

### 0.1 Audio, autoplay and reconnect

- [ ] A viewer on iPhone XR (iOS 16 Safari) hears the host's microphone after one tap on the stage.
- [ ] Sound stays on after swiping to the next room and back.
- [ ] The "Tap to hear" pill shows while audio is blocked, is at least 44px tall, and disappears once sound plays.
- [ ] Airplane mode for 10 seconds: the reconnecting banner appears, the stream resumes by itself, no page reload.
- [ ] After 5 failed reconnect tries, the room shows "We could not reconnect. Tap to try again."
- [ ] The "Companion stepped away" overlay appears only when the host has actually left the room, never on the viewer's own disconnect.

### 0.2 Dead code and naming

- [ ] Searching the repo for `lucide-react` returns nothing.
- [ ] The build passes, including on a case-insensitive filesystem.
- [ ] No live surface shows the letter N standing in for the naira sign.
- [ ] A blocked live chat message ends with "Contact details are not allowed in live chat."

### 0.3 One room page for host and viewers

- [ ] The studio is setup only: on Go Live the host lands in `/live/<id>` and publishes from there.
- [ ] The host sees comments, hearts and gift animations on her own screen while live.
- [ ] Opening the room in a second tab shows "You are already live on another screen" and does not drop the first stream.
- [ ] Host and viewer never share one LiveKit connection; viewer tokens cannot publish media or data.

### 0.4 Server-authoritative data path

- [ ] A hand-crafted publishData call from a viewer's console is rejected and nothing appears in the room.
- [ ] A hand-crafted chat POST carrying a phone number returns the friendly sentence and nothing appears in the room.
- [ ] Chat, gifts, likes, goals and match updates all arrive from the server, with server-resolved names, tiers and fan badges.
- [ ] A late joiner sees the last 30 chat messages.
- [ ] Moderation (mute, delete, kick, ban) takes effect in the room at once.

### 0.5 Webhook, viewer count, ended rooms

- [ ] Viewer counts on live cards match the real people in the room (previews excluded) within 5 seconds.
- [ ] A banned user cannot re-enter the room, even in a new tab.
- [ ] The host End button ends the room for everyone and shows viewers the end screen.
- [ ] Killing the host's browser ends the session within 90 seconds with no viewer doing anything.

### 0.6 Atomic gifts and money safety

- [ ] Replaying the same gift request with the same idempotency key charges once.
- [ ] Killing the network mid-gift never leaves a charge without the matching host credit.
- [ ] `gift_transactions` cannot be read by a stranger who was not part of the gift.
- [ ] Fan points and VIP tier chips appear after gifting.

### 0.7 Leak scan v2 and title scanning

- [ ] The contact check test file passes all of its evasion cases (at least 60: lookalikes, spaced and dotted letters, spelled digits, emoji digits, short links, platform names).
- [ ] A live title, pin, goal line or reward line carrying a phone number or handle cannot be saved.
- [ ] A plain mention of an Intima username inside chat is not flagged.
- [ ] Solicitation text (meetings, rates, locations) is blocked and flagged for review.

### 0.8 Law cleanup on live files

- [ ] No body text under 14px and no meta text under 11px anywhere in the live surfaces.
- [ ] Every coin price shows its exact naira twin through the shared CoinPrice component.
- [ ] Screenshot review of the room and gates at 375x812 and 430x932 shows no sideways scroll rows and no cut-off actions.

## Phase 1: The TikTok shell with the adult theme

### 1.1 LivePager

- [ ] With 3 Companions live, swiping up, up, down lands on rooms 2, 3, 2.
- [ ] A warm neighbouring room shows video in under 1.5 seconds; the page is never blank mid-swipe.
- [ ] Memory stays stable after 20 swipes; at most two LiveKit connections exist at once.
- [ ] Swiping never fires while a sheet is open, and never for the host.
- [ ] A shared link to `/live/<id>` still opens the right room directly.
- [ ] Gated rooms show a locked poster in the pager, never a live peek.

### 1.2 Overlay layout

- [ ] At 375x812 every primary action (gift, like, comment, share, more) is visible on arrival with no horizontal scrolling.
- [ ] The host chip shows avatar, name, the 18+ and LIVE tags, and a Follow button that flips to Following.
- [ ] Tapping the host chip opens the Companion sheet; the top right stack opens the audience sheet.
- [ ] Comments float up, fade after 12 seconds, and show host and moderator badges, VIP tier chips and fan badges.
- [ ] Join chips show for 3 seconds, with the entry effect for Noir and Black Label tiers.
- [ ] With the keyboard open on iOS, the comment input stays visible and does not zoom (16px input text).

### 1.3 Likes polish

- [ ] Double-tap and tap-and-hold spawn hearts at the tap point, capped at 24 on screen.
- [ ] Three phones tapping together show the same like total within 2 seconds.
- [ ] Double-tap never zooms the page on iOS.

### 1.4 Viewer end screen

- [ ] Ending a stream shows the end screen on all viewers within 2 seconds.
- [ ] The screen shows the Companion's name, the duration, Follow, fan club join, the next 3 live rooms, and her next scheduled live with Remind me.
- [ ] Every button on the end screen works.

### 1.5 Host dock and host tools

- [ ] A host runs a 30 minute test live from one screen on iPhone XR without leaving the room page.
- [ ] The screen stays awake for the whole live (wake lock or the silent video fallback).
- [ ] The dock offers Mic, Flip, Soft glow, Guests, Match, Goal, Mods, More, and End behind a confirm sheet.
- [ ] Soft glow is offered only where the device supports it, and no beauty filter is shipped.
- [ ] The low battery warning ("Plug in to keep your live steady") appears under 15 percent and not charging.
- [ ] Chat modes and slow mode sit in one sheet, each with its explainer.

## Phase 2: Money and status mechanics

### 2.1 Combo sending

- [ ] Tapping a 10 coin gift 30 times in 3 seconds charges exactly 300 coins.
- [ ] The burst writes at most 8 gift rows and shows one growing x30 combo to every viewer.
- [ ] FX scale follows the settings thresholds: float under 50 coins, burst 50 to 499, stage 500 to 4,999, takeover 5,000 and up.
- [ ] With a co-host present, the Send to chip offers host and co-host.
- [ ] The panel footer shows the balance with its naira twin, a top-up path that keeps the room open, and the explainer "Gifts are paid in coins. 1 coin = ₦10. Your Companion receives half of every gift."

### 2.2 Live goals

- [ ] Goal progress updates for every viewer within 1 second of each gift.
- [ ] The completion celebration fires exactly once, with the top 3 contributors shown.
- [ ] A reward line carrying contact details or a meeting offer cannot be saved.

### 2.3 Rankings

- [ ] Session, Today and This week ranks agree with the `gift_transactions` sums to the exact coin.
- [ ] Anonymous patrons appear as "A Patron" with a tier chip and no avatar, and still count toward rank.
- [ ] No API or packet ever leaks an anonymous gifter's identity.

### 2.4 VIP tiers, fan team, anonymous patron

- [ ] After gifting past a tier threshold, the tier chip changes on the sender's next message.
- [ ] Tier names read Silk, Velvet, Noir, Obsidian, Black Label everywhere.
- [ ] The Heart Me gift (1 coin) joins the fan team and stamps the daily mission.
- [ ] The Fan Club sheet shows the three daily missions: watch 10 minutes, send one Heart Me, comment once.
- [ ] With the Anonymous patron switch on, the gift shows "A Patron" in the room, the leaders list and the packets, while the Companion still receives it.

### 2.5 Ticketed rooms

- [ ] A viewer with enough coins buys a ticket and enters without a reload.
- [ ] The host credit equals floor(price x (100 - cut) / 100) with the cut read from settings.
- [ ] A second device on the same account follows the one-screen rule.
- [ ] A viewer without enough coins gets the gate with the price, its naira twin, the explainer and a top-up path, and no entry.
- [ ] No connection fee is requested anywhere in live.
- [ ] Fans Lounge entry follows fan club membership, and fans enter free when the host allows it.
- [ ] Premium (Fans Lounge) eligibility rests on digital standing: verified, account age, no strikes, streamed hours.

### 2.6 In-room subscribe prompt

- [ ] The fan club prompt appears once per session, after 90 seconds of watching, and never for a member.
- [ ] Dismissing it persists for the rest of the session.
- [ ] The prompt shows the price in coins with its naira twin, plus the renewal and cancel terms in one line.

## Phase 3: Collaboration and competition

### 3.1 Guests and co-hosts

- [ ] Promoting a viewer to audio guest takes under 2 seconds with no reconnect.
- [ ] Removing a guest stops her audio immediately; a banned user cannot request to join.
- [ ] Video co-hosts are verified Companions only.
- [ ] Layouts hold: 1 host full screen, 2 side by side, 3 or 4 in a grid, audio guests as a wrapping avatar row with speaking rings, never a sideways scroll.
- [ ] The request sheet carries the explainer "The Companion hears you live. Everyone in the room can hear you."
- [ ] Guest limits come from settings (audio guests up to 9, co-hosts up to 3).

### 3.2 Live Match

- [ ] Two test hosts and four viewers complete a 3 minute match end to end.
- [ ] Final scores equal the gift sums to each side exactly; the MVP is the true highest contributor, with her tier chip.
- [ ] Declining sends the inviter the sentence "She is not ready for a match right now." (wording follows the invited Companion).
- [ ] Leaving mid-match forfeits it; the victory lap runs 45 seconds, then the co-host layout resumes.
- [ ] No polling requests for match state appear in the network tab; the match packet drives the bar.
- [ ] Matches run only in Open Live rooms; nobody can be forced into one.

### 3.3 Moderator permissions

- [ ] A moderator without the kick permission sees no kick button, and the API refuses her kick attempt with a plain sentence.
- [ ] Each permission toggle (mute, delete, kick, ban for this live, pin, manage guests) is enforced on its own.
- [ ] Moderators persist per Companion across lives, with their tuned permissions intact.

## Phase 4: Adult premium experiences and trust

### 4.1 Private shows

- [ ] A 5 minute show bills exactly 5 minutes, honouring the 3 minute minimum rule.
- [ ] The Companion's credit equals the sum of the per-minute floor shares; the platform share is recorded per minute.
- [ ] Ending from either side stops billing within 5 seconds.
- [ ] Killing the client's tab ends the show within 40 seconds (the heartbeat rule).
- [ ] The low balance warning appears at 60 seconds of credit left, with a top-up sheet that keeps the show open.
- [ ] A report ends the show at once and flags both accounts for review.
- [ ] The host's public live is untouched by accepting a show, and she can return to it.
- [ ] Admin sees metadata only (who, when, minutes, coins), never media or message content.
- [ ] No title or text anywhere in the flow can carry contact details; private shows are never recorded.

### 4.2 Age assurance and consent

- [ ] A fresh account cannot mint a viewer token until it confirms its date of birth; an under 18 date is refused and stores nothing.
- [ ] The consent sheet appears once per account, for hosts as well as viewers, and never again after "I understand".
- [ ] The consent copy states that public and ticketed lives are recorded for safety and kept for 14 days, and that Fans Lounge lives and private shows are never recorded.
- [ ] Rooms, feed, gates, host setup and end screens all wear the adult premium theme.

### 4.3 Reports, safety hold, admin monitor

- [ ] One under 18 report covers the stream at once; three reports inside 5 minutes also cover it.
- [ ] Held viewers see the cover with no way to chat or gift, the host keeps her controls, and the top bar still lets a viewer leave.
- [ ] The reporter gets "We received your report. Our team will review it."
- [ ] Resuming the hold lifts the cover on already open viewer screens without a reload.
- [ ] A report holds the session's safety recording out of the 14 day sweep until an admin releases the hold.
- [ ] The admin monitor shows viewer counts, open report counts and the hold marker, and refuses non-admins.
- [ ] An admin can watch silently, resume a held live, end a live with full teardown, and ban a Companion from live; the ban also blocks her scheduled go-live.
- [ ] The host's "I need help" entry opens the safety sheet and notifies nobody in the room.

## Phase 5: Retention, replays, Live Center

### 5.1 Scheduled lives and reminders

- [ ] A live scheduled 10 minutes out sends exactly one T-5 reminder to a viewer who tapped Remind me.
- [ ] A second cron run inside the same window sends nothing more; the delivery ledger shows one row per person per kind.
- [ ] Following a Companion, then her instant go-live, notifies the follower exactly once, even when she qualifies through several lists.
- [ ] The profile and the live list show the next live countdown, and Add to calendar downloads a correct .ics file.
- [ ] A scheduled live can be cancelled by its host from the Live Center (two-tap confirm), and a cancelled live sends no reminders and cannot be started.
- [ ] On a phone that cannot receive push, the Add to Home Screen banner appears; where push works, it does not.

### 5.2 Summary and Live Center

- [ ] The end-of-live summary totals equal the earnings ledger to the exact coin: gifts count, gross, platform share and host net.
- [ ] The summary shows duration, peak and unique viewers, likes, new followers, new fan club members, top 5 gifters with anonymous masking, and the best minute.
- [ ] The Live Center lists past lives on the same numbers, her week ranking, scheduled lives, goal presets, guest policy default, moderators, banned list, private show rate card and replay settings.
- [ ] Every money figure carries its naira twin, and the money block explains the share ("Net is what you keep after Intima's share").

### 5.3 Replays and highlights

- [ ] Ending a replay-enabled live produces a playable replay within 5 minutes.
- [ ] A viewer who never bought the ticket cannot fetch a ticketed replay URL.
- [ ] A paid replay charges once, credits the host her floor share, and a repeat buy returns the same purchase.
- [ ] Replay access mirrors the room: host always, free for the age-confirmed, fans for members, coins for holders.
- [ ] A highlight is cut into its own short file; its link can never play the full replay, and a failed cut creates no story.
- [ ] Private shows are never recorded, and no recording of any kind starts while the storage keys are missing; lives run normally regardless.
- [ ] Public and ticketed lives are safety recorded for 14 days; the daily sweep deletes expired recordings, never deletes a file a replay still references, and never touches a held recording.

## Closing checks: money, laws, performance, security

Run all of these before calling any phase, or the rebuild, done. Anything that cannot be verified is listed in the report, never silently skipped.

### Money reconciliation

- [ ] After every run, reconcile `coin_ledger` against gifts, tickets, private show minutes, replay purchases, the platform cut and host credits, to the exact coin.

### Laws audit

- [ ] Grep new copy for em dashes and confirm none.
- [ ] Grep live surfaces for `text-xs`, `text-[9px]` and other sub-floor sizes and confirm none in body or meta text.
- [ ] Grep for `lucide` and confirm no import remains.
- [ ] Grep user-visible strings for the words Model and Provider and confirm none; the wording is Companion.
- [ ] Every price on every surface has its exact naira twin.
- [ ] Every gated or priced screen carries its explainer.

### Performance

- [ ] Stage and overlays animate transform and opacity only.
- [ ] No dropped frames in a 60 second screen recording of a live room on iPhone XR.
- [ ] At most two LiveKit connections per client at any moment.
- [ ] Join to first frame lands under 2.5 seconds on 4G.

### Security

- [ ] Viewers cannot publish data or media, proven from a modified client.
- [ ] `gift_transactions` and `live_chat_log` are not readable by strangers.
- [ ] The webhook rejects a bad signature.
- [ ] The service role key never reaches the client.

## Standards pass additions (Phases 1 to 6)

Added in Standards Phase 7 (2026-12-05). Honesty rule for this
section: a box is ticked only where the check was actually run.
Every check below was proven on production when its phase
shipped (rig at phone size, database reads after), and none of
them were re-run in Phase 7, which was a code and document
audit pass. They are recorded here so the next full plan run
covers them; on that run, tick them again from the run itself.

### Standards Phase 1: Integrity and safety (migration 112)

- [x] A meetup thread edit carrying a phone number is refused with the contact sentence and the stored body is unchanged. (Proven at ship.)
- [x] A solicitation edit is refused with the money sentence and writes exactly one safety incident. (Proven at ship.)
- [x] A direct REST PATCH of a message body with a real member token is refused by the database (403). (Proven at ship.)
- [x] View once and disappearing sends are refused on meetup threads. (Proven at ship.)
- [x] A pay to view unlock race (3 parallel unlocks) charges exactly once and credits the floor share once; a second buyer is charged once. (Proven at ship.)
- [x] A subscribers only story answers 403 signed out and for a non-member, and serves the member a 60 second signed URL. (Proven at ship.)
- [x] Thread history pages at exactly 50 messages, and Load earlier adds exactly 50 more. (Proven at ship.)
- [x] Cron runs record themselves in `cron_runs`. (Proven at ship.)

### Standards Phase 2: Live to TikTok standard (migration 113)

- [x] The webhook owns viewer_count and peak_viewers: a real join moved the count and the peak within the same session, and the 2 minute safety net rewrote a zeroed stale count inside one sweep. (Proven at ship, after the owner's adjustment: no 15 second client polling exists.)
- [x] Two viewers with different seeded affinity get different first rooms, and Not interested removes the host. (Proven at ship.)
- [x] A pinned viewer comment shows above chat for a second viewer and unpins cleanly. (Proven at ship.)
- [x] Save data on shows the poster state; gift sounds play after a real touch tap and stay silent when off. (Proven at ship.)
- [x] A stage gift renders the Lottie layer on the receiver, and the CSS show runs when Lottie assets are blocked. (Proven at ship.)
- [x] The WebGL softening gate passes and the slider appears only where the gate passes. (Proven at ship.)
- [x] Like batching: an accepted batch adds exactly its count and a parallel batch inside 2 seconds throttles. (Proven at ship.)
- [x] A 30 tap gift combo writes exactly 30 gift rows. (Proven at ship.)
- [ ] Load runs at 50, 200 and 500 viewers from `docs/live-load-test.md`. (Not run: no LiveKit credentials held locally. Still open, see the launch checklist.)

### Standards Phase 3: Gifting and fan club (migration 114)

- [x] A fresh member reads club level 1 with 0 points; the daily check-in awards 2 points and starts a streak. (Proven at ship.)
- [x] A club name carrying a phone number is refused with the contact sentence; a clean name is accepted. (Proven at ship.)
- [x] Lagos day boundaries split gifts exactly: a gift at 00:30 Lagos counts today, one at 23:30 Lagos counts the day before. (Proven at ship.)
- [x] Emote gates are exact: a level 1 send is refused, level 3 and moderator sends land, a level 2 member sees the locked chip. (Proven at ship; the canUse fix it caught shipped the same day.)
- [x] A subscription inside its grace window still counts as a member, with the grace flag shown. (Proven at ship.)
- [ ] The renewal walk itself (active to grace, the retries, lapse on day 3) rides the daily subscriptions cron. (Code-proven and observable in cron runs; the timed walk was not run end to end at ship.)

### Standards Phase 4: Paid content core (migration 115)

- [x] Vault register, review, then post create lands the post in pending review; a caption with a phone number is refused. (Proven at ship.)
- [x] A non-subscriber feed shows locked posts with `url: null`, a signed blur URL only, and the original filename nowhere in the payload. (Proven at ship.)
- [x] A 3 way pay to view unlock race produces one unlocked and two already unlocked, exactly one unlock row and one debit. (Proven at ship.)
- [x] Comments land, a phone number comment is refused, a locked post comment is refused; a tip of 25 lands and a tip of 5 is refused under the minimum. (Proven at ship.)
- [x] A tier upgrade charges exactly the prorated difference and credits the Companion her floor share. (Proven at ship.)
- [x] Trials: an unvetted member is refused, a vetted member starts at 0 coins with a 3 day trial, and a second trial with the same Companion is refused from redemption history. (Proven at ship.)
- [x] Two mass sends each record exactly one recipient and one fan thread. (Proven at ship.)
- [x] Scheduled posts: an unapproved post at its time waits in review and notifies the Companion; an approved one publishes on a cron fire. (Proven at ship.)

### Standards Phase 5: Creator business, protection, compliance (migration 116)

- [x] The earnings endpoint returns the balance, the pending versus available split under the 3 day hold, earnings by source, and the monthly statement downloads as CSV. (Proven at ship.)
- [x] The creator referral pays exactly 5 percent of the platform share on a referred Companion's earning, and the earner's own amount is untouched. (Proven at ship.)
- [x] A dispute freeze refuses cash-out (403) and card top-ups (403) while bank transfer top-ups still open. (Proven at ship.)
- [x] A clawback can take a balance negative (after the constraint fix in migration 116 fix) and the next spend is refused. (Proven at ship.)
- [x] An unlocked paid post shows the viewer's own username watermarked across the media, with the screenshots sentence under it. (Proven at ship.)
- [x] The performer gate reads false while a consent record is pending and true the moment it is approved; only then does the flagged post publish. (Proven at ship.)
- [x] The takedown page is public and explains the report path. (Proven at ship.)
- [ ] A real Paystack dispute webhook event end to end. (Not run: the event cannot be produced from the app side. Every mechanism it drives is proven above; the dashboard toggle is on the launch checklist.)

### Standards Phase 6: Chat to WhatsApp standard (migration 117)

- [ ] A voice note recorded as webm is transcoded to AAC m4a by voice-finalize and plays on an iPhone, with server computed waveform peaks stored on the message. (Phase shipped; the transcode proof belongs to the Phase 6 proof run, not to this audit pass.)
- [ ] The chat list loads through the one `thread_list` query, pins at most 3 threads, and mute and archive persist. (Same status as above.)
- [ ] Search finds a message by text across the member's own threads only, and never returns deleted messages or anyone else's threads. (Same status as above.)
- [ ] An offline send shows Not sent with the clock, flushes on reconnect, and lands exactly once even when the same client_id is sent twice. (Same status as above.)
- [ ] Hiding your last active clears it and hides everyone else's from you (the WhatsApp rule). (Same status as above.)
- [ ] Quiet hours silence the device push and keep the in-app notification. (Same status as above: code-proven in the push sender; there is no device in this rig to hear the silence.)

### Standards Phase 7: Final QA (this pass)

- [x] Design audit run and written (`docs/design-audit.md`): tiny text classes 0, lucide imports 0, em dashes 0, HelpTip gaps closed, wording sweep clean, coin prices on CoinPrice or the exact twin helper.
- [x] Security review of every route the standards pass added or changed (`docs/security-review.md`): one real hole found and fixed (the subscriber list route), two observations recorded.
- [x] Launch checklist written with nothing ticked that was not verified (`docs/launch-checklist.md`).
- [ ] Full rerun of this whole plan on the four devices. (Not run in this pass. This is the launch gate run, and it ticks the Standards 1 to 6 boxes above again from its own evidence.)
