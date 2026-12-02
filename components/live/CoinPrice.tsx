import { ngnForCoins } from '@/lib/utils/helpers'

/**
 * A coin price with its exact naira twin (1 coin = ₦10), the one
 * way coin amounts are rendered across the live surfaces. Money
 * stays exact, never compact; the twin rides at the 11px meta
 * floor in a subdued tone the caller picks. Layout helpers (block,
 * flex, alignment) ride in through className, and the twin can be
 * stacked under the amount by passing a flex-col className plus a
 * twinClassName without the left margin.
 */
export function CoinPrice({
  coins,
  className = '',
  twinClassName = 'ml-1.5 text-white/45',
}: {
  coins: number
  className?: string
  twinClassName?: string
}) {
  return (
    <span className={className}>
      {coins.toLocaleString()} coins
      <span className={`whitespace-nowrap text-[11px] font-normal ${twinClassName}`}>
        ≈ {ngnForCoins(coins)}
      </span>
    </span>
  )
}
