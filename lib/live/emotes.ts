import type { ServiceClient } from '@/lib/live/access';

/**
 * Club emotes (Phase 3, item 3.3): a Companion's own small images,
 * approved by an admin before anyone can use them, typed as
 * :name: in live chat. Shared by the chat send route (server
 * enforcement), the emote routes (upload, review, list), and the
 * room UI (rendering and the locked tray).
 */
export interface ClubEmote {
  id: string;
  hostId: string;
  name: string;
  imageUrl: string;
  status: 'pending' | 'approved' | 'rejected';
  createdAt: string;
}

export const EMOTE_MAX_PER_CLUB = 6;
export const EMOTE_MAX_BYTES = 60 * 1024;
export const EMOTE_SIZE_PX = 128;

/** Emote names: 2 to 16 of letters, numbers, or underscores. */
export const EMOTE_NAME_RE = /^[a-zA-Z0-9_]{2,16}$/;

interface EmoteRow {
  id: string;
  host_id: string;
  name: string;
  image_url: string;
  status: string;
  created_at: string;
}

function shape(row: EmoteRow): ClubEmote {
  return {
    id: row.id,
    hostId: row.host_id,
    name: row.name,
    imageUrl: row.image_url,
    status: row.status as ClubEmote['status'],
    createdAt: row.created_at,
  };
}

/** Approved emotes for one club: the only ones anyone can use. */
export async function getApprovedEmotes(
  service: ServiceClient,
  hostId: string
): Promise<ClubEmote[]> {
  const { data } = await service
    .from('club_emotes')
    .select('id, host_id, name, image_url, status, created_at')
    .eq('host_id', hostId)
    .eq('status', 'approved')
    .order('created_at', { ascending: true });
  return ((data ?? []) as EmoteRow[]).map(shape);
}

/** Every emote row for one club, any status (owner + admin views). */
export async function getClubEmotes(
  service: ServiceClient,
  hostId: string
): Promise<ClubEmote[]> {
  const { data } = await service
    .from('club_emotes')
    .select('id, host_id, name, image_url, status, created_at')
    .eq('host_id', hostId)
    .neq('status', 'rejected')
    .order('created_at', { ascending: true });
  return ((data ?? []) as EmoteRow[]).map(shape);
}

const TOKEN_RE = /:([a-zA-Z0-9_]{2,16}):/g;

/**
 * The approved emotes a chat body actually names. A token only
 * counts when it matches an approved emote of this club exactly;
 * other colon text stays plain text.
 */
export function emoteTokensIn(
  text: string,
  emotes: ClubEmote[]
): ClubEmote[] {
  if (emotes.length === 0 || !text.includes(':')) return [];
  const byName = new Map(emotes.map((e) => [e.name.toLowerCase(), e]));
  const found = new Map<string, ClubEmote>();
  for (const match of text.matchAll(TOKEN_RE)) {
    const emote = byName.get(match[1].toLowerCase());
    if (emote) found.set(emote.id, emote);
  }
  return [...found.values()];
}

/** Club level at which emotes unlock (item 3.4, level 3 perk). */
export const EMOTE_UNLOCK_LEVEL = 3;

/** Club level at which the gold join chip and chat highlight unlock. */
export const GOLD_PERK_LEVEL = 5;

/** Club level at which guest queue priority unlocks. */
export const GUEST_PRIORITY_LEVEL = 8;
