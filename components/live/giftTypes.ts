/**
 * Shared gift catalog types (gift_catalog, migration 016 + 060).
 * `tier` is the legacy 016 vocabulary used for glyph styling;
 * `anim_tier` (060) is what the animation engine keys off.
 */
export type GiftTier = 'basic' | 'premium' | 'luxury' | 'mega'
export type GiftAnimTier = 'float' | 'burst' | 'stage' | 'takeover'

export interface GiftCatalogItem {
  id: string
  name: string
  emoji: string
  coin_cost: number
  tier: GiftTier
  anim_tier: GiftAnimTier
  is_active?: boolean
  /** Catalogue window (Phase 3, migration 114). */
  available_from?: string | null
  available_until?: string | null
  /** Set by the room page when the gift sits inside a window. */
  limited?: boolean
}

/** One gift event as the FX engine consumes it (built from a
 * server 'gift' data packet plus the resolved catalog entry).
 * coinCost is the burst total (unit price times qty), which is
 * what the FX scale is judged on. comboId groups the bursts of
 * one continuous combo so the FX can grow a single entry;
 * count is how many gifts this one event carries. */
export interface GiftFxEvent {
  id: string
  giftId: string
  name: string
  emoji: string
  animTier: GiftAnimTier
  coinCost: number
  senderId: string
  senderName: string
  comboId?: string | null
  count?: number
}
