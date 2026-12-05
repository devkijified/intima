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
  /** Voice notes (Phase 6): the note on this device is in a
   * format the device cannot play (an unconverted webm or ogg
   * recording, which iPhones refuse). The retry asks the server
   * to convert it. */
  voiceCannotPlay: 'This voice note cannot play on your device',
  voiceConvertAction: 'Convert it',
  voiceConverting: 'Converting…',
  voiceConvertFailed: 'That did not convert. Please try again.',
  /** Offline outbox (Phase 6): a queued send that has not
   * landed yet. Tapping it tries again. */
  notSent: 'Not sent, tap to retry',
  /** Chat list search (Phase 6). */
  searchChatsPlaceholder: 'Search chats and messages',
  searchNoResults: 'No chats or messages match that search.',
  searchMessagesHeading: 'Messages',
  searchPeopleHeading: 'Chats',
  /** Thread tools (Phase 6). */
  mediaTabTitle: 'Media and links',
  mediaTabHelp:
    'Photos, videos and links shared in this chat. Links are shown as plain text here, so nothing opens by accident.',
  mediaTabMedia: 'Media',
  mediaTabLinks: 'Links',
  mediaTabEmpty: 'Nothing shared here yet.',
  linksTabEmpty: 'No links shared here yet.',
  unreadDivider: 'Unread messages',
  jumpToUnread: 'Jump to unread',
  searchInChatPlaceholder: 'Search in this chat',
  searchNoMatches: 'No matches in the loaded messages.',
  /** Thread list actions (Phase 6). */
  pinChat: 'Pin chat',
  unpinChat: 'Unpin chat',
  pinLimitReached: 'You can pin up to 3 chats.',
  muteChat: 'Mute notifications',
  unmuteChat: 'Unmute notifications',
  archiveChat: 'Archive chat',
  unarchiveChat: 'Unarchive chat',
  archivedHeading: 'Archived',
  showMoreChats: 'Show more chats',
  /** Presence privacy (Phase 6): the WhatsApp rule. Hide yours
   * and you stop seeing everyone else's too. */
  lastActiveTitle: 'Show when I was last active',
  lastActiveOn:
    'On. People you chat with can see when you are active and when you were last active, and you can see theirs.',
  lastActiveOff:
    'Off. Nobody can see when you were last active, and you cannot see theirs either.',
  /** Push quiet hours (Phase 6): push stays silent between the
   * two times, in Lagos time. Messages still arrive in the app. */
  quietHoursTitle: 'Quiet hours',
  quietHoursOn:
    'On. Push alerts stay silent between these times. Your messages still arrive in the app as normal.',
  quietHoursOff:
    'Off. Push alerts can arrive at any time. Turn this on to keep the night quiet.',
  quietFrom: 'From',
  quietUntil: 'Until',
  /** iPhone push banner (Phase 6): iOS only allows web push
   * for apps added to the Home Screen. */
  iosPushBannerTitle: 'On iPhone, alerts need one extra step',
  iosPushBannerBody:
    'Apple only lets web apps send alerts when they sit on your Home Screen. Tap the Share button in Safari, choose Add to Home Screen, then open Intima from that icon and turn push on here.',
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

/**
 * Paid content copy (Phase 4): posts, tiers, bundles, promos and
 * trials, tips, the vault, and mass messages. Money always
 * carries its exact naira twin through coinsWithNgn or the
 * CoinPrice component; the sentences here stay money free except
 * where a builder formats the amount in.
 */
