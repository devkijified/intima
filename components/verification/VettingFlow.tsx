'use client'

import { useEffect, useRef, useState } from 'react'
import { CoinPrice } from '@/components/ui/CoinPrice'
import { useRouter } from 'next/navigation'
import { createClient } from '@/lib/supabase/client'
import { BadgeCheck, Camera, Clock, ShieldCheck, XCircle } from '@/lib/icons'
import { HelpTip } from '@/components/ui/Tooltip'
import {
  VETTING_COPY,
  vettingFeeLine,
  companionFeeLine,
} from '@/lib/vetting/copy'

/**
 * Get verified (Phase 1 of the meetups rebuild): the member
 * facing Verification flow. States come from /api/vetting:
 * Not verified, Pay, Verifying, Verified, Needs review, Could
 * not verify. The fee pays for the member's own government ID
 * check (NIN, BVN or driver's licence) through Prembly; the ID
 * number and the selfie go to the lookup route and are never
 * stored by the app. A `next` path returns the member to where
 * they came from once they are Verified.
 */

type IdType = 'nin' | 'bvn' | 'dl'

interface VettingState {
  state: string
  status: string
  vettingId: string | null
  feeNgn: number
  feeCoins: number
  validMonths: number
  validUntil: string | null
  retryUntil: string | null
  failureReason: string | null
  role: string
}

const ID_OPTIONS: { key: IdType; label: string }[] = [
  { key: 'nin', label: 'NIN' },
  { key: 'bvn', label: 'BVN' },
  { key: 'dl', label: "Driver's licence" },
]

function formatDate(iso: string | null): string {
  if (!iso) return ''
  return new Date(iso).toLocaleDateString('en-NG', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  })
}

