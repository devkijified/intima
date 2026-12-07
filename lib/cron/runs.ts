import { serviceDb } from '@/lib/supabase/service';
import { notifyUsers } from '@/lib/push-server';

/**
 * Cron run bookkeeping for the admin Cron health card. Every
 * cron route runs inside withCronRun: a cron_runs row opens when
 * the run starts and closes with the outcome when it ends, so
 * the card can show the last run per job and flag a job whose
 * last successful run is too old. Bookkeeping is best effort: a
 * failed write never fails the run itself.
 *
 * Caller logging (owner order, 2026-12-07): an unidentified
 * caller with the correct secret sweeps the Actions-called
 * routes in bursts near deployments, and every burst call dies
 * inside its work. Every row now also stores who called: the
 * source IP, the user agent, and the forwarding and platform
 * headers (x-vercel-*, x-github-*, the forwarded chain). The
 * row opens before the work starts, so even a call that dies
 * mid-work leaves a caller record, and a thrown error closes
 * the row with its real message instead of a generic line.
 *
 * Per-job locking (same order): before the row opens,
 * withCronRun claims the job's lock through the claim_cron_lock
 * RPC (migration 120). If another copy of the job is already
 * running, this call is recorded as a skipped run and answered
 * with a synthetic 200 without doing the work, so overlapping
 * sweeps can never charge one member twice. The lock is
 * released in a finally. A failed claim RPC never blocks the
 * run: the job proceeds unlocked, because bookkeeping and
 * locking stay best effort.
 *
 * Failure alerts (owner decision, 2026-12-06): a job that fails
 * twice in a row no longer fails silently. When a run closes
 * with ok = false, maybeAlertCronFailure looks at the job's most
 * recent finished runs; if the last two both failed and the run
 * before them was fine (or there was none), the streak has just
 * reached two, so every admin gets an in-app notification and an
 * error_logs row is written. A third or fourth failure in the
 * same streak does not alert again; the next alert needs a
 * success first. Email would be the other channel, but app
 * email is currently down (Brevo), so in-app plus the log row
 * is the deliverable until mail is back.
 */
export interface CronCallerInfo {
  ip: string | null;
  userAgent: string | null;
  headers: Record<string, string>;
}

// Header names kept verbatim on every cron_runs row, on top of
// every x-vercel-* and x-github-* header: the forwarding chain
// is what identifies a caller that arrives through a platform
// or a proxy.
const KEPT_HEADERS = [
  'x-forwarded-for',
  'x-forwarded-host',
  'x-forwarded-proto',
  'forwarded',
  'x-real-ip',
  'via',
];

function extractCallerInfo(req: Request): CronCallerInfo {
  const headers: Record<string, string> = {};
  req.headers.forEach((value, name) => {
    if (
      name.startsWith('x-vercel-') ||
      name.startsWith('x-github-') ||
      KEPT_HEADERS.includes(name)
    ) {
      headers[name] = value;
    }
  });
  const forwardedFor = req.headers.get('x-forwarded-for');
  const firstHop = forwardedFor?.split(',')[0]?.trim();
  return {
    ip: firstHop || req.headers.get('x-real-ip'),
    userAgent: req.headers.get('user-agent'),
    headers,
  };
}

export async function startCronRun(
  job: string,
  caller: CronCallerInfo,
): Promise<string | null> {
  try {
    const { data } = await serviceDb()
      .from('cron_runs')
      .insert({
        job,
        detail: 'Running',
        ip: caller.ip,
        user_agent: caller.userAgent,
        headers: caller.headers,
      })
      .select('id')
      .single();
    return (data as { id: string } | null)?.id ?? null;
  } catch {
    return null;
  }
}

/**
 * Record a call that never ran because another copy of the job
 * holds the lock. The row closes immediately with ok = true, so
 * a skipped run never counts toward a failure streak.
 */
