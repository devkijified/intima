/**
 * The meetup copy kit. Every user-facing sentence in the
 * meetup flow comes from here, so the wording stays identical
 * on the profile card, the request sheet, the hub, the plan
 * screen, the chat and the routes.
 *
 * The refusal discipline is the product: every refusal that
 * involves the other person returns the one neutral sentence
 * (notAvailable), so nobody can probe whether a person has
 * meetups on, blocked them, is paused, or set a condition the
 * requester does not meet.
 */

export const MEETUP_COPY = {
  // Settings card
  settingsTitle: 'Meetups',
  switchLabel: 'Open to meetup requests',
  settingsExplainer:
    'Off by default. Only verified people can ask, you can say no without giving a reason, and saying no never changes who sees you.',
  whoLabel: 'Who can ask me',
  whoVetted: 'Any verified member',
  whoHistory: 'Verified members with a completed meetup',
  minAccountDaysLabel: 'Minimum account age (days)',
  minCompletedLabel: 'Minimum completed meetups',
  maxPendingLabel: 'Most requests waiting at once',
  pauseLabel: 'Pause requests',
  pause7: 'Pause for 7 days',
  pause30: 'Pause for 30 days',
  pauseClear: 'End pause',
  pausedUntil: 'Requests are paused until {date}.',
  notLaunchedNote:
    'Meetups are not launched yet. You can set this up now; requests open when meetups launch.',
  turnOnNeedsVerified:
    'Get verified first. Meetups are only between verified members.',
  saved: 'Your meetup settings are saved.',
  saveFailed: 'Your settings did not save. Please try again.',

  // Request sheet
  requestButton: 'Request a meetup',
  notLaunched: 'Meetups are opening soon.',
  getVerifiedToRequest: 'Get verified to request a meetup',
  sheetTitle: 'Meet at a public place',
  ruleLine:
    'Intima does not charge for meetings or take part in them. Meet in public, tell someone you trust, and never send money.',
  freeLine: 'Sending a request is free. There is no fee for a meetup, ever.',
  venueLabel: 'Pick a public place',
  noVenues: 'No venues in this city yet.',
  dayLabel: 'Pick a day',
  timeLabel: 'Pick a start time',
  durationLabel: 'How long',
  introLabel: 'Say hello (optional)',
  introPlaceholder: 'Say hello (optional)',
  sendRequest: 'Send request',
  sent: 'Request sent. If they say yes, you will see the plan here.',

  // Refusals and request states. notAvailable is the single
  // neutral sentence for every recipient-side refusal.
  notAvailable: 'This person is not available for meetup requests right now.',
  notVerified: 'You need to be verified before you can send a meetup request.',
  rateLimited: "You have reached today's request limit. Try again tomorrow.",
  coolingDown: 'Please wait before sending another request.',
  alreadyPending: 'You already have a request waiting with this person.',
  badPlan:
    'That plan does not fit the meetup window. Pick a public venue, a start between 9 in the morning and early evening, and 60, 120 or 180 minutes.',
  expired: 'This request has expired.',
  failed: 'Something went wrong on our side. Please try again.',

  // Hub
  hubTitle: 'Meetups',
  requestsTitle: 'Meetup requests',
  incomingTitle: 'Waiting for your answer',
  outgoingTitle: 'Requests you sent',
  upcomingTitle: 'Upcoming',
  pastTitle: 'Past',
  noIncoming: 'No requests are waiting for you.',
  noOutgoing: 'You have no requests waiting.',
  noUpcoming: 'No meetups are planned yet.',
  noPast: 'No past meetups yet.',
  pending: 'Waiting for an answer',
  noResponse: 'No response.',
  confirmed: 'Confirmed',
  accept: 'Accept',
  decline: 'Not now',
  declineExplainer:
    'Saying no is private and never affects your profile or who sees you.',
  block: 'Block',
  blockedNote: 'You blocked this person. They are not told.',
  report: 'Report',
  reportReceived: 'We received your report. Our team will review it.',
  viewPlan: 'See the plan',
  openChat: 'Open chat',

  // Plan screen
  planTitle: 'Your meetup plan',
  changeAction: 'Suggest a different time or place',
  changeProposed: 'A change was suggested. It takes both of you to agree.',
  changeAccept: 'Agree to the change',
  changeDecline: 'Keep the original plan',
  changeSent: 'Your suggestion was sent. The plan changes only if they agree.',
  changeUsedAll: 'This plan has used all its changes.',
  cancelAction: 'Cancel meetup',
  cancelTitle: 'Cancel this meetup?',
  cancelFree: 'Cancelling is free. There are no penalties.',
  cancelledNote: 'This meetup was cancelled.',
  cancelReasons: {
    plans_changed: 'My plans changed',
    not_comfortable: 'I am not comfortable',
    unavailable: 'I am unavailable',
    other: 'Other',
  } as Record<string, string>,
  addToCalendar: 'Add to calendar',

  // Chat
  maskedChat: 'Masked chat',
  maskedChatExplainer:
    'Phone numbers and handles are blocked here on purpose. Everything stays inside Intima until you meet.',
  blockedContact: 'Contact details are not allowed here. Keep chatting inside Intima.',
  blockedMoney:
    'That message could not be sent. Intima does not allow payment arrangements for meetings.',
  lockedNotAllowed:
    'Locked media is not part of a meetup chat. Keep everything plain and inside Intima.',
  chatClosed: 'This chat is closed.',
  tooFast: 'You are sending messages too quickly. Wait a few seconds.',
  messageTooLong: 'That message is too long.',

  // Calls
  callNeedsPlan:
    'Calls open once a meetup between you is confirmed. Send a request first.',

  // Safety: trusted contacts
  contactsTitle: 'Trusted contacts',
  contactsExplainer:
    'We only send them your plan summary when you share it or when you need help.',
  contactsAbout:
    'Name up to 3 people you trust. They get an email link and tap to confirm once. After that, you can send them a meetup plan, and we alert them if you do not confirm you are safe. They never see your messages, and they never see the other person\u2019s contact details, only the plan basics you choose to share.',
  contactNameLabel: 'Their name',
  contactEmailLabel: 'Their email',
  contactPhoneLabel: 'Their WhatsApp number',
  contactChannelEmail: 'Email',
  contactChannelWhatsapp: 'WhatsApp',
  contactAdd: 'Add contact',
  contactLimit: 'You can add up to 3 trusted contacts.',
  contactInvalidEmail: 'That email address does not look right. Check it and try again.',
  contactInvalidPhone: 'That phone number does not look right. Check it and try again.',
  contactNameNeeded: 'Give your contact a name first.',
  contactAdded: 'We sent them a link to confirm.',
  contactResent: 'We sent the link again.',
  contactRemoved: 'Contact removed.',
  contactWaiting: 'Waiting for them to confirm',
  contactConfirmed: 'Confirmed',
  contactDeclined: 'Declined',
  contactResend: 'Send the link again',
  contactRemove: 'Remove',
  noContacts: 'You have not added a trusted contact yet.',
  confirmIntro: '{name} added you as someone to check on. Tap to accept or decline.',
  confirmAccept: 'Accept',
  confirmDecline: 'Decline',
  confirmDoneTitle: 'You are a trusted contact',
  confirmDoneBody:
    'Thank you. {name} can now share meetup plans with you, and we will email you if they do not confirm they are safe after a meetup.',
  confirmDeclinedTitle: 'You declined',
  confirmDeclinedBody: 'You will not receive plans or alerts from {name}.',
  confirmInvalid: 'This link is not valid anymore. Ask them to send a new one.',

  // Safety: sharing a plan
  shareAction: 'Share this plan',
  shareExplainer:
    'Your contact sees the place, the date and time, and your first name. Nothing else.',
  shareSent: 'Your plan was sent to {name}.',
  shareNoContacts:
    'Add a trusted contact and wait for them to confirm before you can share a plan.',
  shareWhatsappUnavailable:
    'WhatsApp is not set up yet. Pick a contact with an email address.',
  safePageTitle: 'A meetup plan shared with you',
  safeSharedBy: '{name} shared this plan with you.',
  safeExpired: 'This plan has expired.',
  safeInvalid: 'This link is not valid anymore.',

  // Safety: check-in, safe, extend
  safetyTitle: 'Staying safe',
  safetyExplainer:
    'Check in when you arrive and tell us you are safe when it ends. If we do not hear from you, we alert your confirmed trusted contacts and our team.',
  arrivedAction: 'I have arrived',
  arrivedState: 'Arrived',
  notArrivedState: 'Not arrived yet',
  safeAction: 'I am safe',
  safeState: 'Safe',
  notSafeState: 'Not confirmed safe yet',
  extendAction: 'Give me more time',
  checkinTooEarly: 'It is too early to check in. Check in opens 30 minutes before the start.',
  checkinTooLate: 'This meetup has ended, so check-in is closed.',
  extendedNote: 'You have until {time} now.',
  extendLimit: 'You have used both extensions.',
  youLabel: 'You',
  theyArrived: 'They have arrived',
  theySafe: 'They are safe',
  theyWaiting: 'Waiting for them to check in',

  // Safety: panic
  panicAction: 'Get help now',
  panicTitle: 'Get help now',
  panicExplainer:
    'This tells our team and your confirmed trusted contacts that you need help. It never shares your location.',
  panicCallFirst: 'If you are in danger, call {number} first.',
  panicCall: 'Call {number}',
  panicSend: 'Send alert',
  panicSent: 'Our team has been told. Stay on the line with {number} if you called.',
  panicAlready: 'Your alert is already with our team.',

  // Safety: feedback
  feedbackTitle: 'How did it go?',
  feedbackExplainer:
    'Private. The other person never sees this, and it is never shown in public or used in any ranking.',
  feedbackOutcomes: {
    met_safe: 'Met safely',
    did_not_meet: 'We did not meet',
    felt_unsafe: 'I felt unsafe',
    behaved_badly: 'Behaved badly',
  } as Record<string, string>,
  feedbackNotePlaceholder: 'Anything we should know? (optional)',
  feedbackSend: 'Send feedback',
  feedbackThanks: 'Thank you. Only our safety team can see this.',
  feedbackDone: 'You already told us how this one went.',
} as const;

