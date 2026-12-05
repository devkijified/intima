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
