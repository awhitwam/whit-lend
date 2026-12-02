/**
 * Internal account balances and bank-description matching.
 *
 * An internal account is one of the organisation's own pots - a savings pot, a reserve,
 * a second current account. Money moved into one leaves the current account and shows in
 * the bank feed as a debit, but nothing has been spent, so these movements are kept out
 * of every income, expenditure and investor figure.
 *
 * Pure: no imports, no React, no I/O. Loadable from a plain node script.
 */

/**
 * Running balance of every internal account.
 *
 * Direction is relative to the pot: 'in' is money placed into it (a bank debit), 'out' is
 * money coming back to the current account (a bank credit).
 *
 * @param {Array<{internal_account_id: string, amount: number|string, direction: 'in'|'out'}>} transfers
 * @returns {Map<string, number>} account id -> balance, rounded to 2dp
 */
export function internalAccountBalances(transfers) {
  const balances = new Map();

  for (const t of transfers || []) {
    if (!t?.internal_account_id) continue;
    const amount = Math.abs(parseFloat(String(t.amount)) || 0);
    if (amount === 0) continue;
    const signed = t.direction === 'out' ? -amount : amount;
    balances.set(t.internal_account_id, (balances.get(t.internal_account_id) || 0) + signed);
  }

  for (const [id, value] of balances) {
    balances.set(id, Math.round(value * 100) / 100);
  }
  return balances;
}

/**
 * Totals for one account, for the detail view.
 *
 * @param {Array} transfers - all transfers, any account
 * @param {string} accountId
 * @returns {{ in: number, out: number, balance: number, count: number }}
 */
export function internalAccountTotals(transfers, accountId) {
  let into = 0;
  let outOf = 0;
  let count = 0;

  for (const t of transfers || []) {
    if (t?.internal_account_id !== accountId) continue;
    const amount = Math.abs(parseFloat(String(t.amount)) || 0);
    if (amount === 0) continue;
    count += 1;
    if (t.direction === 'out') outOf += amount;
    else into += amount;
  }

  const r2 = (v) => Math.round(v * 100) / 100;
  return { in: r2(into), out: r2(outOf), balance: r2(into - outOf), count };
}

const normalise = (s) =>
  String(s || '').toLowerCase().replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();

/**
 * Pick the internal account a bank description most likely refers to.
 *
 * Matches on `match_keyword` first - that is the literal text the bank puts on the line,
 * which is what the user configured it for - then falls back to the account name. A name
 * must be at least 4 characters to match on, so an account called "Pot" does not catch
 * every line containing the word.
 *
 * @param {string} description - bank entry description
 * @param {Array<{id: string, name: string, match_keyword?: string}>} accounts
 * @returns {Object|null} the matching account, or null
 */
export function suggestInternalAccount(description, accounts) {
  const desc = normalise(description);
  if (!desc || !accounts?.length) return null;

  let best = null;
  let bestLength = 0;

  for (const account of accounts) {
    // An explicit keyword is what the user configured for this, so it may be short.
    // A name has to be longer to match, or an account called "Pot" catches every line
    // containing the word.
    const candidates = [
      { text: account.match_keyword, minLength: 2 },
      { text: account.name, minLength: 4 }
    ];
    for (const { text, minLength } of candidates) {
      const term = normalise(text);
      // Longest match wins, so "Savings Pot 2" beats "Savings Pot" on a line naming both.
      if (term.length >= minLength && desc.includes(term) && term.length > bestLength) {
        bestLength = term.length;
        best = account;
      }
    }
  }

  return best;
}

/**
 * Interest earned by one account, for the detail view.
 *
 * Separate from `internalAccountTotals().in`, which counts every inbound movement: money
 * transferred in is capital we already had, interest is new money the pot made.
 *
 * @param {Array} transfers - all transfers, any account
 * @param {string} accountId
 * @returns {number} total interest, rounded to 2dp
 */
export function internalAccountInterestTotal(transfers, accountId) {
  let total = 0;
  for (const t of transfers || []) {
    if (t?.internal_account_id !== accountId) continue;
    if (t.kind !== 'interest') continue;
    total += Math.abs(parseFloat(String(t.amount)) || 0);
  }
  return Math.round(total * 100) / 100;
}

/** Banks re-date a payment by a day or two; the same window the bank-feed dedupe uses. */
const MIRROR_WINDOW_DAYS = 7;

const daysBetween = (a, b) => {
  const ta = Date.parse(`${a}T00:00:00Z`);
  const tb = Date.parse(`${b}T00:00:00Z`);
  if (Number.isNaN(ta) || Number.isNaN(tb)) return Infinity;
  return Math.abs(ta - tb) / 86400000;
};

