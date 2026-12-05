import { serviceDb } from '@/lib/supabase/service';

/**
 * Cron run bookkeeping for the admin Cron health card. Every
 * cron route runs inside withCronRun: a cron_runs row opens when
 * the run starts and closes with the outcome when it ends, so
 * the card can show the last run per job and flag a job whose
 * last successful run is too old. Bookkeeping is best effort: a
 * failed write never fails the run itself.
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
}

export async function withCronRun<T extends Response>(
  job: string,
  run: () => Promise<T>,
): Promise<T> {
  const id = await startCronRun(job);
  try {
    const res = await run();
    await finishCronRun(id, res.ok, `HTTP ${res.status}`);
    return res;
  } catch (e) {
    await finishCronRun(id, false, 'Run threw an error');
    throw e;
  }
}
