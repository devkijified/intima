/**
 * Shared user-facing sentences for the live experience.
 * One home for the copy so the room, the host studio, and the API
 * routes all say the same thing in the same words. Plain sentences,
 * no jargon, no em dashes.
 */
export const LIVE_COPY = {
  reconnecting: 'Your connection dropped. Reconnecting now.',
  weakConnection: 'Your connection is weak.',
  cannotReconnect: 'We could not reconnect. Tap to try again.',
  tapToHear: 'Tap to hear the live.',
  hostAway: (name: string) => `${name} stepped away. The live is still on.`,
  contactBlocked:
    'Contact details are not allowed in live chat. Keep it here with the Companion.',
  solicitationBlocked:
    'That message could not be sent. Please keep chat respectful and on topic.',
  muted: 'You cannot send messages in this live right now.',
  banned: 'The Companion has restricted access to this live.',
  slowMode: (n: number) =>
    `Slow mode is on. Wait ${n} seconds before sending again.`,
  // The room is past its per-second line cap and this line was
  // sampled out (Phase 2, item 2.7c).
  chatBusy:
    'Chat is moving fast right now. Your message was not sent, try again in a moment.',
  // Host upstream quality dropped and the room lowered the
  // published quality (Phase 2, item 2.4).
  hostWeakQuality: 'Your connection is weak, we lowered quality',
  // Save data (Phase 2, item 2.4): audio only plus the poster,
  // remembered per device.
  saveData: 'Save data',
  saveDataHint:
    'Plays the sound only and shows the poster, so a weak connection or a small data plan still works. Video comes back when you turn this off.',
  saveDataSuggest:
    'Your connection looks weak. Turn on Save data to keep listening with the sound only?',
  saveDataEnable: 'Turn on',
  saveDataDismiss: 'Not now',
  saveDataOnStage: 'Save data is on. You are hearing the sound only.',
  // "Not interested" (Phase 2, item 2.2): the strong negative
  // ranking signal, with its plain confirmation.
  notInterested: 'Not interested',
  notInterestedDone: 'Got it. You will see less from this Companion.',
  // Pinned viewer comment (Phase 2, item 2.3).
  pinThisComment: 'Pin this comment',
  pinnedByLabel: 'Pinned comment',
  pinnedHint:
    'The host or a moderator pinned this comment so everyone in the room can see it.',
  unpin: 'Unpin',
  // Gift sounds (Phase 2, item 2.5): off by default, one toggle
  // in the room settings and the gift panel.
  giftSounds: 'Gift sounds',
  giftSoundsHint:
    'Soft sounds when gifts land on screen. Off by default, and your phone silent switch still wins.',
  // Skin softening slider for the WebGL glow (Phase 2, item 2.6).
  skinSoftening: 'Skin softening',
  skinSofteningHint:
    'Softens the picture a little. It never changes the shape of a face or body.',
  ticketHint:
    'One ticket covers this live only. The price is in coins, taken from your balance, and there is no refund after you enter.',
  privateShowHint:
    'A private show is one to one and billed per minute in coins, with a 3 minute minimum to start. Either of you can end it at any time, and it is never recorded.',
  fanClubHint:
    'Membership is paid monthly in coins from your balance and renews on its own. Cancel anytime and you keep access until the month you paid for ends.',
  notEnoughCoins:
    'You do not have enough coins for this. Add coins to continue.',
  genericFailure: 'Something went wrong on our side. Please try again.',
  safetyHold: 'This live is paused while our team takes a look.',
  safetyHoldStay:
    'You can stay here. If the live resumes, it will continue on this screen.',
  safetyHoldHost: 'Your live is paused while our team takes a look.',
  liveUnavailable: 'Live is not available on your account right now.',
  reportReceived: 'We received your report. Our team will review it.',
  ageRequired: 'Confirm you are 18 or over to watch live.',
  ageUnder18: 'You must be 18 or over to watch live.',
  ageBadDate: 'That date of birth does not look right. Check it and try again.',
  // Club emotes (Phase 3, item 3.3): members at club level 3 and
  // up can send them; everyone else sees them locked.
  emotes: 'Emotes',
  emoteLockedHint:
    'Club emotes are for fan club members at level 3 and up with this Companion. Join the club and earn levels to use them.',
  emoteJoin: 'Join the fan club',
  emoteLockedSend:
    'That emote is for fan club members at level 3 and up with this Companion.',
  // Fan streaks and weekly tasks (Phase 3, item 3.5).
  checkIn: 'Check in',
  checkedIn: 'Checked in today',
  streakDays: (n: number) => (n === 1 ? '1 day streak' : `${n} day streak`),
  streakHint:
    'Check in every day to grow your streak with this club. You get one streak freeze each week, which covers one missed day.',
  freezeUsed: 'Your streak freeze covered a missed day this week.',
  weeklyTasks: 'This week',
  claim: 'Claim',
  claimed: 'Claimed',
  taskDone: 'Done',
  // Limited gift window (Phase 3, item 3.8).
  limitedTag: 'Limited',
  limitedHint:
    'This gift is only in the store for a short time. When its window closes, it leaves the panel until it is scheduled again.',
} as const;