/** "{venue}, {area}" for the plan screen and hub cards. */
export function venueLine(name: string, area: string | null): string {
  return area ? `${name}, ${area}` : name;
}

/** "{day} at {time}, about {duration}" in the platform timezone. */
export function timeLine(startsAt: string | Date, durationMinutes: number): string {
  const start = new Date(startsAt);
  const day = start.toLocaleDateString('en-NG', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    timeZone: 'Africa/Lagos',
  });
  const time = start.toLocaleTimeString('en-NG', {
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
    timeZone: 'Africa/Lagos',
  });
  const duration =
    durationMinutes >= 60
      ? `${Math.round(durationMinutes / 60)} hour${durationMinutes === 60 ? '' : 's'}`
      : `${durationMinutes} minutes`;
  return `${day} at ${time}, about ${duration}`;
}

/** Account age in the coarse buckets the hub is allowed to show. */
export function accountAgeBucket(createdAt: string | Date): string {
  const days = Math.floor((Date.now() - new Date(createdAt).getTime()) / 86_400_000);
  if (days < 30) return 'New member';
  if (days < 180) return 'Member for a few months';
  if (days < 365) return 'Member for most of a year';
  const years = Math.floor(days / 365);
  return years <= 1 ? 'Member for over a year' : `Member for ${years} years`;
}