async function recordSkippedCronRun(
  job: string,
  caller: CronCallerInfo,
): Promise<void> {
  try {
    await serviceDb()
      .from('cron_runs')
      .insert({
        job,
        ok: true,
        detail: 'Skipped: lock held',
        finished_at: new Date().toISOString(),
        ip: caller.ip,
        user_agent: caller.userAgent,
        headers: caller.headers,
      });
  } catch {
    // Best effort, like every other bookkeeping write here.
  }
}

/**
 * Claim the job's lock. Returns the lock token when claimed,
 * null when another copy holds it, and undefined when the RPC
 * itself failed; the caller treats undefined as "run unlocked"
 * so a locking outage can never take a cron job down.
 */
async function claimCronLock(job: string): Promise<string | null | undefined> {
  try {
    const { data, error } = await serviceDb().rpc('claim_cron_lock', {
      p_job: job,
    });
    if (error) return undefined;
    return (data as string | null) ?? null;
  } catch {
    return undefined;
  }
}

async function releaseCronLock(job: string, token: string): Promise<void> {
  try {
    await serviceDb().rpc('release_cron_lock', { p_job: job, p_token: token });
  } catch {
    // A missed release is harmless: claim_cron_lock clears
    // locks older than its ttl before claiming.
  }
}

export async function finishCronRun(
  id: string | null,
  ok: boolean,
  detail: string,
  job?: string,
): Promise<void> {
  if (!id) return;
  try {
    await serviceDb()
      .from('cron_runs')
      .update({ ok, detail: detail.slice(0, 200), finished_at: new Date().toISOString() })
      .eq('id', id);
  } catch {
    // The run already happened; the card just misses this row.
  }
  if (!ok && job) {
    await maybeAlertCronFailure(job);
  }
}

/**
 * Alert the admins when a job's failure streak reaches two.
 * Reads the job's three most recent finished runs (the run that
 * just closed is the newest): alert only when the newest two
 * failed and the third is ok or missing, which is exactly the
 * moment the streak reaches two, so later failures in the same
 * streak stay quiet. Best effort throughout: an alert failure
 * never fails the cron run itself.
 */
async function maybeAlertCronFailure(job: string): Promise<void> {
  try {
    const db = serviceDb();
    const { data: recent } = await db
      .from('cron_runs')
      .select('ok')
      .eq('job', job)
      .not('finished_at', 'is', null)
      .order('finished_at', { ascending: false })
      .limit(3);
    const runs = (recent ?? []) as Array<{ ok: boolean | null }>;
    if (runs.length < 2) return;
    if (runs[0].ok !== false || runs[1].ok !== false) return;
    if (runs.length >= 3 && runs[2].ok === false) return; // already alerted

    const { data: admins } = await db
      .from('profiles')
      .select('id')
      .in('role', ['admin', 'super_admin']);
    const adminIds = ((admins ?? []) as Array<{ id: string }>).map((a) => a.id);
    if (adminIds.length > 0) {
      await notifyUsers({
        userIds: adminIds,
        type: 'cron_failure_alert',
        title: 'A background job keeps failing',
        body: `The ${job} job has failed twice in a row. Open the Cron health card on the admin home to see the latest runs.`,
        link: '/admin',
      });
    }
    await db.from('error_logs').insert({
      message: `Cron job ${job} failed twice in a row`,
      route: 'lib/cron/runs',
      source: 'server',
    });
  } catch {
    // Alerting is best effort; the run's own outcome stands.
  }
}

export async function withCronRun<T extends Response>(
  job: string,
  req: Request,
  run: () => Promise<T>,
): Promise<T | Response> {
  const caller = extractCallerInfo(req);
  const token = await claimCronLock(job);
  if (token === null) {
    // Another copy of this job is already running. Record the
    // call, answer success, and do no work.
    await recordSkippedCronRun(job, caller);
    return new Response(JSON.stringify({ ok: true, skipped: 'lock_held' }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }
  const id = await startCronRun(job, caller);
  try {
    const res = await run();
    await finishCronRun(id, res.ok, `HTTP ${res.status}`, job);
    return res;
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    await finishCronRun(id, false, `Error: ${message}`, job);
    throw e;
  } finally {
    if (token) {
      await releaseCronLock(job, token);
    }
  }
}
