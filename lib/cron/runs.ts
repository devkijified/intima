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
export async function startCronRun(job: string): Promise<string | null> {
  try {
    const { data } = await serviceDb()
      .from('cron_runs')
      .insert({ job, detail: 'Running' })
      .select('id')
      .single();
    return (data as { id: string } | null)?.id ?? null;
  } catch {
    return null;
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
  run: () => Promise<T>,
): Promise<T> {
  const id = await startCronRun(job);
  try {
    const res = await run();
    await finishCronRun(id, res.ok, `HTTP ${res.status}`, job);
    return res;
  } catch (e) {
    await finishCronRun(id, false, 'Run threw an error', job);
    throw e;
  }
}
