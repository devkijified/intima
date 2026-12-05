import type { Metadata } from 'next'
import type { ReactNode } from 'react'

/**
 * Trusted contact confirmation links are credentials: never
 * indexed, never referred onward.
 */
export const metadata: Metadata = {
  robots: { index: false, follow: false },
  referrer: 'no-referrer',
  title: 'Trusted contact · Intima',
}

export default function TrustedContactLayout({ children }: { children: ReactNode }) {
  return <>{children}</>
}