const INTEREST_HINTS = ['interest', 'gross interest', 'aer'];

/**
 * Classify the rows of a savings-pot statement before importing them.
 *
 * A pot statement overlaps the current account's: every transfer between the two appears
 * on BOTH, once as a debit here and once as a credit there. Those rows are already
 * recorded - importing them again would double the pot's balance. What is NOT on the
 * current account is the interest the pot earned, and that is the only thing worth
 * importing.
 *
 * Note the sign convention is inverted from the current account's: on the POT's statement
 * money arriving is a CREDIT (positive). Direction is therefore decided here, explicitly,
 * and never by the `amount < 0` rule the bank feed uses.
 *
 * Matching a mirror is done on amount + date, not description: the two statements word
 * the same event differently ("To REWARDS ACCOUNT SAVINGS POT" vs "From Current Account").
 *
 * @param {Array<{statement_date: string, amount: number, description: string, transaction_type?: string, balance: number|null, external_reference?: string}>} rows - parsed statement rows
 * @param {Array} existingTransfers - all known transfers, any account
 * @param {string} accountId - the pot this statement belongs to
 * @returns {Array<{row: Object, classification: 'mirror'|'interest'|'unhandled', matchedTransfer?: Object, alreadyImported?: boolean, reason: string}>}
 */
export function classifyPotStatementRows(rows, existingTransfers, accountId) {
  const mine = (existingTransfers || []).filter(t => t?.internal_account_id === accountId);
  const interestRows = mine.filter(t => t.kind === 'interest');
  const importedRefs = new Set(
    interestRows.filter(t => t.reference).map(t => t.reference)
  );

  // A recorded transfer can only account for one statement row, or two identical
  // deposits in the same week would both match it and both be skipped.
  const claimed = new Set();

  return (rows || []).map(row => {
    const amount = Math.abs(parseFloat(String(row.amount)) || 0);

    const mirror = mine.find(t => {
      if (t.kind === 'interest' || claimed.has(t.id)) return false;
      const tAmount = Math.abs(parseFloat(String(t.amount)) || 0);
      if (Math.abs(tAmount - amount) > 0.01) return false;
      return daysBetween(t.date, row.statement_date) <= MIRROR_WINDOW_DAYS;
    });

    if (mirror) {
      claimed.add(mirror.id);
      return {
        row,
        classification: 'mirror',
        matchedTransfer: mirror,
        reason: `Transfer — already recorded ${mirror.date}`
      };
    }

    // The Allica parser puts the bank's coarse code ('CRDT') in transaction_type and keeps
    // the useful label ('Interest income') only in raw_data, so read both.
    const raw = row.raw_data || {};
    const haystack = [
      row.transaction_type,
      raw['Transaction Type'],
      raw.Type,
      row.description
    ].filter(Boolean).join(' ').toLowerCase();
    const looksLikeInterest = INTEREST_HINTS.some(h => haystack.includes(h));

    if (looksLikeInterest && parseFloat(String(row.amount)) > 0) {
      // The reference settles it when there is one. Falling back to date and amount costs
      // nothing and means a statement without usable references cannot double-count real
      // income, which is the most expensive mistake this import could make.
      const alreadyImported =
        (!!row.external_reference && importedRefs.has(row.external_reference)) ||
        interestRows.some(t =>
          t.date === row.statement_date &&
          Math.abs(Math.abs(parseFloat(String(t.amount)) || 0) - amount) <= 0.01
        );
      return {
        row,
        classification: 'interest',
        alreadyImported,
        reason: alreadyImported ? 'Interest — already imported' : 'Interest → pot + Other Income'
      };
    }

    return {
      row,
      classification: 'unhandled',
      reason: 'Not recognised — record this one by hand'
    };
  });
}

/**
 * Closing balance of a parsed statement: the balance on its latest-dated row.
 *
 * Rows are not reliably ordered in an export, and `balance` is only populated for banks
 * that supply it, so this returns null rather than guessing.
 *
 * @param {Array<{statement_date: string, balance: number|null}>} rows
 * @returns {{ balance: number, date: string }|null}
 */
export function statementClosingBalance(rows) {
  let best = null;
  for (const row of rows || []) {
    if (row?.balance === null || row?.balance === undefined) continue;
    const balance = parseFloat(String(row.balance));
    if (Number.isNaN(balance)) continue;
    if (!best || row.statement_date > best.date) {
      best = { balance: Math.round(balance * 100) / 100, date: row.statement_date };
    }
  }
  return best;
}
