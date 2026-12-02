'use client'

import { useEffect } from 'react'

/**
 * One quiet ping per session from the dashboard: sends the
 * browser's stored device id to /api/safety/signal, which also
 * records the caller's IP server-side. Only hashes are kept, and
 * the data exists for one job: noticing when several companion
 * accounts share a device or an IP. Renders nothing.
 */
export function SignalPing() {
  useEffect(() => {
    try {
      if (sessionStorage.getItem('intima_signal_sent')) return
      let deviceId = localStorage.getItem('intima_device_id')
      if (!deviceId) {
        deviceId = crypto.randomUUID()
        localStorage.setItem('intima_device_id', deviceId)
      }
      sessionStorage.setItem('intima_signal_sent', '1')
      void fetch('/api/safety/signal', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ deviceId }),
      }).catch(() => {})
    } catch {
      /* storage unavailable (private mode): skip quietly */
    }
  }, [])

  return null
}
