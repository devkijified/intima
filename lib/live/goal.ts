/**
 * The live goal shape shared by the goal API route, the room
 * packets, and the GoalBar. One goal runs per session at a time:
 * either a count of one gift (giftId + targetQty) or a total in
 * coins (targetCoins). Progress is advanced inside
 * send_live_gift (migration 093), never by client or route math.
 */
export interface LiveGoal {
  id: string
  sessionId: string
  giftId: string | null
  giftName: string | null
  targetCoins: number | null
  targetQty: number | null
  progressCoins: number
  progressQty: number
  rewardText: string | null
  status: 'active' | 'done' | 'cancelled'
}

/** A live_goals row as PostgREST returns it. */
export interface LiveGoalRow {
  id: string
  session_id: string
  gift_id: string | null
  target_qty: number | null
  target_coins: number | null
  progress_qty: number | null
  progress_coins: number | null
  reward_text: string | null
  status: string
}

export function shapeGoal(row: LiveGoalRow, giftName: string | null): LiveGoal {
  return {
    id: row.id,
    sessionId: row.session_id,
    giftId: row.gift_id,
    giftName,
    targetCoins: row.target_coins,
    targetQty: row.target_qty,
    progressCoins: row.progress_coins ?? 0,
    progressQty: row.progress_qty ?? 0,
    rewardText: row.reward_text,
    status:
      row.status === 'done'
        ? 'done'
        : row.status === 'cancelled'
          ? 'cancelled'
          : 'active',
  }
}

/**
 * The progress fraction for the bar, 0 to 1. A goal completes on
 * whichever target it carries (the function flips it to done on
 * either), so with both set the fuller measure wins.
 */
export function goalProgressFraction(goal: LiveGoal): number {
  const parts: number[] = []
  if (goal.targetQty && goal.targetQty > 0) {
    parts.push(goal.progressQty / goal.targetQty)
  }
  if (goal.targetCoins && goal.targetCoins > 0) {
    parts.push(goal.progressCoins / goal.targetCoins)
  }
  if (parts.length === 0) return 0
  return Math.min(1, Math.max(...parts))
}
