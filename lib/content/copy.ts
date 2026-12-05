/**
 * Shared user-facing sentences for chat and paid content outside
 * the live room. One home for the copy so the thread page, the
 * chat routes and the story surfaces all say the same thing in
 * the same words. Plain sentences, no jargon, no em dashes.
 */
export const CHAT_COPY = {
  /** Fixed push copy: the only words a message push ever carries. */
  pushNewMessage: 'New message',
  pushNewVoiceNote: 'New voice note',
  pushNewPhoto: 'New photo',
  /** Push body when previews are allowed: who sent it, never what. */
  pushFrom: (firstName: string) => `From ${firstName}`,
  editWindowClosed:
    'You can only edit a message in the first 15 minutes after sending it.',
  meetupEphemeral:
    'Disappearing and view once messages are not part of a meetup chat.',
  storyExpired: 'This story has expired.',
  storyLocked: 'This story is for fan club members only.',
  storyUnavailable: 'This story is not available.',
} as const;

/**
 * Fan club copy (Phase 3): club naming, renewal reminders, the
 * grace window, and the auto renew switch. Money always carries
 * its exact naira twin; builders take the coin amount and format
 * both sides here so no surface can forget the twin.
 */
import { coinsWithNgn } from '@/lib/utils/helpers';

export const CLUB_COPY = {
  /** Companion settings: naming her club (item 3.2). */
  clubNameLabel: 'Club name',
  clubNameHint:
    'Name your fan club. Members see this name on your profile, in the live room, and on their fan badge. Keep it short and free of contact details.',
  clubNamePlaceholder: 'e.g. The Velvet Room',
  clubColourLabel: 'Badge colour',
  clubColourHint: 'The colour of the fan badge your members wear in chat.',
  clubNameBadLength: 'Your club name must be between 3 and 20 characters.',
  clubNameBlocked:
    'That club name cannot be used. Please remove any contact details and try another name.',
  clubSaved: 'Your club settings are saved.',
  /** Emote management (item 3.3). */
  emotesTitle: 'Club emotes',
  emotesHint:
    'Up to 6 emotes for your club. Each one must be a square 128 by 128 image under 60 KB. Our team reviews every emote before members can use it.',
  emoteNameLabel: 'Emote name',
  emoteNameHint: 'Members type it between colons, like :wave:. Use 2 to 16 letters, numbers, or underscores.',
  emoteBadName: 'That emote name cannot be used. Use 2 to 16 letters, numbers, or underscores, with no contact details.',
  emoteBadImage: 'That image cannot be used. Emotes must be square, 128 by 128 pixels, and under 60 KB.',
  emoteLimit: 'You already have 6 club emotes. Remove one before adding another.',
  emotePending: 'Waiting for review',
  emoteApproved: 'Live',
  emoteRejected: 'Not approved',
  /** Auto renew switch (item 3.6). */
  autoRenew: 'Auto renew',
  autoRenewHint:
    'When auto renew is on, your membership renews each month from your coin balance. If the coins are not enough, you keep access for 3 more days while we try again.',
  autoRenewOffNote:
    'Auto renew is off. Your access ends when this paid month ends.',
  /** Grace state on the member's card (item 3.6). */
  graceNote: (coins: number) =>
    `Your renewal of ${coinsWithNgn(coins)} could not be charged. You keep full access for 3 days while we try again. Top up your coins so the renewal can land.`,
  /** Renewal reminder, sent 3 days before the period ends. */
  renewalReminderTitle: 'Your fan club renews soon',
  renewalReminderBody: (clubName: string, coins: number, dateLabel: string) =>
    `Your ${clubName} membership renews on ${dateLabel} at ${coinsWithNgn(coins)}. If you do not want to renew, cancel from the link below before that date.`,
  renewalReminderLinkLabel: 'Manage or cancel your membership',
  /** Grace start notice. */
  graceTitle: 'Your fan club renewal needs coins',
  graceBody: (clubName: string, coins: number) =>
    `We could not charge ${coinsWithNgn(coins)} for your ${clubName} renewal. You keep full access for 3 days while we try again. Top up your coins and the renewal lands on its own.`,
  /** Renewal finally lapsed after grace. */
  lapsedTitle: 'Fan club subscription lapsed',
  lapsedBody: (clubName: string) =>
    `Your ${clubName} membership has ended because the renewal could not be charged. You can join again from her profile at any time.`,
  /** Auto renew was off when the period ended. */
  autoRenewOffTitle: 'Fan club subscription ended',
  autoRenewOffBody: (clubName: string) =>
    `Your ${clubName} membership ended because auto renew is off. You can join again from her profile at any time.`,
  /** Top fans strip (item 3.7). */
  topFansTitle: 'Top fans this week',
  topFansEmpty: 'No fan points earned yet this week. Send a gift or watch a live to climb this board.',
} as const;
