/**
 * Coin ledger kinds. The source of truth is the database: every
 * balance movement goes through the SQL functions spend_coins and
 * credit_coins (migration 036), which write the coin_ledger row in
 * the same transaction as the balance change. Call those via
 * supabase.rpc instead of writing coin_balances directly.
 *
 * Phase 5 additions: 'creator_referral' (the platform-share
 * payout to a Companion who referred another Companion, paid by
 * the coin_ledger_creator_referral trigger in migration 116) and
 * 'dispute_clawback' (coins taken back after a lost card dispute,
 * through clawback_coins, the one mover allowed to take a balance
 * below zero). The referral reward itself lives in
 * lib/coins/referral.
 */
export type CoinLedgerKind =
  | 'topup_card'
  | 'topup_crypto'
  | 'topup_transfer'
  | 'gift_send'
  | 'gift_receive'
  | 'ppv_unlock'
  | 'ppv_receive'
  | 'cashout_request'
  | 'cashout_refund'
  | 'boost'
  | 'subscription_charge'
  | 'subscription_earning'
  | 'referral'
  | 'admin_adjust'
  | 'contest_prize'
  | 'connection_fee'
  | 'board_fee'
  | 'private_show'
  | 'private_show_receive'
  | 'verification_fee'
  | 'post_unlock'
  | 'post_receive'
  | 'tip_send'
  | 'tip_receive'
  | 'creator_referral'
  | 'dispute_clawback';
