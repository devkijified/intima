-- Standards Phase 5 fix: coin_balances carried a check constraint
-- (coin_balances_balance_check, balance >= 0) from an earlier
-- migration. The dispute design in migration 116 requires a lost
-- dispute to claw coins back into a negative balance that then blocks
-- every spend until it clears, and clawback_coins could never write
-- that balance while the constraint stood. Dropping it is safe:
-- spend_coins already refuses any spend larger than the balance, so
-- ordinary spending still cannot take a balance below zero. Only
-- clawback_coins, granted to service_role alone, can go negative.

alter table public.coin_balances
  drop constraint if exists coin_balances_balance_check;
