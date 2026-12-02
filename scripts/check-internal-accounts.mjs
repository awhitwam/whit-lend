/**
 * Pins internal-account balances, interest, statement classification and matching.
 *
 * Direction is relative to the pot, which is the easy thing to get backwards:
 *   'in'  - money placed into the pot   (a DEBIT on the bank statement)
 *   'out' - money coming back out       (a CREDIT on the bank statement)
 *
 * Run: node scripts/check-internal-accounts.mjs
 */

import {
  classifyPotStatementRows,
  internalAccountBalances,
  internalAccountInterestTotal,
  internalAccountTotals,
  statementClosingBalance,
  suggestInternalAccount
} from '../src/lib/internalAccounts.js';

let failures = 0;
const check = (label, actual, expected) => {
  const ok = actual === expected;
  if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}`);
  if (!ok) console.log(`        expected ${expected}\n        actual   ${actual}`);
};

const mv = (accountId, amount, direction) => ({
  internal_account_id: accountId,
  amount,
  direction
});

// --- Balances ---------------------------------------------------------------
const transfers = [
  mv('pot', 50000, 'in'),
  mv('pot', 25000, 'in'),
  mv('pot', 20000, 'out'),
  mv('reserve', 10000, 'in')
];
const balances = internalAccountBalances(transfers);

check('money in minus money out', balances.get('pot'), 55000);
check('a second account is tracked separately', balances.get('reserve'), 10000);
check('an unknown account has no balance', balances.get('nope'), undefined);
check('two accounts tracked', balances.size, 2);

// --- The sign convention, stated as an assertion ----------------------------
// A bank DEBIT of 50,000 means money left the current account and entered the pot.
check('a bank debit increases the pot',
  internalAccountBalances([mv('p', 50000, 'in')]).get('p'), 50000);
// A bank CREDIT means it came back.
check('a bank credit decreases the pot',
  internalAccountBalances([mv('p', 50000, 'in'), mv('p', 50000, 'out')]).get('p'), 0);

// --- Totals -----------------------------------------------------------------
const totals = internalAccountTotals(transfers, 'pot');
check('totals in', totals.in, 75000);
check('totals out', totals.out, 20000);
check('totals balance', totals.balance, 55000);
check('totals count', totals.count, 3);
check('totals for an account with no movements', internalAccountTotals(transfers, 'x').count, 0);

// --- Degenerate inputs ------------------------------------------------------
check('no transfers', internalAccountBalances([]).size, 0);
check('null transfers', internalAccountBalances(null).size, 0);
check('string amounts parse', internalAccountBalances([mv('p', '1234.56', 'in')]).get('p'), 1234.56);
check('negative amounts are read as magnitudes',
  internalAccountBalances([mv('p', -500, 'in')]).get('p'), 500);
check('zero-amount rows are ignored', internalAccountBalances([mv('p', 0, 'in')]).size, 0);
check('rows with no account are ignored',
  internalAccountBalances([{ amount: 100, direction: 'in' }]).size, 0);
check('an over-drawn pot goes negative, it is not clamped',
  internalAccountBalances([mv('p', 100, 'out')]).get('p'), -100);
check('pennies do not drift',
  internalAccountBalances([mv('p', 0.1, 'in'), mv('p', 0.2, 'in')]).get('p'), 0.3);

// --- Description matching ---------------------------------------------------
const accounts = [
  { id: 'a1', name: 'Savings Pot', match_keyword: 'SAVINGS POT' },
  { id: 'a2', name: 'Tax Reserve', match_keyword: null },
  { id: 'a3', name: 'Savings Pot 2', match_keyword: 'SAVINGS POT 2' }
];

check('keyword match',
  suggestInternalAccount('TRANSFER TO SAVINGS POT', accounts)?.id, 'a1');
check('match is case and punctuation insensitive',
  suggestInternalAccount('transfer to: savings-pot', accounts)?.id, 'a1');
check('falls back to the account name',
  suggestInternalAccount('MOVED TO TAX RESERVE', accounts)?.id, 'a2');
check('the longest match wins',
  suggestInternalAccount('TRANSFER TO SAVINGS POT 2', accounts)?.id, 'a3');
check('no match returns null',
  suggestInternalAccount('TESCO STORES 3845', accounts), null);
check('empty description returns null',
  suggestInternalAccount('', accounts), null);
check('no accounts returns null',
  suggestInternalAccount('SAVINGS POT', []), null);

// A short account name must not match every line containing the word.
check('a short name does not match on its own',
  suggestInternalAccount('DEPOSIT FOR THE POT', [{ id: 's', name: 'Pot' }]), null);
check('but a short explicit keyword does',
  suggestInternalAccount('REF SP TRANSFER', [{ id: 's', name: 'Pot', match_keyword: 'SP' }])?.id, 's');

// --- Pot interest -----------------------------------------------------------
// Interest is the one movement that is NOT net-zero: it raises the pot balance and is
// also real income. It still has to sum like any other inbound movement.
const withInterest = [
  { internal_account_id: 'pot', amount: 81000, direction: 'in', kind: 'transfer' },
  { internal_account_id: 'pot', amount: 53000, direction: 'in', kind: 'transfer' },
  { internal_account_id: 'pot', amount: 232.12, direction: 'in', kind: 'interest' },
  { internal_account_id: 'pot', amount: 330.8, direction: 'in', kind: 'interest' }
];

check('interest raises the balance',
  internalAccountBalances(withInterest).get('pot'), 134562.92);
check('interest is totalled on its own',
  internalAccountInterestTotal(withInterest, 'pot'), 562.92);
check('interest total ignores other accounts',
  internalAccountInterestTotal(withInterest, 'reserve'), 0);
check('a pot with no interest totals zero',
  internalAccountInterestTotal(transfers, 'pot'), 0);

// --- Statement classification -----------------------------------------------
// On the POT statement the signs are inverted: money arriving is a CREDIT. The two
// deposit rows are the same events already recorded from the current account side.
const recorded = [
  { id: 't1', internal_account_id: 'pot', date: '2026-10-06', amount: 81000, direction: 'in', kind: 'transfer' },
  { id: 't2', internal_account_id: 'pot', date: '2026-10-23', amount: 53000, direction: 'in', kind: 'transfer' }
];

const statement = [
  { statement_date: '2026-10-06', amount: 81000, transaction_type: 'Deposit from Main Account', description: 'From Current Account', balance: 81000, external_reference: 'r1' },
  { statement_date: '2026-10-23', amount: 53000, transaction_type: 'Deposit from Main Account', description: 'From 360 Funding Ltd', balance: 134000, external_reference: 'r2' },
  { statement_date: '2026-11-01', amount: 232.12, transaction_type: 'Interest income', description: 'Interest Income: REWARDS ACCOUNT SAVINGS POT', balance: 134232.12, external_reference: 'r3' },
  { statement_date: '2026-12-01', amount: 330.8, transaction_type: 'Interest income', description: 'Interest Income: REWARDS ACCOUNT SAVINGS POT', balance: 134562.92, external_reference: 'r4' }
];

const classified = classifyPotStatementRows(statement, recorded, 'pot');

check('a deposit already recorded is a mirror',
  classified[0].classification, 'mirror');
check('the mirror names the transfer it matched',
  classified[0].matchedTransfer?.id, 't1');
check('the second deposit matches its own transfer',
  classified[1].matchedTransfer?.id, 't2');
check('an interest row is classified as interest',
  classified[2].classification, 'interest');
check('interest is not flagged as already imported the first time',
  classified[2].alreadyImported, false);
check('every row is accounted for',
  classified.length, 4);
check('only the interest rows are importable',
  classified.filter(c => c.classification === 'interest').length, 2);

// Two identical deposits in the same week must not both match one recorded transfer.
const twinRows = [
  { statement_date: '2026-10-06', amount: 81000, transaction_type: 'Deposit', description: 'From Current Account', balance: 81000 },
  { statement_date: '2026-10-07', amount: 81000, transaction_type: 'Deposit', description: 'From Current Account', balance: 162000 }
];
const twins = classifyPotStatementRows(twinRows, [recorded[0]], 'pot');
check('one recorded transfer only absorbs one statement row',
  twins[0].classification, 'mirror');
check('the unmatched twin is not silently skipped',
  twins[1].classification, 'unhandled');

// The bank re-dating a payment must not turn it into a second movement.
const reDated = classifyPotStatementRows(
  [{ statement_date: '2026-10-09', amount: 81000, transaction_type: 'Deposit', description: 'x', balance: 81000 }],
  [recorded[0]], 'pot');
check('a transfer re-dated within the window is still a mirror',
  reDated[0].classification, 'mirror');

const farOff = classifyPotStatementRows(
  [{ statement_date: '2026-10-20', amount: 81000, transaction_type: 'Deposit', description: 'x', balance: 81000 }],
  [recorded[0]], 'pot');
check('but outside the window it is not',
  farOff[0].classification, 'unhandled');

// Re-importing the same statement must be a no-op.
const afterImport = [
  ...recorded,
  { id: 't3', internal_account_id: 'pot', date: '2026-11-01', amount: 232.12, direction: 'in', kind: 'interest', reference: 'r3' },
  { id: 't4', internal_account_id: 'pot', date: '2026-12-01', amount: 330.8, direction: 'in', kind: 'interest', reference: 'r4' }
];
const reImported = classifyPotStatementRows(statement, afterImport, 'pot');
check('re-importing flags the interest as already imported',
  reImported[2].alreadyImported, true);
check('and nothing is left to import',
  reImported.filter(c => c.classification === 'interest' && !c.alreadyImported).length, 0);
check('an interest movement is never mistaken for a transfer mirror',
  reImported[2].classification, 'interest');

// A statement with no usable references must still not double-count real income.
const noRefs = statement.map(({ external_reference, ...rest }) => rest);
const refless = classifyPotStatementRows(noRefs, afterImport, 'pot');
check('interest is matched on date and amount when there is no reference',
  refless[2].alreadyImported, true);
check('and the second one too',
  refless[3].alreadyImported, true);

// An unrecognised row must surface rather than be imported or silently dropped.
const withFee = classifyPotStatementRows(
  [{ statement_date: '2026-11-15', amount: -12.5, transaction_type: 'Account fee', description: 'Monthly fee', balance: 134219.62 }],
  recorded, 'pot');
check('an unrecognised row is flagged for manual handling',
  withFee[0].classification, 'unhandled');

// --- Closing balance --------------------------------------------------------
check('closing balance is the latest-dated row',
  statementClosingBalance(statement)?.balance, 134562.92);
check('closing balance carries its date',
  statementClosingBalance(statement)?.date, '2026-12-01');
check('row order does not matter',
  statementClosingBalance([...statement].reverse())?.balance, 134562.92);
check('a statement without balances returns null',
  statementClosingBalance([{ statement_date: '2026-01-01', amount: 5, balance: null }]), null);
check('an empty statement returns null',
  statementClosingBalance([]), null);

// The whole point: the computed balance must agree with what the bank says.
check('imported statement reconciles to the bank',
  internalAccountBalances(withInterest).get('pot'), statementClosingBalance(statement).balance);

console.log(`\n${failures === 0 ? 'All checks passed.' : `${failures} check(s) FAILED.`}`);
process.exit(failures === 0 ? 0 : 1);
