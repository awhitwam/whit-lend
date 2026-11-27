-- Add the date a loan was actually redeemed/settled.
-- buildScheduleOptions needs this to stop a Closed loan's schedule at redemption. The settle
-- flow creates no ledger transaction by design, so there is otherwise no queryable record of
-- the date and the schedule runs on to its full contractual duration.
ALTER TABLE public.loans
ADD COLUMN IF NOT EXISTS settlement_date date;

-- Backfill from the audit trail. logLoanEvent puts the date in `details`, NOT `new_values` -
-- that is only populated for actions whose name contains 'update' (src/lib/auditLog.js:309).
UPDATE public.loans l
SET settlement_date = sub.settled_on
FROM (
  SELECT a.entity_id,
         (a.details ->> 'settlement_date')::date AS settled_on,
         ROW_NUMBER() OVER (PARTITION BY a.entity_id ORDER BY a.created_at DESC) AS rn
  FROM public.audit_logs a
  WHERE a.action = 'loan_settle'
    AND a.entity_type = 'loan'
    AND a.details ->> 'settlement_date' IS NOT NULL
) sub
WHERE sub.entity_id = l.id
  AND sub.rn = 1
  AND l.status = 'Closed'
  AND l.settlement_date IS NULL;
