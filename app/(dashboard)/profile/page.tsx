'use client'

import Link from 'next/link'
import { StoryManager } from '@/components/stories/StoryManager'
import { TouringPanel } from '@/components/profile/TouringPanel'
import { BoostPanel } from '@/components/profile/BoostPanel';
import { TravelRequirementsPanel } from '@/components/profile/TravelRequirementsPanel';
import { AvatarUploader, GalleryUploader } from '@/components/uploads/PhotoUploader';
import { useEffect, useState } from 'react'
import { createClient } from '@/lib/supabase/client'
import {
  Check,
  Plus,
  X,
  Loader2,
  MapPin,
  ShieldCheck,
  BadgeCheck,
  Camera,
  Tag,
  Sparkles,
  Image as ImageIcon,
  Eye,
  EyeOff,
  Zap,
} from '@/lib/icons'
import {
  SERVICE_CATALOG,
  SERVICE_CATEGORIES,
  MAX_CUSTOM_SERVICES,
  customServiceProblem,
  customServiceText,
  isCustomService,
  makeCustomServiceId,
} from '@/lib/services'
import { scanForLeaks, leakWarning } from '@/lib/moderation/contactCheck'
import { HelpSheet } from '@/components/safety/HelpSheet'
import { ngnForCoins } from '@/lib/utils/helpers'
import { HelpTip } from '@/components/ui/Tooltip'
import { MeetupsCard } from '@/components/meetups/MeetupsCard'
import { ClubEmotesManager } from '@/components/social/ClubEmotesManager'
import { VaultManager } from '@/components/social/VaultManager'
import { TierManager } from '@/components/social/TierManager'
import { MassMessageSender } from '@/components/social/MassMessageSender'
import { CLUB_COPY } from '@/lib/content/copy'
import { CLUB_BADGE_COLORS } from '@/lib/content/club'
import { TrustedContactsCard } from '@/components/meetups/TrustedContactsCard'
import { PageHeader } from '@/app/(dashboard)/_components/PageHeader'

import { useCities } from '@/lib/citiesLive'
import { coordsFor } from '@/lib/cities'
import { getSetting } from '@/lib/settings/platformSettings'
import { DEFAULT_VIBES, MAX_VIBES, customVibeProblem } from '@/lib/vibes'
import { LANGUAGE_OPTIONS, MAX_LANGUAGES } from '@/lib/languages'
import {
  SPEC_BODY_TYPES,
  SPEC_COMPLEXIONS,
  SPEC_HEIGHTS,
  SPEC_TAGS,
  MAX_SPEC_TAGS,
  cleanSpec,
  type SpecValues,
} from '@/lib/spec'

/** Screening questions companions ask again and again. One tap adds one to her list. */
const COMMON_QUESTIONS = [
  'What name should I call you?',
  'Hotel or apartment?',
  'When are you looking to meet?',
  'How long do you want to book for?',
  'Is this your first time booking?',
  'Anything you want me to know before we meet?',
] as const

interface ProviderForm {
  displayName: string
  avatarUrl: string
  city: string
  rateShortTime: string
  rateOvernight: string
  rateWeekend: string
  services: string[]
  vibes: string[]
  spec: SpecValues
  languages: string[]
  ratesNegotiable: boolean
  gender: string
  bio: string
  galleryUrls: string[]
  showOnMap: boolean
  isAvailable: boolean
  intakeQuestions: string[]
  subPriceCoins: string
  clubName: string
  clubBadgeColor: string
}

const EMPTY_FORM: ProviderForm = {
  displayName: '',
  avatarUrl: '',
  city: '',
  rateShortTime: '',
  rateOvernight: '',
  rateWeekend: '',
  services: [],
  vibes: [],
  spec: { complexion: null, bodyType: null, height: null, tags: [] },
  languages: [],
  ratesNegotiable: true,
  gender: '',
  bio: '',
  galleryUrls: [],
  showOnMap: true,
  isAvailable: true,
  intakeQuestions: ['', '', ''],
  subPriceCoins: '',
  clubName: '',
  clubBadgeColor: 'gold',
}

function parseRate(v: string): number | null {
  const n = parseInt(v.replace(/[^0-9]/g, ''), 10)
  return Number.isFinite(n) && n > 0 ? n : null
}

/** Fan club price: blank or 0 saves as null, which means fan club off. */
function parseSubPrice(v: string): number | null {
  const n = parseInt(v.replace(/[^0-9]/g, ''), 10)
  return Number.isFinite(n) && n > 0 ? n : null
}

