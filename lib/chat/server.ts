import { serviceDb } from '@/lib/supabase/service';
import { notifyUsers } from '@/lib/push-server';
import { CHAT_COPY } from '@/lib/content/copy';

export type NewMessageKind = 'text' | 'voice' | 'photo';

export interface ChatThreadParties {
  id: string;
  client_id: string;
  provider_id: string;
}

const TITLES: Record<NewMessageKind, string> = {
  text: CHAT_COPY.pushNewMessage,
  voice: CHAT_COPY.pushNewVoiceNote,
  photo: CHAT_COPY.pushNewPhoto,
};

/**
 * The one place a new chat message turns into a notification.
 * The copy is fixed: a title that names the kind of message and,
 * when the recipient allows previews, the sender's first name.
 * Message text never travels in a push, in any setting. The
 * recipient's Hide previews switch (profiles.hide_previews,
 * default on) drops even the name.
 *
 * Best effort by design: notifyUsers never throws, and this
 * helper swallows the rest, so a failed push can never fail a
 * send that already landed.
 */
export async function notifyNewMessage(
  thread: ChatThreadParties,
  senderId: string,
  kind: NewMessageKind,
): Promise<void> {
  try {
    const recipientId =
      thread.client_id === senderId ? thread.provider_id : thread.client_id;
    if (!recipientId || recipientId === senderId) return;

    const svc = serviceDb();
    // Per-thread mute (Phase 6, thread_prefs): a member who
    // muted this chat gets no notification row and no push for
    // it, exactly like WhatsApp. The message itself lands as
    // normal. Read failure fails open, like the rest of push.
    try {
      const { data: pref } = await svc
        .from('thread_prefs')
        .select('muted')
        .eq('user_id', recipientId)
        .eq('connection_id', thread.id)
        .maybeSingle();
      if ((pref as { muted?: boolean } | null)?.muted) return;
    } catch {
      // Mute is best effort; never let it break a notification.
    }
    const [{ data: sender }, { data: recipient }] = await Promise.all([
      svc.from('profiles').select('display_name').eq('id', senderId).maybeSingle(),
      svc
        .from('profiles')
        .select('hide_previews')
        .eq('id', recipientId)
        .maybeSingle(),
    ]);
    const hidePreviews =
      (recipient as { hide_previews?: boolean | null } | null)?.hide_previews ??
      true;
    const firstName = (
      (sender as { display_name?: string | null } | null)?.display_name ?? ''
    )
      .trim()
      .split(/\s+/)[0];

    await notifyUsers({
      userIds: [recipientId],
      type: 'booking_message',
      title: TITLES[kind],
      body:
        !hidePreviews && firstName ? CHAT_COPY.pushFrom(firstName) : undefined,
      link: `/messages/${thread.id}`,
    });
  } catch {
    // A push must never break the send it follows.
  }
}