export const POST_COPY = {
  /** Posts feed and composer. */
  postsTitle: 'Posts',
  postsEmpty: 'No posts yet.',
  newPost: 'New post',
  captionPlaceholder: 'Say something about this post',
  accessFree: 'Everyone',
  accessSubscribers: 'Fan club',
  accessPpv: 'Pay to view',
  accessHint:
    'Choose who can open this post. Everyone is free, Fan club is for your members, and Pay to view charges each member once.',
  tierMinLabel: 'Lowest tier that can open this post',
  tierMinHint:
    'Members in this tier and every higher tier can open the post. Lower tiers see it locked.',
  ppvPriceLabel: 'Price to unlock',
  ppvPriceHint:
    'Each member pays this once to open the post for good. You keep your share after the platform cut, the same split as locked messages.',
  scheduleLabel: 'Schedule for later',
  scheduleHint:
    'Times are shown in Lagos time (Africa/Lagos). A scheduled post still needs review approval before it can go out; if approval has not landed by its time, it waits in the review queue and we tell you.',
  submitForReview: 'Send for review',
  schedulePost: 'Schedule post',
  postPendingReview: 'Waiting for review. Our team checks every post before members can see it.',
  postRejected: 'Not approved. Please adjust it and send it for review again.',
  postScheduledNote: (when: string) => `Scheduled for ${when} (Lagos time).`,
  postPublished: 'Your post is live.',
  postRemoved: 'This post has been removed.',
  lockedPostNote: 'Locked post. Join the fan club or unlock it to see the full post.',
  unlockPost: 'Unlock post',
  unlockHint:
    'You pay once and the post stays open for you for good. The Companion keeps her share after the platform cut.',
  alreadyUnlocked: 'You have already unlocked this post.',
  /** Review outcomes told to the Companion. */
  reviewNeededTitle: 'A scheduled post needs review',
  reviewNeededBody:
    'One of your scheduled posts reached its time before review finished, so it is waiting in the review queue instead of going out. It will publish as soon as it is approved.',
  publishedTitle: 'Your post is live',
  publishedBody: 'Your scheduled post has been published.',
  rejectedTitle: 'A post was not approved',
  rejectedBody:
    'Our review team could not approve one of your posts. Open your posts to see the reason and adjust it.',
  approvedTitle: 'Your post was approved',
  approvedBody: 'Your post passed review and is now live for your members.',
  /** Comments. */
  commentsTitle: 'Comments',
  commentPlaceholder: 'Write a comment',
  commentSend: 'Comment',
  commentBlocked:
    'That comment cannot be posted. Please remove any contact details and try again.',
  commentNotAllowed: 'You cannot comment on this post.',
  commentHidden: 'Comment hidden',
  hideComment: 'Hide',
  blockCommenter: 'Block from commenting',
  reportComment: 'Report',
  reportThanks: 'Thank you. Our team will look at this comment.',
  commentsLockedNote: 'Comments open when you unlock this post.',
  /** Tiers. */
  tiersTitle: 'Membership tiers',
  tiersHint:
    'Tiers let members choose how much support to give. Tier 1 is your fan club at its current price, and members already in the club keep the price they joined at.',
  tierNameLabel: 'Tier name',
  tierPriceLabel: 'Monthly price',
  tierPerksLabel: 'What members get',
  tierPerksHint:
    'One perk per line. Members see this list before they join, so keep every promise real.',
  tierRankLabel: (rank: number) => `Tier ${rank}`,
  upgrade: 'Upgrade',
  downgrade: 'Downgrade',
  upgradeHint:
    'Upgrading charges only the difference for the rest of this month, worked out by the days left. The new tier starts at once.',
  downgradeHint:
    'Downgrading takes effect at your next renewal. You keep your current tier until this paid month ends.',
  downgradeSet: (dateLabel: string) =>
    `Your tier changes at your renewal on ${dateLabel}.`,
  currentTier: 'Your tier',
  /** Bundles. */
  bundlesTitle: 'Pay ahead and save',
  bundleHint:
    'A bundle pays for several months at once, today. If a member cancels early, the months already used stay paid and the unused months are refunded in coins to their balance.',
  bundleMonths: (months: number) => `${months} months`,
  bundleSave: (pct: number) => `Save ${pct}%`,
  bundleSet: 'Bundle saved.',
  bundleOff: 'Off',
  /** Promos and trials. */
  promoTitle: 'Special offers',
  promoHint:
    'A promo link gives new members money off their first month, or a free trial of 3 or 7 days. Each member can use one code once, and a free trial only ever happens once per member with you.',
  promoCodeLabel: 'Code',
  promoKindPercent: 'Percent off first month',
  promoKindTrial: 'Free trial',
  promoLimitLabel: 'How many members can use it',
  promoExpiryLabel: 'Last day it works',
  promoLinkLabel: 'Your join link',
  promoCodePlaceholder: 'Have a code? Type it here',
  promoApplied: 'Your code is applied below.',
  promoInvalid: 'That code does not work. It may have ended or reached its limit.',
  trialBadge: 'Free trial',
  trialHint:
    'A free trial needs a verified account. It turns into a paid membership only when auto renew is on, and we remind you a day before it ends. If auto renew is off, the trial simply ends.',
  trialActiveNote: (dateLabel: string) =>
    `Your free trial runs until ${dateLabel}.`,
  trialReminderTitle: 'Your free trial ends tomorrow',
  trialReminderBody: (clubName: string, coins: number) =>
    `Your free trial of ${clubName} ends tomorrow. With auto renew on, it turns into a paid membership at ${coinsWithNgn(coins)} a month. Turn auto renew off in the fan club card if you do not want that.`,
  trialEndedTitle: 'Your free trial has ended',
  trialEndedBody: (clubName: string) =>
    `Your free trial of ${clubName} has ended. You can join the fan club from her profile whenever you like.`,
  joinOfferPercent: (pct: number) => `${pct}% off your first month`,
  joinOfferTrial: (days: number) => `${days} days free, then the normal monthly price`,
  joinTitle: 'You have been invited',
  joinBody: (name: string) => `${name} set this offer aside for new fan club members.`,
  joinCta: 'Join the fan club',
  /** Tips. */
  tip: 'Tip',
  tipTitle: 'Send a tip',
  tipHint:
    'A tip is a gift of coins on top of everything else. The Companion keeps her share after the platform cut, and a tip cannot be taken back.',
  tipNotePlaceholder: 'Add a kind note (optional)',
  tipAmountLabel: 'Tip amount',
  tipCustomPlaceholder: 'Or type an amount',
  tipSend: 'Send tip',
  tipSent: 'Your tip is on its way. Thank you.',
  tipReceivedTitle: 'You received a tip',
  tipReceivedBody: (coins: number) =>
    `A member tipped you ${coinsWithNgn(coins)}. Open your earnings to see your share.`,
  tipTooSmall: (coins: number) => `The smallest tip is ${coinsWithNgn(coins)}.`,
  /** Vault. */
  vaultTitle: 'Your vault',
  vaultHint:
    'Every photo and video you upload lives here once, and posts and messages use it from here. Deleting an item removes it everywhere it is not already sold.',
  vaultFolderLabel: 'Folder',
  vaultTagsLabel: 'Tags',
  vaultTagsPlaceholder: 'red dress, studio, new',
  vaultUsedIn: (posts: number, messages: number) =>
    `Used in ${posts} post${posts === 1 ? '' : 's'} and ${messages} message${messages === 1 ? '' : 's'}`,
  vaultDeletePpvConfirm:
    'This item is part of a pay to view post that members have paid to open. Deleting it removes it from that post for everyone. Delete anyway?',
  vaultDeleteConfirm: 'Delete this item from your vault?',
  vaultEmpty: 'Nothing in your vault yet. Upload a photo or video to begin.',
  /** Mass messages. */
  massTitle: 'Message your members',
  massHint:
    'One message to a group of your members at once. It lands in each member chat like a normal message from you. You can send up to 3 of these a day.',
  massSegmentLabel: 'Send to',
  massSegmentAll: 'All members',
  massSegmentTier: 'One tier',
  massSegmentExpired: 'Members whose membership ended',
  massSegmentTop: 'Top spenders, last 30 days',
  massBodyPlaceholder: 'Write your message',
  massPpvHint:
    'You can lock the photo or video in this message with a price. Each member pays once to open it, at the same split as locked messages.',
  massSend: 'Send to members',
  massSent: (count: number) => `Sent to ${count} member${count === 1 ? '' : 's'}.`,
  massLimit: 'You have sent 3 member messages today. The next one can go tomorrow.',
  massReportDelivered: 'Delivered',
  massReportUnlocked: 'Unlocked',
  massReportEarned: 'Earned',
  massEmpty: 'No member messages sent yet.',
  massMutedNote:
    'You muted her fan messages. They still arrive in this chat, quietly, with no alert.',
} as const;