export default function ProfilePage() {
  const { cities: CITIES, coordOverrides } = useCities()
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [bioWarning, setBioWarning] = useState('')
  const [intakeNote, setIntakeNote] = useState('')
  const [customServiceInput, setCustomServiceInput] = useState('')
  const [customServiceMsg, setCustomServiceMsg] = useState('')
  const [savedTick, setSavedTick] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [role, setRole] = useState<string>('client')
  const [userId, setUserId] = useState<string | null>(null)
  const [form, setForm] = useState<ProviderForm>(EMPTY_FORM)
  const [clubInitial, setClubInitial] = useState<{ name: string; color: string }>({
    name: '',
    color: 'gold',
  })
  // The photos as loaded, so a save can tell whether the primary
  // photo changed (a verified companion then owes an identity
  // recheck; see /api/profile/photo-changed).
  const [initialPhotos, setInitialPhotos] = useState<{ avatar: string; firstGallery: string }>({
    avatar: '',
    firstGallery: '',
  })
  // Client-only fields
  const [clientName, setClientName] = useState('')
  const [clientAvatar, setClientAvatar] = useState('')
  const [username, setUsername] = useState<string | null>(null)
  // Phase 1 Verification state for the card under the header:
  // the badge and validity date when verified, the Get verified
  // card when not. Read from the vetting status route.
  const [vetting, setVetting] = useState<{ state: string; validUntil: string | null } | null>(null)
  const supabase = createClient()

  useEffect(() => {
    let live = true
    fetch('/api/vetting/status')
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (live && data) {
          setVetting({
            state: data.state as string,
            validUntil: (data.validUntil as string | null) ?? null,
          })
        }
      })
      .catch(() => {})
    return () => {
      live = false
    }
  }, [])

  useEffect(() => {
    async function load() {
      const {
        data: { user },
      } = await supabase.auth.getUser()
      if (!user) {
        window.location.href = '/login'
        return
      }
      setUserId(user.id)

      const { data: profile } = await supabase
        .from('profiles')
        .select(
          'role, display_name, avatar_url, username, rate_short_time_ngn, rate_overnight_ngn, rate_weekend_ngn, services, vibes, spec_complexion, spec_body_type, spec_height, spec_tags, languages, rates_negotiable, gallery_urls, gender, bio, intake_questions, sub_price_coins, club_name, club_badge_color'
        )
        .eq('id', user.id)
        .maybeSingle()

      setUsername((profile as { username?: string | null } | null)?.username ?? null)
      const r = profile?.role ?? user.user_metadata?.role ?? 'client'
      setRole(r)

      if (r === 'model') {
        const { data: presence } = await supabase
          .from('provider_presence')
          .select('city, show_on_map, is_available')
          .eq('provider_id', user.id)
          .maybeSingle()

        setForm({
          displayName: profile?.display_name ?? '',
          avatarUrl: profile?.avatar_url ?? '',
          city: presence?.city ?? '',
          rateShortTime: profile?.rate_short_time_ngn?.toString() ?? '',
          rateOvernight: profile?.rate_overnight_ngn?.toString() ?? '',
          rateWeekend: profile?.rate_weekend_ngn?.toString() ?? '',
          services: profile?.services ?? [],
          vibes: (profile as { vibes?: string[] } | null)?.vibes ?? [],
          spec: cleanSpec({
            complexion: (profile as any)?.spec_complexion ?? null,
            bodyType: (profile as any)?.spec_body_type ?? null,
            height: (profile as any)?.spec_height ?? null,
            tags: (profile as any)?.spec_tags ?? [],
          }),
          languages: (profile as { languages?: string[] } | null)?.languages ?? [],
          ratesNegotiable: profile?.rates_negotiable ?? true,
    gender: profile?.gender ?? '',
    bio: profile?.bio ?? '',
          galleryUrls: profile?.gallery_urls ?? [],
          showOnMap: presence?.show_on_map ?? true,
          isAvailable: presence?.is_available ?? true,
          intakeQuestions: [0, 1, 2].map(
            (i) =>
              (Array.isArray((profile as any)?.intake_questions)
                ? (profile as any).intake_questions[i]
                : '') ?? ''
          ),
          subPriceCoins: (profile as any)?.sub_price_coins?.toString() ?? '',
          clubName: (profile as any)?.club_name ?? '',
          clubBadgeColor: (profile as any)?.club_badge_color ?? 'gold',
        })
        setClubInitial({
          name: (profile as any)?.club_name ?? '',
          color: (profile as any)?.club_badge_color ?? 'gold',
        })
        setInitialPhotos({
          avatar: profile?.avatar_url ?? '',
          firstGallery: (profile?.gallery_urls ?? [])[0] ?? '',
        })
      } else {
        setClientName(profile?.display_name ?? '')
        setClientAvatar(profile?.avatar_url ?? '')
      }

      setLoading(false)
    }
    load()
  }, [supabase])

  // ---- Completeness (provider) ----
  const checks = [
    { label: 'Display name', done: form.displayName.trim().length > 0 },
    { label: 'Profile photo', done: form.avatarUrl.trim().length > 0 },
    { label: 'City', done: form.city.length > 0 },
    {
      label: 'At least one rate',
      done:
        parseRate(form.rateShortTime) !== null ||
        parseRate(form.rateOvernight) !== null ||
        parseRate(form.rateWeekend) !== null,
    },
    { label: 'At least one service', done: form.services.length > 0 },
  ]
  const doneCount = checks.filter((c) => c.done).length
  const complete = doneCount === checks.length

  const toggleService = (id: string) =>
    setForm((f) => ({
      ...f,
      services: f.services.includes(id)
        ? f.services.filter((s) => s !== id)
        : [...f.services, id],
    }))

  // ---- Common screening questions: one tap fills the first free slot ----
  const questionAlreadyAdded = (q: string) =>
    form.intakeQuestions.some((x) => x.trim().toLowerCase() === q.toLowerCase())

  const addCommonQuestion = (q: string) => {
    if (questionAlreadyAdded(q)) {
      setIntakeNote('That question is already in your list.')
      return
    }
    const slot = form.intakeQuestions.findIndex((x) => !x.trim())
    if (slot === -1) {
      setIntakeNote('You already have 3 questions. Clear one above to add this instead.')
      return
    }
    setForm((f) => {
      const next = [...f.intakeQuestions]
      next[slot] = q
      return { ...f, intakeQuestions: next }
    })
    setIntakeNote('')
  }

  // ---- Admin presets: services and vibes maintained in Admin ----
  const [presetServices, setPresetServices] = useState<string[]>([])
  const [presetVibes, setPresetVibes] = useState<string[]>(DEFAULT_VIBES)
  useEffect(() => {
    let live = true
    ;(async () => {
      const [ps, pv] = await Promise.all([
        getSetting<unknown>('preset_services', []),
        getSetting<unknown>('preset_vibes', null),
      ])
      if (!live) return
      if (Array.isArray(ps)) setPresetServices(ps.filter((x): x is string => typeof x === 'string'))
      if (Array.isArray(pv) && pv.length > 0) setPresetVibes(pv.filter((x): x is string => typeof x === 'string'))
    })()
    return () => { live = false }
  }, [])
  const presetServiceIds = new Set(presetServices.map((label) => makeCustomServiceId(label)))

  // ---- Custom services: her own words, stored as "custom:<text>" ----
  const customEntries = form.services.filter((e) => isCustomService(e) && !presetServiceIds.has(e))

  const addCustomService = () => {
    const text = customServiceInput.trim()
    // Leak scan first: a custom service is companion free text shown on
    // public surfaces, so contact details never get in.
    if (text) {
      const scan = scanForLeaks(text)
      if (!scan.clean) {
        setCustomServiceMsg(leakWarning(scan.leaks))
        return
      }
    }
    const problem = customServiceProblem(text, form.services)
    if (problem) {
      setCustomServiceMsg(problem)
      return
    }
    setForm((f) => ({ ...f, services: [...f.services, makeCustomServiceId(text)] }))
    setCustomServiceInput('')
    setCustomServiceMsg('')
  }

  const removeCustomService = (entry: string) =>
    setForm((f) => ({ ...f, services: f.services.filter((s) => s !== entry) }))

  // ---- Vibes: preset tags or her own words, capped ----
  const [customVibeInput, setCustomVibeInput] = useState('')
  const [customVibeMsg, setCustomVibeMsg] = useState('')
  const toggleVibe = (v: string) => {
    setForm((f) => {
      if (f.vibes.includes(v)) return { ...f, vibes: f.vibes.filter((x) => x !== v) }
      if (f.vibes.length >= MAX_VIBES) return f
      return { ...f, vibes: [...f.vibes, v] }
    })
    setCustomVibeMsg('')
  }
  const addCustomVibe = () => {
    const text = customVibeInput.trim()
    if (!text) return
    const scan = scanForLeaks(text)
    if (!scan.clean) { setCustomVibeMsg(leakWarning(scan.leaks)); return }
    const problem = customVibeProblem(text)
    if (problem) { setCustomVibeMsg(problem); return }
    if (form.vibes.some((v) => v.toLowerCase() === text.toLowerCase())) {
      setCustomVibeMsg('That vibe is already on your list.')
      return
    }
    if (form.vibes.length >= MAX_VIBES) {
      setCustomVibeMsg(`You can show up to ${MAX_VIBES} vibes. Remove one first.`)
      return
    }
    setForm((f) => ({ ...f, vibes: [...f.vibes, text] }))
    setCustomVibeInput('')
    setCustomVibeMsg('')
  }

  const saveProvider = async () => {
    if (!userId) return
    // Leak scan: display names render on every card, pin, and chat. Scan both.
    const nameScan = scanForLeaks(form.displayName)
    if (!nameScan.clean) {
      setError(`Please remove ${leakWarning(nameScan.leaks).toLowerCase()} from your display name before saving.`)
      return
    }
    const scan = scanForLeaks(form.bio)
    if (!scan.clean) {
      setBioWarning(leakWarning(scan.leaks))
      setError('Please remove contact details from your bio before saving.')
      return
    }
    setBioWarning('')
    setSaving(true)
    setError(null)
    try {
      const [lat, lng] = coordsFor(form.city || 'Lagos', coordOverrides)
      const gallery = form.galleryUrls.filter(Boolean)

      const { error: pErr } = await supabase.from('profiles').upsert(
        {
          id: userId,
          role: 'model',
          display_name: form.displayName.trim() || null,
          avatar_url: form.avatarUrl.trim() || null,
          rate_short_time_ngn: parseRate(form.rateShortTime),
          rate_overnight_ngn: parseRate(form.rateOvernight),
          rate_weekend_ngn: parseRate(form.rateWeekend),
          services: form.services,
          vibes: form.vibes,
          spec_complexion: cleanSpec(form.spec).complexion,
          spec_body_type: cleanSpec(form.spec).bodyType,
          spec_height: cleanSpec(form.spec).height,
          spec_tags: cleanSpec(form.spec).tags,
          languages: form.languages,
          rates_negotiable: form.ratesNegotiable,
          gender: form.gender || null,
          bio: form.bio.trim() || null,
          gallery_urls: gallery,
          sub_price_coins: parseSubPrice(form.subPriceCoins),
          intake_questions: form.intakeQuestions
            .map((q) => q.trim().slice(0, 120))
            .filter(Boolean)
            .slice(0, 3),
        },
        { onConflict: 'id' }
      )
      if (pErr) throw pErr

      const { error: prErr } = await supabase.from('provider_presence').upsert(
        {
          provider_id: userId,
          city: form.city || 'Lagos',
          area_lat: lat,
          area_lng: lng,
          show_on_map: form.showOnMap,
          is_available: form.isAvailable,
          updated_at: new Date().toISOString(),
        },
        { onConflict: 'provider_id' }
      )
      if (prErr) throw prErr

      // Club name and badge colour save through their own scanned
      // route (Phase 3): the name runs through the leak scan on
      // the server, so a refusal comes back as a plain error here.
      if (
        form.clubName.trim() !== clubInitial.name ||
        form.clubBadgeColor !== clubInitial.color
      ) {
        const clubRes = await fetch('/api/clubs/settings', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            club_name: form.clubName,
            badge_color: form.clubBadgeColor,
          }),
        })
        if (!clubRes.ok) {
          const j = await clubRes.json().catch(() => ({}))
          setError(j.error || 'Could not save your club name. Please try again.')
          return
        }
        setClubInitial({ name: form.clubName.trim(), color: form.clubBadgeColor })
      }

      // A new primary photo on a verified profile asks for a quick
      // identity recheck. The server decides whether she is
      // verified; this ping is fire and forget either way.
      const savedAvatar = form.avatarUrl.trim()
      const savedFirstGallery = gallery[0] ?? ''
      if (savedAvatar !== initialPhotos.avatar || savedFirstGallery !== initialPhotos.firstGallery) {
        setInitialPhotos({ avatar: savedAvatar, firstGallery: savedFirstGallery })
        void fetch('/api/profile/photo-changed', { method: 'POST' }).catch(() => {})
      }

      setSavedTick(true)
      setTimeout(() => setSavedTick(false), 2500)
    } catch (e: any) {
      setError('Something went wrong saving your profile. Please try again.')
    } finally {
      setSaving(false)
    }
  }

  const saveClient = async () => {
    if (!userId) return
    // Leak scan: your name is visible to companions, keep contact details off it.
    const nameScan = scanForLeaks(clientName)
    if (!nameScan.clean) {
      setError(`Please remove ${leakWarning(nameScan.leaks).toLowerCase()} from your display name before saving.`)
      return
    }
    setSaving(true)
    setError(null)
    try {
      const { error: pErr } = await supabase.from('profiles').upsert(
        {
          id: userId,
          display_name: clientName.trim() || null,
          avatar_url: clientAvatar.trim() || null,
        },
        { onConflict: 'id' }
      )
      if (pErr) throw pErr
      setSavedTick(true)
      setTimeout(() => setSavedTick(false), 2500)
    } catch (e: any) {
      setError('Something went wrong saving your profile. Please try again.')
    } finally {
      setSaving(false)
    }
  }

  if (loading) {
    return (
      <div className="flex min-h-[60vh] items-center justify-center">
        <div className="text-center">
          <div className="inline-block h-8 w-8 animate-spin rounded-full border-2 border-[#AC244D] border-t-transparent"></div>
          <p className="mt-3 text-sm font-medium text-neutral-500 font-sans">Loading your profile...</p>
        </div>
      </div>
    )
  }

  const inputCls =
    'w-full rounded-2xl border border-neutral-200 bg-white px-4 py-2.5 text-base text-neutral-900 placeholder:text-neutral-400 focus:border-[#AC244D] focus:outline-none focus:ring-2 focus:ring-[#AC244D]/15 md:text-sm'
  const labelCls = 'mb-1.5 block text-sm font-medium text-neutral-700'

  return (
    <div className="mx-auto max-w-3xl space-y-6 font-sans animate-rise-in">
      {/* Header */}
      <PageHeader
        eyebrow={role === 'model' ? 'Companion Listing' : 'Account'}
        title={role === 'model' ? 'My Public Profile' : 'My Profile'}
        subtitle={
          role === 'model'
            ? 'This is what guests see on the map and in your profile sheet.'
            : 'Your personal details.'
        }
      />

      {error && (
        <div className="rounded-2xl border border-red-200 bg-red-50 p-4 text-sm text-red-700">{error}</div>
      )}

      {/* Verification (Phase 1): the badge and validity date when
          verified, a standalone Get verified card when not. */}
      {vetting && vetting.state === 'already_verified' ? (
        <div className="card-luxe flex items-start gap-3 p-6">
          <BadgeCheck className="mt-0.5 h-6 w-6 shrink-0 text-[#AC244D]" />
          <div>
            <div className="flex items-center gap-2">
              <h2 className="font-display text-lg font-semibold tracking-tight text-charcoal">Verified</h2>
              <HelpTip text="Your government ID check passed. While your Verification is valid, meetup requests are free, and declining one never affects your Verification." />
            </div>
            <p className="mt-1 text-sm text-neutral-500">
              Verified until{' '}
              {vetting.validUntil
                ? new Date(vetting.validUntil).toLocaleDateString('en-NG', {
                    day: 'numeric',
                    month: 'long',
                    year: 'numeric',
                  })
                : ''}
              . Your badge shows on your profile.
            </p>
          </div>
        </div>
      ) : (
        <div className="card-luxe p-6">
          <div className="flex items-center gap-2">
            <h2 className="font-display text-lg font-semibold tracking-tight text-charcoal">Get verified</h2>
            <HelpTip text="This pays for your own government ID check. You pick your NIN, BVN or driver's licence. It is not a fee for any person or any meeting. While it is valid, requests are free." />
          </div>
          <p className="mt-1 text-sm text-neutral-500">
            One government ID check, valid for 12 months. Meetups are only between verified members.
          </p>
          <Link
            href="/verification"
            className="btn-luxe mt-4 inline-flex min-h-[44px] items-center justify-center px-6 py-2.5 text-sm"
          >
            Get verified
          </Link>
        </div>
      )}

      {/* Meetups (Phase 2): the member's own consent settings.
          Off by default; the card stays reachable while meetups
          are not launched yet so the flow can be set up early. */}
      <MeetupsCard />

      {/* Trusted contacts (Phase 3): who receives this member's
          meetup plans and safety alerts. */}
      <TrustedContactsCard />

      {role === 'model' ? (
        <>
          {/* ---- Completeness checklist ---- */}
          <div className="card-luxe p-6">
            <div className="mb-3 flex items-center justify-between">
              <h2 className="font-display text-lg font-semibold tracking-tight text-charcoal">Profile completeness</h2>
              <span className="text-sm font-semibold text-[#AC244D]">
                {doneCount}/5
              </span>
            </div>
            <div className="mb-4 h-2 overflow-hidden rounded-full bg-neutral-100">
              <div
                className="h-full rounded-full bg-gradient-to-r from-[#C22A57] to-[#AC244D] transition-all"
                style={{ width: `${(doneCount / 5) * 100}%` }}
              />
            </div>
            <ul className="space-y-2">
              {checks.map((c) => (
                <li key={c.label} className="flex items-center gap-3 text-sm">
                  <span
                    className={`flex h-5 w-5 items-center justify-center rounded-full ${
                      c.done ? 'bg-emerald-100 text-emerald-700' : 'bg-neutral-100 text-neutral-400'
                    }`}
                  >
                    {c.done ? <Check className="h-3 w-3" /> : <X className="h-3 w-3" />}
                  </span>
                  <span className={c.done ? 'text-neutral-700' : 'text-neutral-400'}>{c.label}</span>
                </li>
              ))}
            </ul>
            {!complete ? (
              <p className="mt-4 rounded-xl bg-amber-50 p-3 text-xs text-amber-800">
                Your profile stays hidden from discovery until all five are done. Finish the missing
                pieces and you appear on the map automatically.
              </p>
            ) : (
              <p className="mt-4 rounded-xl bg-emerald-50 p-3 text-xs font-medium text-emerald-800">
                Your profile is complete and visible in discovery.
              </p>
            )}
          </div>

          {/* ---- Basics ---- */}
          <div className="card-luxe p-6">
            <h2 className="mb-4 flex items-center gap-2 font-display text-lg font-semibold tracking-tight text-charcoal">
              <Camera className="h-4 w-4 text-[#AC244D]" /> Basics
            </h2>
            <div className="space-y-4">
              <div>
                <label className={labelCls}>Display name</label>
                <input
                  className={inputCls}
                  value={form.displayName}
                  onChange={(e) => setForm({ ...form, displayName: e.target.value })}
                  placeholder="e.g. Adaeze"
                />
                {username && (
                  <p className="mt-1.5 text-xs font-medium text-neutral-400">@{username}</p>
                )}
              </div>
              <div>
                <label className={labelCls}>Bio</label>
                <textarea
                  className={`${inputCls} min-h-[96px]`}
                  value={form.bio}
                  onChange={(e) => {
                    const v = e.target.value
                    setForm({ ...form, bio: v })
                    const scan = scanForLeaks(v)
                    setBioWarning(scan.clean ? '' : leakWarning(scan.leaks))
                  }}
                  placeholder="Tell clients about yourself, your vibe, what to expect..."
                  maxLength={500}
                />
                <p className="mt-1 text-xs text-neutral-400">{form.bio.length}/500 · No phone numbers or social handles. Members reach you through Intima.</p>
                {bioWarning && (
                  <p className="mt-2 rounded-2xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
                    {bioWarning}
                  </p>
                )}
              </div>
              <div>
                <label className={labelCls}>Gender</label>
                <select
                  className={inputCls}
                  value={form.gender}
                  onChange={(e) => setForm({ ...form, gender: e.target.value })}
                >
                  <option value="">Not set</option>
                  <option value="female">Woman</option>
                  <option value="male">Man</option>
                </select>
                <p className="mt-1 text-xs text-neutral-400">How the app refers to you, for example in live streams when you step away. Leave it unset and it uses your name instead.</p>
              </div>
              <div>
                <label className={labelCls}>Profile photo</label>
                <div className="mt-1 max-w-[220px]">
                  <AvatarUploader
                    userId={userId}
                    value={form.avatarUrl}
                    onChange={(url) => setForm({ ...form, avatarUrl: url })}
                  />
                </div>
              </div>
              <div>
                <label className={labelCls}>
                  <span className="inline-flex items-center gap-1">
                    <MapPin className="h-3.5 w-3.5 text-[#AC244D]" /> City
                  </span>
                </label>
                <select
                  className={inputCls}
                  value={form.city}
                  onChange={(e) => setForm({ ...form, city: e.target.value })}
                >
                  <option value="">Select a city</option>
                  {CITIES.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
                <p className="mt-1.5 flex items-start gap-1.5 text-xs text-neutral-500">
                  <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#AC244D]" />
                  Area location only, never an exact address. Your pin is placed at a
                  jittered area point within the city.
                </p>
              </div>
            </div>
          </div>


          <StoryManager />

          {/* ---- Rates ---- */}
          <div className="card-luxe p-6">
            <h2 className="mb-4 flex items-center gap-2 font-display text-lg font-semibold tracking-tight text-charcoal">
              <Tag className="h-4 w-4 text-[#AC244D]" /> Rates (₦)
            </h2>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
              <div>
                <label className={labelCls}>Short time</label>
                <input
                  className={inputCls}
                  inputMode="numeric"
                  value={form.rateShortTime}
                  onChange={(e) => setForm({ ...form, rateShortTime: e.target.value })}
                  placeholder="e.g. 50000"
                />
              </div>
              <div>
                <label className={labelCls}>Overnight</label>
                <input
                  className={inputCls}
                  inputMode="numeric"
                  value={form.rateOvernight}
                  onChange={(e) => setForm({ ...form, rateOvernight: e.target.value })}
                  placeholder="e.g. 150000"
                />
              </div>
              <div>
                <label className={labelCls}>Weekend</label>
                <input
                  className={inputCls}
                  inputMode="numeric"
                  value={form.rateWeekend}
                  onChange={(e) => setForm({ ...form, rateWeekend: e.target.value })}
                  placeholder="e.g. 400000"
                />
              </div>
            </div>
            <div className="mt-4 flex items-center justify-between rounded-2xl border border-neutral-200/80 bg-cream px-4 py-3">
              <span className="text-sm font-medium text-neutral-700">
                My rates are negotiable
                <span className="block text-xs font-normal text-neutral-500">
                  Clients can propose their own rate, like inDrive
                </span>
              </span>
              <button
                type="button"
                role="switch"
                aria-label="My rates are negotiable"
                aria-checked={form.ratesNegotiable}
                onClick={() => setForm({ ...form, ratesNegotiable: !form.ratesNegotiable })}
                className={`relative h-6 w-11 shrink-0 rounded-full transition-colors ${
                  form.ratesNegotiable ? 'bg-[#AC244D]' : 'bg-neutral-300'
                }`}
              >
                <span
                  className={`absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition-all ${
                    form.ratesNegotiable ? 'left-[22px]' : 'left-0.5'
                  }`}
                />
              </button>
            </div>
          </div>

          {/* ---- Fan club ---- */}
          <div className="card-luxe p-6">
            <h2 className="mb-4 flex items-center gap-2 font-display text-lg font-semibold tracking-tight text-charcoal">
              <Sparkles className="h-4 w-4 text-[#C9A84C]" /> Fan club
            </h2>
            <div>
              <label className={labelCls}>Monthly price in coins</label>
              <input
                className={inputCls}
                inputMode="numeric"
                value={form.subPriceCoins}
                onChange={(e) => setForm({ ...form, subPriceCoins: e.target.value })}
                placeholder="e.g. 500. Blank or 0 turns your fan club off"
              />
              <p className="mt-1.5 text-xs text-neutral-500">
                Fans pay this many coins per month. You receive your share after the platform cut.
                Leave it blank or 0 to turn your fan club off.
                {Number(form.subPriceCoins) > 0 && (
                  <span className="block">That is {ngnForCoins(Number(form.subPriceCoins))} a month in naira.</span>
                )}
              </p>
            </div>
            <div className="mt-5">
              <label className={`${labelCls} flex items-center gap-1`}>
                {CLUB_COPY.clubNameLabel}
                <HelpTip text={CLUB_COPY.clubNameHint} />
              </label>
              <input
                className={inputCls}
                value={form.clubName}
                onChange={(e) => setForm({ ...form, clubName: e.target.value })}
                placeholder={CLUB_COPY.clubNamePlaceholder}
                maxLength={24}
              />
            </div>
            <div className="mt-4">
              <p className={`${labelCls} flex items-center gap-1`}>
                {CLUB_COPY.clubColourLabel}
                <HelpTip text={CLUB_COPY.clubColourHint} />
              </p>
              <div className="mt-1.5 flex flex-wrap gap-2">
                {CLUB_BADGE_COLORS.map((c) => {
                  const active = form.clubBadgeColor === c.key
                  return (
                    <button
                      key={c.key}
                      type="button"
                      onClick={() => setForm({ ...form, clubBadgeColor: c.key })}
                      aria-pressed={active}
                      className={`inline-flex min-h-[44px] items-center gap-2 rounded-full border px-3.5 py-1.5 text-sm font-medium transition-all active:scale-95 ${
                        active ? 'border-charcoal ring-2 ring-charcoal/60' : 'border-cream-dark'
                      }`}
                    >
                      <span
                        className="inline-block h-3.5 w-3.5 rounded-full"
                        style={{ backgroundColor: c.hex }}
                        aria-hidden
                      />
                      {c.label}
                    </button>
                  )
                })}
              </div>
            </div>
            <ClubEmotesManager />
            <VaultManager />
            {userId && <TierManager providerId={userId} />}
            {userId && <MassMessageSender providerId={userId} />}
          </div>

          {/* ---- Services ---- */}
          <div className="card-luxe p-6">
            <h2 className="mb-1 flex items-center gap-2 font-display text-lg font-semibold tracking-tight text-charcoal">
              <Sparkles className="h-4 w-4 text-[#AC244D]" /> Services offered
            </h2>
            <p className="mb-4 text-xs text-neutral-500">
              Only select what you actually offer. Call buttons on your profile follow this list.
            </p>
            {SERVICE_CATEGORIES.map((cat) => (
              <div key={cat} className="mb-4 last:mb-0">
                <p className="mb-2 text-xs font-semibold uppercase tracking-wider text-neutral-400">
                  {cat}
                </p>
                <div className="flex flex-wrap gap-2">
                  {SERVICE_CATALOG.filter((s) => s.category === cat).map((s) => {
                    const active = form.services.includes(s.id)
                    return (
                      <button
                        key={s.id}
                        type="button"
                        onClick={() => toggleService(s.id)}
                        className={`inline-flex min-h-[44px] items-center rounded-full border px-3.5 py-1.5 text-sm font-medium transition-all active:scale-95 ${
                          active
                            ? 'border-[#AC244D] bg-[#AC244D] text-white'
                            : 'border-neutral-200 bg-white text-neutral-600 hover:border-neutral-300'
                        }`}
                      >
                        {s.label}
                      </button>
                    )
                  })}
                </div>
              </div>
            ))}
            <div className="mt-5 border-t border-neutral-100 pt-4">
              <p className="mb-1 text-xs font-semibold uppercase tracking-wider text-neutral-400">
                Your own services
              </p>
              <p className="mb-3 text-xs text-neutral-500">
                Offer something that is not on the list? Add it here in your own words. It shows
                on your profile exactly as typed.
              </p>
              {customEntries.length > 0 && (
                <div className="mb-3 flex flex-wrap gap-2">
                  {customEntries.map((entry) => (
                    <button
                      key={entry}
                      type="button"
                      onClick={() => removeCustomService(entry)}
                      aria-label={`Remove ${customServiceText(entry)}`}
                      className="inline-flex min-h-[44px] items-center gap-1.5 rounded-full border border-[#C9A84C] bg-[#C9A84C]/10 px-3.5 py-1.5 text-sm font-medium text-neutral-800 transition-all active:scale-95"
                    >
                      {customServiceText(entry)}
                      <X className="h-3.5 w-3.5 text-neutral-500" />
                    </button>
                  ))}
                </div>
              )}
              <div className="flex gap-2">
                <div className="flex-1">
                  <input
                    className={inputCls}
                    value={customServiceInput}
                    onChange={(e) => setCustomServiceInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault()
                        addCustomService()
                      }
                    }}
                    placeholder="e.g. Piano serenade"
                    aria-label="Add your own service"
                  />
                </div>
                <button
                  type="button"
                  onClick={addCustomService}
                  className="btn-luxe min-h-[44px] shrink-0 gap-1.5 px-4 text-sm"
                >
                  <Plus className="h-4 w-4" /> Add
                </button>
              </div>
              <p className="mt-1.5 text-xs text-neutral-400">
                {customEntries.length} of {MAX_CUSTOM_SERVICES} added. Never add phone numbers or
                social handles. Members reach you through Intima.
              </p>
              {customServiceMsg && (
                <p className="mt-2 rounded-2xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
                  {customServiceMsg}
                </p>
              )}
            </div>
            {presetServices.length > 0 && (
              <div className="mt-5 border-t border-neutral-100 pt-4">
                <p className="mb-2 text-xs font-semibold uppercase tracking-wider text-neutral-400">
                  More options
                </p>
                <div className="flex flex-wrap gap-2">
                  {presetServices.map((label) => {
                    const id = makeCustomServiceId(label)
                    const active = form.services.includes(id)
                    return (
                      <button
                        key={label}
                        type="button"
                        onClick={() => toggleService(id)}
                        className={`inline-flex min-h-[44px] items-center rounded-full border px-3.5 py-1.5 text-sm font-medium transition-all active:scale-95 ${
                          active
                            ? 'border-[#AC244D] bg-[#AC244D] text-white'
                            : 'border-neutral-200 bg-white text-neutral-600 hover:border-neutral-300'
                        }`}
                      >
                        {label}
                      </button>
                    )
                  })}
                </div>
              </div>
            )}
            <div className="mt-5 border-t border-neutral-100 pt-4">
              <p className="mb-1 text-xs font-semibold uppercase tracking-wider text-neutral-400">
                Languages you speak
              </p>
              <p className="mb-3 text-xs text-neutral-500">
                They show on your profile, so clients know how you will chat.
              </p>
              <div className="flex flex-wrap gap-2">
                {LANGUAGE_OPTIONS.map((lang) => {
                  const on = form.languages.includes(lang)
                  return (
                    <button
                      key={lang}
                      type="button"
                      onClick={() => setForm({
                        ...form,
                        languages: on
                          ? form.languages.filter((x) => x !== lang)
                          : (form.languages.length >= MAX_LANGUAGES ? form.languages : [...form.languages, lang]),
                      })}
                      className={`inline-flex min-h-[44px] items-center rounded-full px-3 py-1.5 text-[13px] font-medium transition-all active:scale-95 ${on ? 'bg-primary text-white' : 'bg-cream text-neutral-600 ring-1 ring-black/[0.06]'}`}
                    >
                      {lang}
                    </button>
                  )
                })}
              </div>
            </div>
            <div className="mt-5 border-t border-neutral-100 pt-4">
              <p className="mb-1 text-xs font-semibold uppercase tracking-wider text-neutral-400">
                Your vibes
              </p>
              <p className="mb-3 text-xs text-neutral-500">
                Pick the tags that sound like you. They show as gold chips on your profile and in
                your map card.
              </p>
              <div className="flex flex-wrap gap-2">
                {presetVibes.map((v) => {
                  const active = form.vibes.includes(v)
                  return (
                    <button
                      key={v}
                      type="button"
                      onClick={() => toggleVibe(v)}
                      className={`inline-flex min-h-[44px] items-center rounded-full border px-3.5 py-1.5 text-sm font-medium transition-all active:scale-95 ${
                        active
                          ? 'border-[#C9A84C] bg-[#C9A84C] text-charcoal'
                          : 'border-neutral-200 bg-white text-neutral-600 hover:border-neutral-300'
                      }`}
                    >
                      {v}
                    </button>
                  )
                })}
              </div>
              {form.vibes.filter((v) => !presetVibes.includes(v)).length > 0 && (
                <div className="mt-2 flex flex-wrap gap-2">
                  {form.vibes.filter((v) => !presetVibes.includes(v)).map((v) => (
                    <button
                      key={v}
                      type="button"
                      onClick={() => toggleVibe(v)}
                      aria-label={`Remove ${v}`}
                      className="inline-flex min-h-[44px] items-center gap-1.5 rounded-full border border-[#C9A84C] bg-[#C9A84C]/10 px-3.5 py-1.5 text-sm font-medium text-neutral-800 transition-all active:scale-95"
                    >
                      {v}
                      <X className="h-3.5 w-3.5 text-neutral-500" />
                    </button>
                  ))}
                </div>
              )}
              <div className="mt-3 flex gap-2">
                <div className="flex-1">
                  <input
                    className={inputCls}
                    value={customVibeInput}
                    onChange={(e) => setCustomVibeInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault()
                        addCustomVibe()
                      }
                    }}
                    placeholder="Or add your own vibe"
                    aria-label="Add your own vibe"
                  />
                </div>
                <button
                  type="button"
                  onClick={addCustomVibe}
                  className="btn-luxe min-h-[44px] shrink-0 gap-1.5 px-4 text-sm"
                >
                  <Plus className="h-4 w-4" /> Add
                </button>
              </div>
              <p className="mt-1.5 text-xs text-neutral-400">
                {form.vibes.length} of {MAX_VIBES} vibes. Never add phone numbers or social
                handles. Members reach you through Intima.
              </p>
              {customVibeMsg && (
                <p className="mt-2 rounded-2xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
                  {customVibeMsg}
                </p>
              )}
            </div>
          </div>

          {/* ---- Your spec ---- */}
          <div className="card-luxe p-6">
            <h2 className="mb-1 flex items-center gap-2 font-display text-lg font-semibold tracking-tight text-charcoal">
              Your spec
              <HelpTip text="Clients can filter companions by spec, the same way they would describe what they want. Set yours honestly: the clients who find you will be the ones looking for your look. Anything can stay blank." />
            </h2>
            <p className="mb-4 text-xs text-neutral-500">
              The look clients search for. It shows on your profile and powers the spec filter on
              the map.
            </p>
            {(
              [
                { key: 'complexion', label: 'Complexion', options: SPEC_COMPLEXIONS },
                { key: 'bodyType', label: 'Body type', options: SPEC_BODY_TYPES },
                { key: 'height', label: 'Height', options: SPEC_HEIGHTS },
              ] as const
            ).map(({ key, label, options }) => (
              <div key={key} className="mb-4">
                <p className="mb-1.5 text-xs font-semibold uppercase tracking-wider text-neutral-400">
                  {label}
                </p>
                <div className="flex flex-wrap gap-2">
                  {options.map((o) => {
                    const active = form.spec[key] === o.id
                    return (
                      <button
                        key={o.id}
                        type="button"
                        aria-pressed={active}
                        onClick={() =>
                          setForm((f) => ({
                            ...f,
                            spec: { ...f.spec, [key]: active ? null : o.id },
                          }))
                        }
                        className={`inline-flex min-h-[44px] items-center rounded-full border px-3.5 py-1.5 text-sm font-medium transition-all active:scale-95 ${
                          active
                            ? 'border-[#AC244D] bg-[#AC244D] text-white'
                            : 'border-neutral-200 bg-white text-neutral-600 hover:border-neutral-300'
                        }`}
                      >
                        {o.label}
                      </button>
                    )
                  })}
                </div>
              </div>
            ))}
            <div>
              <p className="mb-1.5 text-xs font-semibold uppercase tracking-wider text-neutral-400">
                Figure, up to {MAX_SPEC_TAGS}
              </p>
              <div className="flex flex-wrap gap-2">
                {SPEC_TAGS.map((o) => {
                  const active = form.spec.tags.includes(o.id)
                  return (
                    <button
                      key={o.id}
                      type="button"
                      aria-pressed={active}
                      onClick={() =>
                        setForm((f) => ({
                          ...f,
                          spec: {
                            ...f.spec,
                            tags: active
                              ? f.spec.tags.filter((t) => t !== o.id)
                              : f.spec.tags.length >= MAX_SPEC_TAGS
                                ? f.spec.tags
                                : [...f.spec.tags, o.id],
                          },
                        }))
                      }
                      className={`inline-flex min-h-[44px] items-center rounded-full border px-3.5 py-1.5 text-sm font-medium transition-all active:scale-95 ${
                        active
                          ? 'border-[#AC244D] bg-[#AC244D] text-white'
                          : 'border-neutral-200 bg-white text-neutral-600 hover:border-neutral-300'
                      }`}
                    >
                      {o.label}
                    </button>
                  )
                })}
              </div>
            </div>
          </div>

          {/* ---- Screening questions ---- */}
          <div className="card-luxe p-6">
            <h2 className="mb-1 flex items-center gap-2 font-display text-lg font-semibold tracking-tight text-charcoal">
              <ShieldCheck className="h-4 w-4 text-[#AC244D]" /> Questions for new clients
              <HelpTip text="Clients answer these questions before your chat opens, so you can screen who reaches you. You can set up to 3 questions. Keep them simple and never ask for contact details." />
            </h2>
            <p className="mb-4 text-xs text-neutral-500">
              Ask up to 3 short questions. Clients answer when they request a connection.
            </p>
            <div className="space-y-3">
              {[0, 1, 2].map((i) => (
                <div key={i}>
                  <label className={labelCls}>Question {i + 1}{i > 0 ? ' (optional)' : ''}</label>
                  <input
                    className={inputCls}
                    value={form.intakeQuestions[i] ?? ''}
                    maxLength={120}
                    onChange={(e) =>
                      setForm((f) => {
                        const next = [...f.intakeQuestions]
                        next[i] = e.target.value
                        return { ...f, intakeQuestions: next }
                      })
                    }
                    placeholder={
                      i === 0
                        ? 'e.g. What are you looking for?'
                        : i === 1
                          ? 'e.g. When would you like to meet?'
                          : 'e.g. Anything I should know first?'
                    }
                  />
                </div>
              ))}
            </div>
            <div className="mt-5">
              <p className={labelCls}>Common questions</p>
              <p className="mb-2.5 text-xs text-neutral-500">
                The questions companions ask most. Tap one to add it to your list. You can still
                edit the wording above.
              </p>
              <div className="flex flex-wrap gap-2">
                {COMMON_QUESTIONS.map((q) => {
                  const added = questionAlreadyAdded(q)
                  return (
                    <button
                      key={q}
                      type="button"
                      disabled={added}
                      onClick={() => addCommonQuestion(q)}
                      aria-pressed={added}
                      className={`inline-flex min-h-[44px] items-center gap-1.5 rounded-full border px-3.5 py-1.5 text-sm font-medium transition-all ${
                        added
                          ? 'border-[#AC244D]/30 bg-[#AC244D]/[0.07] text-[#8F1D40]'
                          : 'border-neutral-200 bg-white text-neutral-600 hover:border-neutral-300 active:scale-95'
                      }`}
                    >
                      {added && <Check className="h-3.5 w-3.5" />}
                      {q}
                    </button>
                  )
                })}
              </div>
              {intakeNote && (
                <p className="mt-3 rounded-xl bg-amber-50 p-3 text-xs text-amber-800">
                  {intakeNote}
                </p>
              )}
            </div>
            <p className="mt-3 text-xs text-neutral-400">
              Screening only. Answers stay inside Intima and are checked for contact details before they reach you.
            </p>
          </div>

          {/* ---- Gallery ---- */}
          <div className="card-luxe p-6">
            <h2 className="mb-1 flex items-center gap-2 font-display text-lg font-semibold tracking-tight text-charcoal">
              <ImageIcon className="h-4 w-4 text-[#AC244D]" /> Gallery photos
            </h2>
            <p className="mb-3 text-xs text-neutral-500">
              Add photos straight from your phone. Your profile photo is the cover; these are the rest.
            </p>
            <GalleryUploader
              userId={userId}
              value={form.galleryUrls}
              onChange={(urls) => setForm({ ...form, galleryUrls: urls })}
            />
          </div>

          {/* ---- Visibility ---- */}
          <div className="card-luxe p-6">
            <h2 className="mb-4 flex items-center gap-2 font-display text-lg font-semibold tracking-tight text-charcoal">
              <Zap className="h-4 w-4 text-[#AC244D]" /> Visibility
            </h2>
            <div className="space-y-3">
              <div className="flex items-center justify-between rounded-2xl border border-neutral-200/80 bg-cream px-4 py-3">
                <span className="flex items-center gap-2 text-sm font-medium text-neutral-700">
                  {form.showOnMap ? (
                    <Eye aria-hidden className="h-4 w-4 text-emerald-600" />
                  ) : (
                    <EyeOff aria-hidden className="h-4 w-4 text-neutral-400" />
                  )}
                  Show me on the map
                  <span className="block text-xs font-normal text-neutral-500">
                    Turning this off hides you from discovery entirely
                  </span>
                </span>
                <button
                  type="button"
                  role="switch"
                  aria-label="Show me on the map"
                  aria-checked={form.showOnMap}
                  onClick={() => setForm({ ...form, showOnMap: !form.showOnMap })}
                  className={`relative h-6 w-11 shrink-0 rounded-full transition-colors ${
                    form.showOnMap ? 'bg-[#AC244D]' : 'bg-neutral-300'
                  }`}
                >
                  <span
                    className={`absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition-all ${
                      form.showOnMap ? 'left-[22px]' : 'left-0.5'
                    }`}
                  />
                </button>
              </div>
              <div className="flex items-center justify-between rounded-2xl border border-neutral-200/80 bg-cream px-4 py-3">
                <span className="text-sm font-medium text-neutral-700">
                  Available now
                  <span className="block text-xs font-normal text-neutral-500">
                    Green dot on your pin and profile
                  </span>
                </span>
                <button
                  type="button"
                  role="switch"
                  aria-label="Available now"
                  aria-checked={form.isAvailable}
                  onClick={() => setForm({ ...form, isAvailable: !form.isAvailable })}
                  className={`relative h-6 w-11 shrink-0 rounded-full transition-colors ${
                    form.isAvailable ? 'bg-emerald-500' : 'bg-neutral-300'
                  }`}
                >
                  <span
                    className={`absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition-all ${
                      form.isAvailable ? 'left-[22px]' : 'left-0.5'
                    }`}
                  />
                </button>
              </div>
            </div>
          </div>

          <TouringPanel />

          <TravelRequirementsPanel />

          <BoostPanel />

          {/* Save */}
          <button
            onClick={saveProvider}
            disabled={saving}
            className="btn-luxe min-h-[44px] w-full py-3.5 text-sm"
          >
            {saving ? (
              <span className="inline-flex items-center gap-2">
                <Loader2 className="h-4 w-4 animate-spin" /> Saving...
              </span>
            ) : savedTick ? (
              <span className="inline-flex items-center gap-2">
                <Check className="h-4 w-4" /> Saved
              </span>
            ) : (
              'Save profile'
            )}
          </button>

          {/* Private help: a quiet line at the very bottom. Only
              she and the support team ever see what it opens. */}
          <div className="border-t border-neutral-200/70 pt-3">
            <HelpSheet />
          </div>
        </>
      ) : (
        /* ================= CLIENT VIEW ================= */
        <div className="card-luxe p-6">
          <div className="space-y-4">
            <div>
              <label className={labelCls}>Display name</label>
              <input
                className={inputCls}
                value={clientName}
                onChange={(e) => setClientName(e.target.value)}
                placeholder="What should companions call you?"
              />
              {username && (
                <p className="mt-1.5 text-xs font-medium text-neutral-400">@{username}</p>
              )}
            </div>
            <div>
              <label className={labelCls}>Your photo</label>
              <div className="mt-1 max-w-[220px]">
                <AvatarUploader userId={userId} value={clientAvatar} onChange={setClientAvatar} />
              </div>
            </div>
            <button
              onClick={saveClient}
              disabled={saving}
              className="btn-luxe min-h-[44px] w-full py-3 text-sm"
            >
              {saving ? (
                <span className="inline-flex items-center gap-2">
                  <Loader2 className="h-4 w-4 animate-spin" /> Saving...
                </span>
              ) : savedTick ? (
                <span className="inline-flex items-center gap-2">
                  <Check className="h-4 w-4" /> Saved
                </span>
              ) : (
                'Save profile'
              )}
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
