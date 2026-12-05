import type { Metadata } from 'next'
import type { ReactNode } from 'react'

/**
 * The shared plan pages are private by link: never indexed,
 * never referred onward. The token in the URL is the only
 * credential, and only its hash is stored server side.
 */
export const metadata: Metadata = {
  robots: { index: false, follow: false },
  referrer: 'no-referrer',
  title: 'A shared meetup plan · Intima',
}

export default function SafeLayout({ children }: { children: ReactNode }) {
  return <>{children}</>
}
