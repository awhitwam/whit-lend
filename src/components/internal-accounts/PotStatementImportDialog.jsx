/**
 * Import a savings-pot statement.
 *
 * A pot statement overlaps the current account's: every transfer between the two appears
 * on BOTH, once as a debit there and once as a credit here. Those rows are already
 * recorded, so importing them again would double the pot's balance. What is NOT on the
 * current account is the interest the pot earned - and because interest never reaches the
 * bank feed, that is the only route by which it can reach the books at all.
 *
 * So this imports interest and nothing else. Every other row is still shown, with what is
 * happening to it, because silently dropping rows from a bank statement is how balances
 * come to be wrong without anyone noticing.
 *
 * The pot is chosen before the file, so nothing has to guess which account a CSV belongs
 * to - `bank_source` records the CSV *format*, not the account, and a pot export from the
 * same bank is indistinguishable from the current account's.
 */

import { useState, useMemo, useCallback } from 'react';
import { api } from '@/api/dataClient';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Upload, AlertTriangle, CheckCircle2 } from 'lucide-react';
import { format } from 'date-fns';
import { toast } from 'sonner';
import { formatCurrency } from '@/components/loan/LoanCalculator';
import { parseCSV, detectBankFormat, parseBankStatement } from '@/lib/bankStatementParsers';
import {
  classifyPotStatementRows,
  internalAccountBalances,
  statementClosingBalance
} from '@/lib/internalAccounts';
import { createPotInterest } from '@/lib/reconciliation/reconcileHandler';

const BALANCE_TOLERANCE = 0.01;

const CLASSIFICATION_STYLE = {
  mirror: 'text-slate-400',
  interest: 'text-indigo-600',
  unhandled: 'text-amber-600'
};

