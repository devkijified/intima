'use client'

import { useEffect, useRef } from 'react'

/**
 * The authored Lottie layer for the big gift moments (Phase 2,
 * item 2.5). Three small hand-authored assets live in
 * public/lottie (burst rays, hearts rise, sparkles; each a few
 * KB, far under the 150 KB budget, and only three takeover-grade
 * assets in this release). lottie-web's light build is lazy
 * loaded only when a moment actually plays, and the JSON rides
 * along with it.
 *
 * The CSS and SVG animation in GiftFx is the show: this layer is
 * an enhancement on top, and it renders nothing at all when the
 * library or the asset fails to load, when the device reports
 * low memory (navigator.deviceMemory of 2 or less), or when the
 * viewer prefers reduced motion. No WebM with alpha anywhere.
 */

export type GiftLottieKind = 'rays' | 'hearts' | 'sparkles'

const ASSETS: Record<GiftLottieKind, string> = {
  rays: '/lottie/rays.json',
  hearts: '/lottie/hearts.json',
  sparkles: '/lottie/sparkles.json',
}

function enhancementAllowed(): boolean {
  try {
    if (typeof window === 'undefined') return false
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return false
    const mem = (navigator as Navigator & { deviceMemory?: number }).deviceMemory
    if (typeof mem === 'number' && mem <= 2) return false
    return true
  } catch {
    return false
  }
}

export function GiftLottie({
  kind,
  className,
}: {
  kind: GiftLottieKind
  className?: string
}) {
  const boxRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const box = boxRef.current
    if (!box || !enhancementAllowed()) return
    let destroyed = false
    let anim: { destroy: () => void } | null = null
    ;(async () => {
      try {
        const [lottieMod, res] = await Promise.all([
          import('lottie-web/build/player/lottie_light'),
          fetch(ASSETS[kind]),
        ])
        if (destroyed || !res.ok) return
        const data = (await res.json()) as unknown
        if (destroyed) return
        const lottie = (lottieMod as { default?: unknown }).default ?? lottieMod
        anim = (
          lottie as {
            loadAnimation: (cfg: Record<string, unknown>) => { destroy: () => void }
          }
        ).loadAnimation({
          container: box,
          renderer: 'svg',
          loop: true,
          autoplay: true,
          animationData: data,
        })
      } catch {
        /* the CSS animation carries the moment on its own */
      }
    })()
    return () => {
      destroyed = true
      try {
        anim?.destroy()
      } catch {
        /* already gone */
      }
    }
  }, [kind])

  // The div always renders (server and client agree on it); the
  // effect decides whether anything ever plays inside it.
  return <div ref={boxRef} className={className} aria-hidden />
}
