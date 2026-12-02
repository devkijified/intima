'use client'

/**
 * The VIP tier chip for gifter levels 1..5, from gifter_stats:
 * Silk, Velvet, Noir, Obsidian, Black Label. One component so
 * chat rows, join chips, and gift surfaces all render the tier
 * the same way. The champagne deepens as the tier climbs; Black
 * Label is its own treatment, black with a champagne ring.
 * Renders nothing outside 1..5.
 */

export const VIP_TIER_NAMES = ['', 'Silk', 'Velvet', 'Noir', 'Obsidian', 'Black Label']

export function vipTierName(tier?: number | null): string | null {
  if (typeof tier !== 'number' || tier < 1 || tier > 5) return null
  return VIP_TIER_NAMES[tier]
}

const TIER_CLASSES = [
  '',
  // Silk: a pale neutral chip.
  'bg-white/15 text-white/85 ring-1 ring-white/20',
  // Velvet: the first champagne tint.
  'bg-champagne/25 text-champagne ring-1 ring-champagne/30',
  // Noir: deepened bronze.
  'bg-champagne/40 text-live-void ring-1 ring-champagne/40',
  // Obsidian: dark glass, champagne letters.
  'bg-black/60 text-champagne ring-1 ring-champagne/50',
  // Black Label: black, champagne ring, the distinct top tier.
  'bg-black font-extrabold tracking-wide text-champagne ring-1 ring-champagne',
]

export function VipBadge({
  level,
  className = '',
}: {
  level?: number | null
  className?: string
}) {
  const name = vipTierName(level)
  if (!name || typeof level !== 'number') return null
  return (
    <span
      className={`inline-block rounded-full px-1.5 py-px align-middle text-[11px] font-bold ${TIER_CLASSES[level]} ${className}`}
    >
      {name}
    </span>
  )
}