export default function PotStatementImportDialog({ account, transfers, open, onClose, onImported }) {
  const [fileName, setFileName] = useState('');
  const [classified, setClassified] = useState(null);
  const [closing, setClosing] = useState(null);
  const [parseError, setParseError] = useState('');
  const [skipped, setSkipped] = useState([]);
  const [excluded, setExcluded] = useState(() => new Set());
  const [isImporting, setIsImporting] = useState(false);

  const reset = useCallback(() => {
    setFileName('');
    setClassified(null);
    setClosing(null);
    setParseError('');
    setSkipped([]);
    setExcluded(new Set());
    setIsImporting(false);
  }, []);

  const handleClose = () => {
    reset();
    onClose();
  };

  const handleFile = async (file) => {
    if (!file) return;
    reset();
    setFileName(file.name);

    try {
      const text = await file.text();
      const rows = parseCSV(text);
      if (!rows.length) {
        setParseError('That file has no rows in it.');
        return;
      }

      const source = detectBankFormat(Object.keys(rows[0]));
      if (!source) {
        setParseError('Could not recognise that CSV format.');
        return;
      }

      const { entries, errors } = parseBankStatement(text, source);
      if (!entries.length) {
        setParseError('No rows in that file could be read.');
        return;
      }

      const balance = statementClosingBalance(entries);
      if (!balance) {
        // Without it there is nothing to check the result against, which is most of the
        // point of importing the statement rather than typing the interest in by hand.
        setParseError('That statement has no running balance, so the import cannot be checked against it.');
        return;
      }

      setSkipped(errors || []);
      setClosing(balance);
      setClassified(classifyPotStatementRows(entries, transfers, account.id));
    } catch (error) {
      console.error('Error reading pot statement:', error);
      setParseError(`Could not read that file: ${error.message}`);
    }
  };

  const importable = useMemo(
    () => (classified || []).filter(c => c.classification === 'interest' && !c.alreadyImported),
    [classified]
  );

  const selected = useMemo(
    () => importable.filter(c => !excluded.has(c.row.external_reference)),
    [importable, excluded]
  );

  // What the pot will hold once the ticked rows are added, to compare with the bank.
  const projected = useMemo(() => {
    const current = internalAccountBalances(transfers).get(account.id) ?? 0;
    const added = selected.reduce(
      (sum, c) => sum + Math.abs(parseFloat(String(c.row.amount)) || 0), 0
    );
    return Math.round((current + added) * 100) / 100;
  }, [transfers, account.id, selected]);

  const drift = closing ? Math.round((projected - closing.balance) * 100) / 100 : 0;
  const reconciles = Math.abs(drift) < BALANCE_TOLERANCE;

  const toggle = (reference) => {
    setExcluded(prev => {
      const next = new Set(prev);
      if (next.has(reference)) next.delete(reference);
      else next.add(reference);
      return next;
    });
  };

  const handleImport = async () => {
    setIsImporting(true);
    let created = 0;
    try {
      for (const entry of selected) {
        await createPotInterest({
          internalAccount: account,
          date: entry.row.statement_date,
          amount: entry.row.amount,
          description: entry.row.description,
          reference: entry.row.external_reference
        });
        created += 1;
      }

      // Remember what the bank said, so the balance can be checked without re-importing.
      await api.entities.InternalAccount.update(account.id, {
        last_statement_balance: closing.balance,
        last_statement_date: closing.date
      });

      toast.success(
        created === 1 ? 'Recorded 1 interest payment' : `Recorded ${created} interest payments`
      );
      onImported?.();
      handleClose();
    } catch (error) {
      console.error('Error importing pot statement:', error);
      // Interest already written stays written - it is real money, and the reference on it
      // means a retry picks up only what is left.
      toast.error(
        created > 0
          ? `Recorded ${created}, then failed: ${error.message}. Re-run the import to finish.`
          : `Import failed: ${error.message}`
      );
      setIsImporting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(isOpen) => !isOpen && handleClose()}>
      <DialogContent className="max-w-3xl">
        <DialogHeader className="space-y-1">
          <DialogTitle>Import statement &mdash; {account?.name}</DialogTitle>
          <p className="text-sm text-slate-500">
            Transfers already recorded from your current account are skipped. Interest the
            pot earned is added here and booked as income.
          </p>
        </DialogHeader>

        {!classified && (
          <div className="space-y-3">
            <label className="flex flex-col items-center justify-center gap-2 p-8 border-2 border-dashed
                              border-slate-200 rounded-lg cursor-pointer hover:border-indigo-300
                              hover:bg-slate-50 transition-colors">
              <Upload className="w-6 h-6 text-slate-400" />
              <span className="text-sm text-slate-600">Choose a statement CSV</span>
              <input
                type="file"
                accept=".csv"
                className="hidden"
                onChange={(e) => handleFile(e.target.files?.[0])}
              />
            </label>
            {parseError && (
              <p className="text-sm text-red-600 flex items-start gap-2">
                <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" />
                {parseError}
              </p>
            )}
          </div>
        )}

        {classified && (
          <div className="space-y-3">
            <p className="text-xs text-slate-500">{fileName}</p>

            <div className="max-h-80 overflow-y-auto border rounded-lg">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className="w-10"></TableHead>
                    <TableHead className="w-28">Date</TableHead>
                    <TableHead>Description</TableHead>
                    <TableHead className="text-right w-32">Amount</TableHead>
                    <TableHead className="w-64">What happens</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {classified.map((entry, index) => {
                    const canImport = entry.classification === 'interest' && !entry.alreadyImported;
                    const isTicked = canImport && !excluded.has(entry.row.external_reference);
                    return (
                      <TableRow key={entry.row.external_reference || index}>
                        <TableCell>
                          {canImport && (
                            <Checkbox
                              checked={isTicked}
                              onCheckedChange={() => toggle(entry.row.external_reference)}
                            />
                          )}
                        </TableCell>
                        <TableCell className="text-sm text-slate-600">
                          {entry.row.statement_date
                            ? format(new Date(entry.row.statement_date), 'dd MMM yyyy')
                            : '—'}
                        </TableCell>
                        <TableCell className="text-sm text-slate-600 truncate max-w-xs">
                          {entry.row.description || '—'}
                        </TableCell>
                        <TableCell className="text-right font-mono text-sm text-slate-700">
                          {formatCurrency(Math.abs(parseFloat(String(entry.row.amount)) || 0))}
                        </TableCell>
                        <TableCell className={`text-xs ${CLASSIFICATION_STYLE[entry.classification]}`}>
                          {entry.reason}
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </div>

            {skipped.length > 0 && (
              <p className="text-xs text-amber-600 flex items-start gap-2">
                <AlertTriangle className="w-3.5 h-3.5 mt-0.5 shrink-0" />
                {skipped.length} row(s) in the file could not be read and are not shown.
              </p>
            )}

            {/* The reconciliation itself: what we will hold vs what the bank says we hold. */}
            <div className="rounded-lg border p-3 space-y-1 text-sm bg-slate-50">
              <div className="flex justify-between">
                <span className="text-slate-500">Statement closing balance</span>
                <span className="font-mono text-slate-900">{formatCurrency(closing.balance)}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500">Pot balance after import</span>
                <span className="font-mono text-slate-900">{formatCurrency(projected)}</span>
              </div>
              <div className={`flex items-center gap-2 pt-1 text-xs font-medium ${
                reconciles ? 'text-emerald-600' : 'text-amber-600'
              }`}>
                {reconciles ? (
                  <><CheckCircle2 className="w-4 h-4" /> Reconciles with the statement</>
                ) : (
                  <>
                    <AlertTriangle className="w-4 h-4" />
                    {drift > 0
                      ? `${formatCurrency(drift)} more than the bank says — a movement here may be duplicated`
                      : `${formatCurrency(Math.abs(drift))} short — a transfer is probably still unreconciled`}
                  </>
                )}
              </div>
            </div>
          </div>
        )}

        <div className="flex justify-end gap-2 pt-2">
          <Button variant="outline" onClick={handleClose} disabled={isImporting}>
            Cancel
          </Button>
          {classified && (
            <Button onClick={handleImport} disabled={isImporting || selected.length === 0}>
              {isImporting
                ? 'Importing…'
                : selected.length === 0
                  ? 'Nothing to import'
                  : `Import ${selected.length} interest payment${selected.length === 1 ? '' : 's'}`}
            </Button>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
