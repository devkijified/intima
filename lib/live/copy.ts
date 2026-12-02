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
} as const;
