-- Internal account interest
--
-- 087 assumed an internal account was net-zero to the books: money moved into a pot had
-- left the current account, so the pot's balance was just the running sum of transfers
-- observed in the bank feed. A pot that pays interest breaks that assumption.
--
-- Interest is credited straight into the pot. It never touches the current account, so it
-- never appears in the bank feed - and the bank feed is the only way income reaches the
-- books. The result was silent: the pot showed the sum of what had been transferred in
-- while the bank showed a larger number, and nothing could detect the difference.
--
-- So a movement now carries a `kind`:
--   'transfer' - money moved between our own accounts. Net-zero, exactly as before.
--   'interest' - money the pot earned. Raises the balance AND books as income, via
--                `other_income_id` pointing at the row that puts it in the P&L.
--
-- `last_statement_balance` anchors the pot to what the bank says, so a missing movement
-- can be caught instead of quietly understating the balance.

ALTER TABLE public.internal_transfers
  ADD COLUMN IF NOT EXISTS kind TEXT NOT NULL DEFAULT 'transfer'
    CHECK (kind IN ('transfer', 'interest')),
  ADD COLUMN IF NOT EXISTS other_income_id UUID
    REFERENCES public.other_income(id) ON DELETE SET NULL;

ALTER TABLE public.internal_accounts
  ADD COLUMN IF NOT EXISTS last_statement_balance NUMERIC,
  ADD COLUMN IF NOT EXISTS last_statement_date DATE;

-- Re-importing the same statement must not add its interest twice. Scoped to
-- kind='interest' so it cannot collide with transfer rows, whose `reference` is copied
-- from bank_statements.external_reference and is not unique per pot.
CREATE UNIQUE INDEX IF NOT EXISTS idx_internal_transfers_interest_ref
  ON public.internal_transfers(organization_id, internal_account_id, reference)
  WHERE kind = 'interest' AND reference IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_internal_transfers_other_income
  ON public.internal_transfers(other_income_id)
  WHERE other_income_id IS NOT NULL;

COMMENT ON COLUMN public.internal_transfers.kind IS
  'transfer = money moved between our own accounts (net-zero to the books). interest = money the pot earned (raises the balance and books as income via other_income_id).';
COMMENT ON COLUMN public.internal_transfers.other_income_id IS
  'For kind=''interest'', the other_income row that puts this in the P&L. Deleted alongside the movement.';
COMMENT ON COLUMN public.internal_accounts.last_statement_balance IS
  'Closing balance of the most recently imported statement, to check the computed balance against.';