/**
 * Creator business copy (Phase 5): earnings, payouts, disputes,
 * media protection, takedown and co-performer consent. Money
 * always carries its exact naira twin; the dispute policy and
 * the screenshot line are plain operational wording, not legal
 * text.
 */
export const BUSINESS_COPY = {
  /** Shown beside the split wherever earnings are displayed. */
  roundingNote:
    'Your share is worked out on each payment on its own and rounded down to a whole coin, so a small payment can lose less than one coin to rounding.',
  holdHelp:
    'New earnings wait a few days before they can be cashed out, in case a card payment is reversed. The wait only covers recent earnings; older earnings are available.',
  pendingLabel: 'Pending',
  availableLabel: 'Available to cash out',
  bySourceTitle: 'Earnings by source',
  last30Label: 'Last 30 days',
  lifetimeLabel: 'All time',
  subscribersTitle: 'Your members',
  subscribersHelp:
    'Renewal rate counts members who stayed past their first month. Churn counts members who left in the last 30 days.',
  statActive: 'Active members',
  statNew: 'New, last 30 days',
  statLapsed: 'Left, last 30 days',
  statRenewal: 'Renewal rate',
  statChurn: 'Churn, 30 days',
  statAvgMonths: 'Average months a member stays',
  postsTitle: 'Your posts',
  livesTitle: 'Your live sessions',
  statementTitle: 'Monthly statement',
  statementHelp:
    'A spreadsheet file with your earnings day by day for one month, plus the cash-outs in that month.',
  downloadStatement: 'Download CSV',
  /** The dispute policy, in plain words, on the coins page. */
  disputePolicyTitle: 'If a card payment is disputed',
  disputePolicy:
    'If your bank asks for a coin payment back, that is called a dispute. While a dispute is open, buying coins by card and cashing out pause, and our team reviews it. If the bank decides against the payment, the coins from it are taken back; if your balance goes below zero, top up to clear it before you can spend again. If the bank decides in your favour, nothing is taken and the pause lifts.',
  disputeHelp:
    'A dispute is between you and your bank. Intima cannot cancel one, but our team will tell you what we know while it runs.',
  /** The honest screenshot line, word for word, in the viewer. */
  screenshotLine:
    'We discourage screenshots, but no app can fully prevent them.',
  watermarkHelp:
    'Paid photos and videos carry a faint mark with the name of the member viewing them, and paid links expire quickly. This makes sharing easier to trace.',
  takedownTitle: 'Report content',
  takedownIntro:
    'Tell us about a post, a vault item, a story or a comment that should not be on Intima, for example content of you posted without your permission. Our team reviews every report.',
  takedownSent:
    'Thank you. Your report is with our team. We review every report and act on the ones that break the rules.',
  reportAction: 'Report',
  reportTitle: 'Report this',
  reportReasonLabel: 'What is wrong with it?',
  reportDetailsLabel: 'Anything else we should know? (optional)',
  reportEmailLabel: 'Your email, so we can reply (optional)',
  reportSubmit: 'Send report',
  reportSent: 'Report sent. Our team will review it.',
  performersTitle: 'People in this content',
  performersHelp:
    'If another person appears in this post, name them here. The post stays in review until every named person has an approved consent record with a signed release on file. Members of Intima are covered by their own Verification.',
  featuresAnotherLabel: 'This features another person',
  performerNameLabel: 'Their full name',
  performerMemberLabel: 'Or their Intima username, if they are a member',
  performerDocsLabel: 'Their ID and signed release',
  performerAdd: 'Add person',
  performerPendingNote:
    'Waiting for consent approval. Your post publishes once every named person is approved.',
  guestAcceptance:
    'You are joining this live with video. You confirm you are an adult and you agree to appear on camera in this live session.',
} as const;
