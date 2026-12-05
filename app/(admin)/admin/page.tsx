'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { createClient } from '@/lib/supabase/client'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/Card'
import { Button } from '@/components/ui/Button'
import { Users, UserCheck, Video, Star } from '@/lib/icons'
import { formatCompactCount } from '@/lib/utils/helpers'

export default function AdminPage() {
  const [activity, setActivity] = useState<any[]>([])
  const [stats, setStats] = useState({
    totalUsers: 0,
    totalModels: 0,
    pendingVerifications: 0,
    totalReviews: 0,
  })
  const [loading, setLoading] = useState(true)
  const supabase = createClient()

  useEffect(() => {
    async function fetchStats() {
      try {
        const { count: usersCount } = await supabase
          .from('profiles')
          .select('*', { count: 'exact', head: true })

        const { count: modelsCount } = await supabase
          .from('profiles')
          .select('*', { count: 'exact', head: true })
          .eq('role', 'model')

        const { count: pendingCount } = await supabase
          .from('verifications')
          .select('*', { count: 'exact', head: true })
          .eq('status', 'pending')

        const { count: reviewsCount } = await supabase
          .from('reviews')
          .select('*', { count: 'exact', head: true })

        const { data: recent } = await supabase
          .from('admin_audit_logs')
          .select('id, action, details, created_at')
          .order('created_at', { ascending: false })
          .limit(8)
        setActivity(recent ?? [])

        setStats({
          totalUsers: usersCount || 0,
          totalModels: modelsCount || 0,
          pendingVerifications: pendingCount || 0,
          totalReviews: reviewsCount || 0,
        })
      } catch (error) {
        console.error('Error fetching stats:', error)
      } finally {
        setLoading(false)
      }
    }

    fetchStats()
  }, [supabase])

  if (loading) {
    return <div className="text-center py-10">Loading admin dashboard...</div>
  }

  return (
    <div>
      <h1 className="font-display text-3xl font-semibold tracking-tight text-gray-900 mb-8">Admin Dashboard</h1>
      
      <div className="grid gap-6 md:grid-cols-2 lg:grid-cols-4 mb-8">
        <StatCard href="/admin/users" icon={<Users aria-hidden className="h-6 w-6 text-[#AC244D]" />} title="Total Users" value={stats.totalUsers} />
        <StatCard href="/admin/models" icon={<UserCheck aria-hidden className="h-6 w-6 text-[#AC244D]" />} title="Total Companions" value={stats.totalModels} />
        <StatCard href="/admin/verifications" icon={<UserCheck aria-hidden className="h-6 w-6 text-[#C9A84C]" />} title="Pending Verifications" value={stats.pendingVerifications} />
        <StatCard href="/admin/reports" icon={<Star aria-hidden className="h-6 w-6 text-[#AC244D]" />} title="Total Reviews" value={stats.totalReviews} />
      </div>

      <div className="grid gap-6 md:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>Quick Actions</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <Link href="/admin/verifications" className="flex min-h-[44px] w-full items-center justify-start rounded-lg bg-primary px-4 py-2 text-sm font-medium text-white">
              <UserCheck aria-hidden className="mr-2 h-4 w-4" />
              Verify Companions
            </Link>
            <Link href="/admin/users" className="flex min-h-[44px] w-full items-center justify-start rounded-lg border border-neutral-200 px-4 py-2 text-sm font-medium text-charcoal hover:bg-neutral-50">
              <Users aria-hidden className="mr-2 h-4 w-4" />
              Manage Users
            </Link>
            <Link href="/admin/live" className="flex min-h-[44px] w-full items-center justify-start rounded-lg border border-neutral-200 px-4 py-2 text-sm font-medium text-charcoal hover:bg-neutral-50">
              <Video aria-hidden className="mr-2 h-4 w-4" />
              Monitor Live Streams
            </Link>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Recent Activity</CardTitle>
          </CardHeader>
          <CardContent>
            {activity.length === 0 ? (
              <p className="text-sm text-gray-500">No recent activity to display</p>
            ) : (
              <div className="space-y-3">
                {activity.map((a: any) => (
                  <div key={a.id} className="flex items-start justify-between gap-3 text-sm">
                    <div className="min-w-0">
                      <p className="font-medium text-charcoal">{a.action?.replace(/_/g, ' ')}</p>
                      <p className="truncate text-xs text-neutral-500">{a.details ?? ''}</p>
                    </div>
                    <span className="shrink-0 text-xs text-neutral-400">
                      {new Date(a.created_at).toLocaleDateString()}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </CardContent>
        </Card>
      </div>

      <CronHealthCard />
    </div>
  )
}

interface CronRunRow {
  job: string
  started_at: string
  finished_at: string | null
  ok: boolean | null
  detail: string | null
}

const CRON_JOBS = [
  'comics-poll',
  'disputes',
  'live-reminders',
  'meetup-watch',
  'poll-transfers',
  'reconcile',
  'safety-retention',
  'settle-legacy-holds',
  'subscriptions',
  'vetting',
]

/**
 * Cron health (migration 112): every cron route records its
 * runs in cron_runs; this card shows each job's last run and
 * state. The subscription sweep is red when it has no
 * successful run in the last 36 hours, including never.
 */
function CronHealthCard() {
  const [runs, setRuns] = useState<CronRunRow[]>([])
  const [loaded, setLoaded] = useState(false)
  const supabase = createClient()

  useEffect(() => {
    let live = true
    ;(async () => {
      const { data } = await supabase
        .from('cron_runs')
        .select('job, started_at, finished_at, ok, detail')
        .order('started_at', { ascending: false })
        .limit(200)
      if (!live) return
      setRuns((data ?? []) as CronRunRow[])
      setLoaded(true)
    })()
    return () => {
      live = false
    }
  }, [supabase])

  const latestByJob = new Map<string, CronRunRow>()
  const lastOkByJob = new Map<string, CronRunRow>()
  for (const r of runs) {
    if (!latestByJob.has(r.job)) latestByJob.set(r.job, r)
    if (r.ok === true && !lastOkByJob.has(r.job)) lastOkByJob.set(r.job, r)
  }
  const jobs = Array.from(new Set([...CRON_JOBS, ...runs.map((r) => r.job)])).sort()
  const subLastOk = lastOkByJob.get('subscriptions')
  const subStale =
    !subLastOk ||
    Date.now() - new Date(subLastOk.started_at).getTime() > 36 * 3600_000

  return (
    <Card className="mt-6">
      <CardHeader>
        <CardTitle>
          Cron health
          {loaded && subStale && (
            <span className="ml-2 rounded-full bg-red-100 px-2 py-0.5 text-[11px] font-semibold text-red-700">
              Subscription sweep overdue
            </span>
          )}
        </CardTitle>
      </CardHeader>
      <CardContent>
        {!loaded ? (
          <p className="text-sm text-gray-500">Loading cron runs...</p>
        ) : (
          <div className="space-y-2">
            {jobs.map((job) => {
              const last = latestByJob.get(job)
              const state = !last
                ? 'Never run'
                : last.ok === null
                  ? 'Running'
                  : last.ok
                    ? 'OK'
                    : 'Failed'
              const red =
                (job === 'subscriptions' && subStale) ||
                (last != null && last.ok === false)
              return (
                <div key={job} className="flex items-center justify-between gap-3 text-sm">
                  <span className="font-medium text-charcoal">{job}</span>
                  <span className={`shrink-0 text-xs ${red ? 'font-semibold text-red-600' : 'text-neutral-500'}`}>
                    {last
                      ? `${state} · ${new Date(last.started_at).toLocaleString()}`
                      : state}
                    {last?.detail ? ` · ${last.detail}` : ''}
                  </span>
                </div>
              )
            })}
          </div>
        )}
      </CardContent>
    </Card>
  )
}

function StatCard({ icon, title, value, href }: { icon: React.ReactNode; title: string; value: number; href: string }) {
  return (
    <Link href={href} className="block transition-transform active:scale-[0.99]" aria-label={`${title}: open the section`}>
      <Card className="h-full transition-shadow hover:shadow-md">
        <CardContent className="flex h-full flex-col items-center justify-center gap-2 p-6 text-center">
          <div className="flex h-12 w-12 items-center justify-center rounded-full bg-primary-muted">{icon}</div>
          <p className="font-display text-3xl font-bold tracking-tight text-charcoal">{formatCompactCount(value)}</p>
          <p className="text-sm text-neutral-500">{title}</p>
        </CardContent>
      </Card>
    </Link>
  )
}
