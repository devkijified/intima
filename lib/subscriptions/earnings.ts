import { serviceDb } from '@/lib/supabase/service';

/**
 * Companion earning credits that fail during subscription
 * settlement (Phase 3, item 3.6). credit_coins is idempotent on
 * (kind, ref), so a failed credit is queued in earning_retry_jobs
 * under the same pair and retried by the subscriptions cron until
 * it lands. The fan has paid and keeps access either way; this
 * queue exists so the Companion is never silently shorted.
 */

type ServiceClient = ReturnType<typeof serviceDb>;

const MAX_ATTEMPTS = 8;

export async function enqueueEarningRetry(
  svc: ServiceClient,
  input: { userId: string; amount: number; kind: string; ref: string; error?: string }
): Promise<void> {
  try {
    await svc.from('earning_retry_jobs').upsert(
      {
        user_id: input.userId,
        amount: input.amount,
        kind: input.kind,
        ref: input.ref,
        status: 'pending',
        next_attempt_at: new Date(Date.now() + 5 * 60 * 1000).toISOString(),
        last_error: (input.error ?? 'credit failed').slice(0, 500),
        updated_at: new Date().toISOString(),
      },
      { onConflict: 'kind,ref' }
    );
  } catch (e) {
    // The queue write itself failing is logged at the call site
    // too; never throw into the settlement flow.
    console.error('[earnings] enqueue retry failed', input.ref, e);
  }
}

interface RetryJob {
  id: string;
  user_id: string;
  amount: number;
  kind: string;
  ref: string;
  attempts: number;
}

/**
 * Process every due retry job once. Returns how many settled.
 * Backoff doubles per attempt from 5 minutes; after the attempt
 * cap the job is parked as 'dead' for an admin to see, never
 * dropped silently.
 */
export async function processEarningRetries(
  svc: ServiceClient
): Promise<{ settled: number; failed: number }> {
  const { data: jobs } = await svc
    .from('earning_retry_jobs')
    .select('id, user_id, amount, kind, ref, attempts')
    .eq('status', 'pending')
    .lte('next_attempt_at', new Date().toISOString())
    .order('next_attempt_at', { ascending: true })
    .limit(50);

  let settled = 0;
  let failed = 0;
  for (const job of (jobs ?? []) as RetryJob[]) {
    const { error } = await svc.rpc('credit_coins', {
      p_user_id: job.user_id,
      p_amount: job.amount,
      p_kind: job.kind,
      p_ref: job.ref,
      p_meta: {},
    });
    if (!error) {
      await svc
        .from('earning_retry_jobs')
        .update({ status: 'done', updated_at: new Date().toISOString() })
        .eq('id', job.id)
        .eq('status', 'pending');
      settled++;
      continue;
    }
    failed++;
    const attempts = job.attempts + 1;
    const backoffMs = Math.min(24 * 3600 * 1000, 5 * 60 * 1000 * 2 ** attempts);
    await svc
      .from('earning_retry_jobs')
      .update({
        attempts,
        status: attempts >= MAX_ATTEMPTS ? 'dead' : 'pending',
        next_attempt_at: new Date(Date.now() + backoffMs).toISOString(),
        last_error: String(error.message ?? error).slice(0, 500),
        updated_at: new Date().toISOString(),
      })
      .eq('id', job.id)
      .eq('status', 'pending');
  }
  return { settled, failed };
}