export function VettingFlow({ next }: { next?: string | null }) {
  const router = useRouter()
  const supabase = createClient()
  const [vetting, setVetting] = useState<VettingState | null>(null)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState('')
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')

  const [idType, setIdType] = useState<IdType>('nin')
  const [number, setNumber] = useState('')
  const [legalName, setLegalName] = useState('')
  const [dob, setDob] = useState('')
  const [selfie, setSelfie] = useState('')
  const [cameraOn, setCameraOn] = useState(false)
  const [cameraError, setCameraError] = useState('')
  const videoRef = useRef<HTMLVideoElement | null>(null)
  const streamRef = useRef<MediaStream | null>(null)
  const fileRef = useRef<HTMLInputElement | null>(null)

  const refresh = async () => {
    try {
      const res = await fetch('/api/vetting/status')
      if (res.ok) setVetting((await res.json()) as VettingState)
    } catch {
      // The last known state stays on screen.
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    refresh()
    ;(async () => {
      const {
        data: { user },
      } = await supabase.auth.getUser()
      if (!user) return
      const { data: profile } = await supabase
        .from('profiles')
        .select('full_name')
        .eq('id', user.id)
        .maybeSingle()
      const fullName = (profile as { full_name?: string | null } | null)?.full_name
      if (fullName) setLegalName((current) => current || fullName)
    })()
    return () => {
      streamRef.current?.getTracks().forEach((t) => t.stop())
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  async function start() {
    setBusy('start')
    setError('')
    try {
      const res = await fetch('/api/vetting/start', { method: 'POST' })
      const data = (await res.json().catch(() => null)) as (VettingState & { error?: string }) | null
      if (!res.ok) throw new Error(data?.error ?? 'We could not start Verification just now.')
      if (data) setVetting(data)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'We could not start Verification just now.')
    } finally {
      setBusy('')
    }
  }

  async function payWithCard() {
    setBusy('card')
    setError('')
    try {
      const res = await fetch('/api/payments/paystack/initialize', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ kind: 'verification_fee' }),
      })
      const data = (await res.json().catch(() => null)) as {
        authorizationUrl?: string
        message?: string
        error?: string
      } | null
      if (!res.ok || !data?.authorizationUrl) {
        throw new Error(data?.error ?? data?.message ?? 'We could not start that payment.')
      }
      window.location.href = data.authorizationUrl
    } catch (err) {
      setError(err instanceof Error ? err.message : 'We could not start that payment.')
      setBusy('')
    }
  }

  async function payWithCoins() {
    setBusy('coins')
    setError('')
    setMessage('')
    try {
      const res = await fetch('/api/vetting/pay-coins', { method: 'POST' })
      const data = (await res.json().catch(() => null)) as (VettingState & { error?: string }) | null
      if (!res.ok) throw new Error(data?.error ?? 'We could not take that payment just now.')
      if (data) setVetting(data)
      setMessage('Paid. Now add your ID details below.')
    } catch (err) {
      setError(err instanceof Error ? err.message : 'We could not take that payment just now.')
    } finally {
      setBusy('')
    }
  }

  async function startCamera() {
    setCameraError('')
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'user' },
      })
      streamRef.current = stream
      setCameraOn(true)
      requestAnimationFrame(async () => {
        if (videoRef.current) {
          videoRef.current.srcObject = stream
          await videoRef.current.play().catch(() => {})
        }
      })
    } catch {
      setCameraError('The camera did not open. You can upload a selfie photo instead.')
    }
  }

  function stopCamera() {
    streamRef.current?.getTracks().forEach((t) => t.stop())
    streamRef.current = null
    setCameraOn(false)
  }

  function captureSelfie() {
    const video = videoRef.current
    if (!video || video.videoWidth === 0) return
    const canvas = document.createElement('canvas')
    canvas.width = video.videoWidth
    canvas.height = video.videoHeight
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    ctx.drawImage(video, 0, 0)
    setSelfie(canvas.toDataURL('image/jpeg', 0.85))
    stopCamera()
  }

  function onSelfieFile(file: File | null) {
    if (!file) return
    const reader = new FileReader()
    reader.onload = () => setSelfie(typeof reader.result === 'string' ? reader.result : '')
    reader.readAsDataURL(file)
  }

  async function submitLookup() {
    setBusy('lookup')
    setError('')
    setMessage('')
    try {
      const res = await fetch('/api/vetting/lookup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id_type: idType,
          number,
          legal_name: legalName,
          date_of_birth: dob,
          selfie,
        }),
      })
      const data = (await res.json().catch(() => null)) as
        | (VettingState & { ok?: boolean; message?: string; error?: string })
        | null
      if (!res.ok) throw new Error(data?.error ?? VETTING_COPY.providerError)
      if (data) {
        setVetting(data)
        if (data.ok) {
          setSelfie('')
          if (next) {
            router.push(next)
            return
          }
        } else if (data.message) {
          setMessage(data.message)
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : VETTING_COPY.providerError)
    } finally {
      setBusy('')
    }
  }

  async function requestRefund() {
    setBusy('refund')
    setError('')
    setMessage('')
    try {
      const res = await fetch('/api/vetting/refund', { method: 'POST' })
      const data = (await res.json().catch(() => null)) as { message?: string; error?: string } | null
      if (data?.message) setMessage(data.message)
      else if (data?.error) setError(data.error)
      await refresh()
    } catch {
      setError('We could not check that refund just now. Please try again.')
    } finally {
      setBusy('')
    }
  }

  if (loading) {
    return (
      <div className="card-luxe mt-6 p-5">
        <p className="text-sm text-neutral-500">Loading your Verification state...</p>
      </div>
    )
  }

  const state = vetting?.state ?? 'not_started'
  const status = vetting?.status ?? 'not_started'
  const isCompanion = vetting?.role === 'model'
  const feeLine = vetting
    ? isCompanion && vetting.feeNgn === 0
      ? companionFeeLine(0)
      : vettingFeeLine(vetting.feeNgn, vetting.validMonths)
    : ''

  return (
    <div className="card-luxe mt-6 p-5">
      <div className="flex items-center gap-2">
        <h2 className="font-display text-xl font-semibold text-charcoal">{VETTING_COPY.cardTitle}</h2>
        <HelpTip text={VETTING_COPY.explainer} />
      </div>

      {error && (
        <div className="mt-4 flex items-start gap-2 rounded-xl bg-red-50 px-4 py-3 text-sm text-red-700">
          <XCircle className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}
      {message && (
        <div className="mt-4 rounded-xl bg-primary-muted px-4 py-3 text-sm text-charcoal">
          {message}
        </div>
      )}

      {(state === 'already_verified' || status === 'verified') && (
        <div className="mt-4">
          <div className="flex items-start gap-3">
            <BadgeCheck className="mt-0.5 h-6 w-6 shrink-0 text-primary" />
            <div>
              <p className="font-semibold text-charcoal">
                Verified until {formatDate(vetting?.validUntil ?? null)}
              </p>
              <p className="mt-1 text-sm text-neutral-500">{VETTING_COPY.declinedNote}</p>
            </div>
          </div>
          {next && (
            <button
              type="button"
              onClick={() => router.push(next)}
              className="btn-luxe mt-5 inline-flex min-h-[44px] w-full items-center justify-center px-6 py-2.5 text-sm"
            >
              Continue
            </button>
          )}
        </div>
      )}

      {state === 'review' && (
        <div className="mt-4 flex items-start gap-3">
          <Clock className="mt-0.5 h-6 w-6 shrink-0 text-primary" />
          <p className="text-sm leading-relaxed text-neutral-600">{VETTING_COPY.needsReview}</p>
        </div>
      )}

      {status === 'failed' && (
        <div className="mt-4">
          <p className="font-semibold text-charcoal">Could not verify</p>
          <p className="mt-1 text-sm leading-relaxed text-neutral-600">{VETTING_COPY.notVerified}</p>
          {vetting && vetting.feeNgn > 0 && (
            <button
              type="button"
              onClick={requestRefund}
              disabled={busy === 'refund'}
              className="mt-4 inline-flex min-h-[44px] items-center justify-center rounded-full border border-neutral-300 px-5 py-2 text-sm font-medium text-charcoal disabled:opacity-60"
            >
              {busy === 'refund' ? 'Checking...' : 'Request a refund'}
            </button>
          )}
        </div>
      )}

      {(state === 'not_started' || status === 'refunded' || status === 'expired' || status === 'revoked') && (
        <div className="mt-4">
          <p className="text-sm leading-relaxed text-neutral-600">{VETTING_COPY.explainer}</p>
          <p className="mt-3 text-sm font-medium text-charcoal">{feeLine}</p>
          {isCompanion && vetting && vetting.feeNgn > 0 && (
            <p className="mt-1 text-sm text-neutral-500">{companionFeeLine(vetting.feeNgn)}</p>
          )}
          <button
            type="button"
            onClick={start}
            disabled={busy === 'start'}
            className="btn-luxe mt-5 inline-flex min-h-[44px] w-full items-center justify-center px-6 py-2.5 text-sm disabled:opacity-60"
          >
            {busy === 'start' ? 'Starting...' : 'Start Verification'}
          </button>
        </div>
      )}

      {status === 'awaiting_payment' && vetting && (
        <div className="mt-4">
          <div className="flex items-center gap-2">
            <p className="text-sm font-medium text-charcoal">{feeLine}</p>
            <HelpTip text={VETTING_COPY.explainer} />
          </div>
          <p className="mt-1 text-sm text-neutral-500">{VETTING_COPY.pick}</p>
          <div className="mt-4 grid gap-3">
            <button
              type="button"
              onClick={payWithCard}
              disabled={busy !== ''}
              className="btn-luxe inline-flex min-h-[44px] w-full items-center justify-center px-6 py-2.5 text-sm disabled:opacity-60"
            >
              {busy === 'card' ? 'Opening checkout...' : `Pay ₦${vetting.feeNgn.toLocaleString()} by card`}
            </button>
            <button
              type="button"
              onClick={payWithCoins}
              disabled={busy !== ''}
              className="inline-flex min-h-[44px] w-full items-center justify-center rounded-full border border-neutral-300 px-6 py-2.5 text-sm font-medium text-charcoal disabled:opacity-60"
            >
              {busy === 'coins' ? (
                'Paying...'
              ) : (
                <>
                  Pay{' '}
                  <CoinPrice
                    coins={vetting.feeCoins}
                    className="ml-1"
                    twinClassName="ml-1.5 text-neutral-400"
                  />
                </>
              )}
            </button>
          </div>
        </div>
      )}

      {status === 'paid' && (
        <div className="mt-4">
          <p className="text-sm leading-relaxed text-neutral-600">{VETTING_COPY.pick}</p>
          <div className="mt-3 grid grid-cols-3 gap-2" role="radiogroup" aria-label="ID type">
            {ID_OPTIONS.map((option) => (
              <button
                key={option.key}
                type="button"
                role="radio"
                aria-checked={idType === option.key}
                onClick={() => setIdType(option.key)}
                className={`min-h-[44px] rounded-full px-3 py-2 text-sm font-medium ${
                  idType === option.key
                    ? 'bg-primary text-white'
                    : 'bg-neutral-100 text-neutral-600'
                }`}
              >
                {option.label}
              </button>
            ))}
          </div>

          <label className="mt-5 block text-sm font-medium text-charcoal" htmlFor="vetting-number">
            ID number
          </label>
          <input
            id="vetting-number"
            value={number}
            onChange={(e) => setNumber(e.target.value)}
            inputMode={idType === 'dl' ? 'text' : 'numeric'}
            autoComplete="off"
            className="mt-1 min-h-[44px] w-full rounded-xl border border-neutral-300 px-3 py-2 text-base md:text-sm"
            placeholder={idType === 'dl' ? 'Your licence number' : `Your ${idType.toUpperCase()} number`}
          />

          <label className="mt-4 block text-sm font-medium text-charcoal" htmlFor="vetting-name">
            Legal name, exactly as on the ID
          </label>
          <input
            id="vetting-name"
            value={legalName}
            onChange={(e) => setLegalName(e.target.value)}
            autoComplete="name"
            className="mt-1 min-h-[44px] w-full rounded-xl border border-neutral-300 px-3 py-2 text-base md:text-sm"
          />

          <label className="mt-4 block text-sm font-medium text-charcoal" htmlFor="vetting-dob">
            Date of birth
          </label>
          <input
            id="vetting-dob"
            type="date"
            value={dob}
            onChange={(e) => setDob(e.target.value)}
            className="mt-1 min-h-[44px] w-full rounded-xl border border-neutral-300 px-3 py-2 text-base md:text-sm"
          />

          <div className="mt-6 flex items-center gap-2">
            <p className="text-sm font-medium text-charcoal">Take a selfie</p>
            <HelpTip text={VETTING_COPY.selfie} />
          </div>
          <p className="mt-1 text-sm text-neutral-500">{VETTING_COPY.selfie}</p>

          {cameraOn ? (
            <div className="mt-3">
              <video
                ref={videoRef}
                playsInline
                muted
                className="w-full rounded-2xl bg-black"
              />
              <div className="mt-3 grid grid-cols-2 gap-3">
                <button
                  type="button"
                  onClick={captureSelfie}
                  className="btn-luxe inline-flex min-h-[44px] items-center justify-center px-4 py-2 text-sm"
                >
                  <Camera className="mr-2 h-4 w-4" /> Take selfie
                </button>
                <button
                  type="button"
                  onClick={stopCamera}
                  className="inline-flex min-h-[44px] items-center justify-center rounded-full border border-neutral-300 px-4 py-2 text-sm font-medium text-charcoal"
                >
                  Cancel
                </button>
              </div>
            </div>
          ) : selfie ? (
            <div className="mt-3">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={selfie} alt="Your selfie" className="w-full rounded-2xl" />
              <button
                type="button"
                onClick={() => setSelfie('')}
                className="mt-3 inline-flex min-h-[44px] items-center justify-center rounded-full border border-neutral-300 px-5 py-2 text-sm font-medium text-charcoal"
              >
                Retake selfie
              </button>
            </div>
          ) : (
            <div className="mt-3 grid gap-3">
              <button
                type="button"
                onClick={startCamera}
                className="btn-luxe inline-flex min-h-[44px] w-full items-center justify-center px-6 py-2.5 text-sm"
              >
                <Camera className="mr-2 h-4 w-4" /> Open camera
              </button>
              <button
                type="button"
                onClick={() => fileRef.current?.click()}
                className="inline-flex min-h-[44px] w-full items-center justify-center rounded-full border border-neutral-300 px-6 py-2.5 text-sm font-medium text-charcoal"
              >
                Upload a selfie photo
              </button>
              <input
                ref={fileRef}
                type="file"
                accept="image/*"
                capture="user"
                className="hidden"
                onChange={(e) => onSelfieFile(e.target.files?.[0] ?? null)}
              />
              {cameraError && <p className="text-sm text-red-600">{cameraError}</p>}
            </div>
          )}

          <button
            type="button"
            onClick={submitLookup}
            disabled={busy === 'lookup' || !number || !legalName || !dob || !selfie}
            className="btn-luxe mt-6 inline-flex min-h-[44px] w-full items-center justify-center px-6 py-2.5 text-sm disabled:opacity-60"
          >
            {busy === 'lookup' ? VETTING_COPY.waiting : 'Check my ID'}
          </button>
          {vetting?.retryUntil && (
            <p className="mt-3 flex items-center gap-2 text-xs text-neutral-500">
              <ShieldCheck className="h-3.5 w-3.5" />
              If it does not pass, you can try again free until {formatDate(vetting.retryUntil)}.
            </p>
          )}
        </div>
      )}

      {status === 'verifying' && state !== 'review' && (
        <div className="mt-4 flex items-start gap-3">
          <Clock className="mt-0.5 h-6 w-6 shrink-0 text-primary" />
          <p className="text-sm leading-relaxed text-neutral-600">{VETTING_COPY.waiting}</p>
        </div>
      )}
    </div>
  )
}
