import { useState, useMemo } from 'react';
import { api } from '@/api/dataClient';
import { useQuery } from '@tanstack/react-query';
import { useOrganization } from '@/lib/OrganizationContext';
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Loader2, FileDown, FileSpreadsheet, Calendar, AlertCircle, CheckCircle2 } from 'lucide-react';
import { formatCurrency } from '@/components/loan/LoanCalculator';
import { format, subMonths, startOfMonth } from 'date-fns';
import { generateAccountantReportPDF, generateAccountantReportCSV } from '@/lib/accountantReportGenerator';
import DateRangePresetButtons from '@/components/reports/DateRangePresetButtons';
import {
  classifyBankEntry,
  summariseAccountantReport,
  MATCH_STATUS,
  MATCH_STATUS_META,
  EXCEPTION_ORDER
} from '@/lib/accountantReportClassification';

// A reconciliation entry links a bank statement line to one or more system records. The FK columns
// are documented as mutually exclusive but aren't in practice - createInvestorWithdrawal writes both
// investor_transaction_id and interest_id on a single row - so every set FK has to be resolved.
const TARGET_FIELDS = [
  ['loan_transaction_id', 'loan'],
  ['investor_transaction_id', 'inv'],
  ['expense_id', 'exp'],
  ['interest_id', 'int'],
  ['other_income_id', 'oi']
];

// Same key shape ReconciledPanel uses to spot bank entries sharing a target (net receipt groups)
function targetKeys(re) {
  return TARGET_FIELDS.filter(([field]) => re[field]).map(([field, prefix]) => `${prefix}:${re[field]}`);
}

export default function AccountantReport() {
  const { currentOrganization } = useOrganization();

  // Default to last 12 months
  const [fromDate, setFromDate] = useState(() => format(startOfMonth(subMonths(new Date(), 12)), 'yyyy-MM-dd'));
  const [toDate, setToDate] = useState(() => format(new Date(), 'yyyy-MM-dd'));
  // Date order for the table and both exports. 'desc' (newest first) matches how the bank
  // statement screens read; accountants working a period forward usually want 'asc'.
  const [sortOrder, setSortOrder] = useState('desc');
  const [isExporting, setIsExporting] = useState(false);

  // Fetch all required data
  const { data: bankStatements = [], isLoading: loadingBank } = useQuery({
    queryKey: ['bank-statements-all', currentOrganization?.id],
    queryFn: () => api.entities.BankStatement.listAll('-statement_date'),
    enabled: !!currentOrganization
  });

  const { data: reconciliationEntries = [], isLoading: loadingRecon } = useQuery({
    queryKey: ['reconciliation-entries-all', currentOrganization?.id],
    queryFn: () => api.entities.ReconciliationEntry.listAll('-created_at'),
    enabled: !!currentOrganization
  });

  const { data: loanTransactions = [], isLoading: loadingLoanTx } = useQuery({
    queryKey: ['loan-transactions-all', currentOrganization?.id],
    queryFn: () => api.entities.Transaction.listAll('-date'),
    enabled: !!currentOrganization
  });

  const { data: loans = [], isLoading: loadingLoans } = useQuery({
    queryKey: ['loans', currentOrganization?.id],
    queryFn: () => api.entities.Loan.listAll('-created_date'),
    enabled: !!currentOrganization
  });

  const { data: borrowers = [], isLoading: loadingBorrowers } = useQuery({
    queryKey: ['borrowers', currentOrganization?.id],
    queryFn: () => api.entities.Borrower.listAll('full_name'),
    enabled: !!currentOrganization
  });

  const { data: investorTransactions = [], isLoading: loadingInvTx } = useQuery({
    queryKey: ['investor-transactions-all', currentOrganization?.id],
    queryFn: () => api.entities.InvestorTransaction.listAll('-date'),
    enabled: !!currentOrganization
  });

  const { data: investors = [], isLoading: loadingInvestors } = useQuery({
    queryKey: ['investors', currentOrganization?.id],
    queryFn: () => api.entities.Investor.listAll(),
    enabled: !!currentOrganization
  });

  const { data: expenses = [], isLoading: loadingExpenses } = useQuery({
    queryKey: ['expenses-all', currentOrganization?.id],
    queryFn: () => api.entities.Expense.listAll('-date'),
    enabled: !!currentOrganization
  });

  const { data: expenseTypes = [], isLoading: loadingExpenseTypes } = useQuery({
    queryKey: ['expense-types', currentOrganization?.id],
    queryFn: () => api.entities.ExpenseType.list('name'),
    enabled: !!currentOrganization
  });

  const { data: investorInterest = [], isLoading: loadingInterest } = useQuery({
    queryKey: ['investor-interest-all', currentOrganization?.id],
    queryFn: () => api.entities.InvestorInterest.listAll('-date'),
    enabled: !!currentOrganization
  });

  const { data: otherIncome = [], isLoading: loadingOtherIncome } = useQuery({
    queryKey: ['other-income-all', currentOrganization?.id],
    queryFn: () => api.entities.OtherIncome.listAll('-date'),
    enabled: !!currentOrganization
  });

  const { data: internalTransfers = [], isLoading: loadingInternalTransfers } = useQuery({
    queryKey: ['internal-transfers-all', currentOrganization?.id],
    queryFn: () => api.entities.InternalTransfer.listAll('-date'),
    enabled: !!currentOrganization
  });

  const { data: internalAccounts = [], isLoading: loadingInternalAccounts } = useQuery({
    queryKey: ['internal-accounts-all', currentOrganization?.id],
    queryFn: () => api.entities.InternalAccount.listAll('name'),
    enabled: !!currentOrganization
  });

  const isLoading = loadingBank || loadingRecon || loadingLoanTx || loadingLoans ||
                    loadingBorrowers || loadingInvTx || loadingInvestors || loadingExpenses ||
                    loadingExpenseTypes || loadingInterest || loadingOtherIncome ||
                    loadingInternalTransfers || loadingInternalAccounts;

  // Build lookup maps
  const loanMap = useMemo(() => {
    const map = {};
    loans.forEach(l => { map[l.id] = l; });
    return map;
  }, [loans]);

  const borrowerMap = useMemo(() => {
    const map = {};
    borrowers.forEach(b => { map[b.id] = b; });
    return map;
  }, [borrowers]);

  const investorMap = useMemo(() => {
    const map = {};
    investors.forEach(i => { map[i.id] = i; });
    return map;
  }, [investors]);

  const loanTxMap = useMemo(() => {
    const map = {};
    loanTransactions.forEach(tx => { map[tx.id] = tx; });
    return map;
  }, [loanTransactions]);

  const investorTxMap = useMemo(() => {
    const map = {};
    investorTransactions.forEach(tx => { map[tx.id] = tx; });
    return map;
  }, [investorTransactions]);

  const expenseMap = useMemo(() => {
    const map = {};
    expenses.forEach(e => { map[e.id] = e; });
    return map;
  }, [expenses]);

  const expenseTypeMap = useMemo(() => {
    const map = {};
    expenseTypes.forEach(t => { map[t.id] = t.name; });
    return map;
  }, [expenseTypes]);

  const interestMap = useMemo(() => {
    const map = {};
    investorInterest.forEach(i => { map[i.id] = i; });
    return map;
  }, [investorInterest]);

  const otherIncomeMap = useMemo(() => {
    const map = {};
    otherIncome.forEach(o => { map[o.id] = o; });
    return map;
  }, [otherIncome]);

  const internalTransferMap = useMemo(() => {
    const map = {};
    internalTransfers.forEach(t => { map[t.id] = t; });
    return map;
  }, [internalTransfers]);

  const internalAccountMap = useMemo(() => {
    const map = {};
    internalAccounts.forEach(a => { map[a.id] = a; });
    return map;
  }, [internalAccounts]);

  // Build reconciliation lookup by bank statement ID
  const reconByBankId = useMemo(() => {
    const map = {};
    reconciliationEntries.forEach(re => {
      if (!map[re.bank_statement_id]) {
        map[re.bank_statement_id] = [];
      }
      map[re.bank_statement_id].push(re);
    });
    return map;
  }, [reconciliationEntries]);

  // How much has been allocated to each reconciliation target across ALL bank entries.
  // Grouped disbursements and net receipts link several bank entries to one transaction, so each
  // of those entries may only claim its share of that transaction's principal/interest/fees.
  const allocatedByTarget = useMemo(() => {
    const map = {};
    reconciliationEntries.forEach(re => {
      targetKeys(re).forEach(key => {
        if (!map[key]) map[key] = { total: 0, count: 0 };
        map[key].total += Math.abs(parseFloat(re.amount) || 0);
        map[key].count += 1;
      });
    });
    return map;
  }, [reconciliationEntries]);

  // Process report data - one row per allocation, so a bank entry split across several
  // transactions shows each transaction's own entity details and breakdown
  const reportData = useMemo(() => {
    const from = new Date(fromDate);
    const to = new Date(toDate);
    to.setHours(23, 59, 59, 999);

    // Portion of a shared transaction's breakdown belonging to this reconciliation row.
    // Exactly 1 when the transaction is linked to a single bank entry - the normal case.
    const shareOf = (re, key) => {
      const target = allocatedByTarget[key];
      if (!target || target.count <= 1) return 1;
      const amount = Math.abs(parseFloat(re.amount) || 0);
      // amount is NOT NULL only from migration 033 onwards, so rows predating it can still
      // be null - fall back to an equal split rather than zeroing the breakdown out
      if (!(target.total > 0) || amount === 0) return 1 / target.count;
      return amount / target.total;
    };

    // Resolve one reconciliation row into its allocations. Independent ifs (not else-if) because a
    // single row can carry more than one link - see TARGET_FIELDS.
    const resolveAllocations = (re) => {
      const allocations = [];
      const blank = {
        reconciledTo: null,
        entityDetails: null,
        borrowerId: null,
        principalAmount: null,
        interestAmount: null,
        feesAmount: null,
        legAmount: 0,
        // Set when the FK is present but its target record is gone - flagged rather than
        // sniffed out of the reconciledTo label later
        isBroken: false
      };

      if (re.loan_transaction_id) {
        const loanTx = loanTxMap[re.loan_transaction_id];
        if (loanTx && !loanTx.is_deleted) {
          const loan = loanMap[loanTx.loan_id];
          const borrower = loan?.borrower_id ? borrowerMap[loan.borrower_id] : null;
          const share = shareOf(re, `loan:${re.loan_transaction_id}`);
          const alloc = {
            ...blank,
            reconciledTo: loanTx.type === 'Repayment' ? 'Loan Repayment' : 'Loan Disbursement',
            entityDetails: `${loan?.loan_number || '-'} - ${loan?.borrower_name || '-'}`,
            borrowerId: borrower?.unique_number || null,
            legAmount: Math.abs(parseFloat(loanTx.amount) || 0)
          };
          // Add breakdown for repayments
          if (loanTx.type === 'Repayment') {
            alloc.principalAmount = (loanTx.principal_applied || 0) * share;
            alloc.interestAmount = (loanTx.interest_applied || 0) * share;
            alloc.feesAmount = (loanTx.fees_applied ?? ((loanTx.deducted_fee || 0) + (loanTx.deducted_interest || 0))) * share;
          }
          allocations.push(alloc);
        } else {
          allocations.push({ ...blank, isBroken: true, reconciledTo: 'Loan Transaction (link broken)', entityDetails: 'Linked record not found' });
        }
      }

      if (re.investor_transaction_id) {
        const invTx = investorTxMap[re.investor_transaction_id];
        if (invTx) {
          const investor = investorMap[invTx.investor_id];
          allocations.push({
            ...blank,
            reconciledTo: invTx.type === 'capital_in' ? 'Investor Credit' : 'Investor Withdrawal',
            entityDetails: investor?.business_name || investor?.name || '-',
            legAmount: Math.abs(parseFloat(invTx.amount) || 0)
          });
        } else {
          allocations.push({ ...blank, isBroken: true, reconciledTo: 'Investor Transaction (link broken)', entityDetails: 'Linked record not found' });
        }
      }

      if (re.expense_id) {
        const expense = expenseMap[re.expense_id];
        if (expense) {
          allocations.push({
            ...blank,
            reconciledTo: 'Expense',
            entityDetails: expense.type_name || expenseTypeMap[expense.type_id] || 'Expense',
            legAmount: Math.abs(parseFloat(expense.amount) || 0)
          });
        } else {
          allocations.push({ ...blank, isBroken: true, reconciledTo: 'Expense (link broken)', entityDetails: 'Linked record not found' });
        }
      }

      if (re.interest_id) {
        const interest = interestMap[re.interest_id];
        if (interest) {
          const investor = investorMap[interest.investor_id];
          allocations.push({
            ...blank,
            reconciledTo: 'Investor Interest',
            entityDetails: investor?.business_name || investor?.name || '-',
            legAmount: Math.abs(parseFloat(interest.amount) || 0)
          });
        } else {
          allocations.push({ ...blank, isBroken: true, reconciledTo: 'Investor Interest (link broken)', entityDetails: 'Linked record not found' });
        }
      }

      if (re.other_income_id) {
        const income = otherIncomeMap[re.other_income_id];
        if (income) {
          allocations.push({
            ...blank,
            reconciledTo: 'Other Income',
            entityDetails: income.description || '-',
            legAmount: Math.abs(parseFloat(income.amount) || 0)
          });
        } else {
          allocations.push({ ...blank, isBroken: true, reconciledTo: 'Other Income (link broken)', entityDetails: 'Linked record not found' });
        }
      }

      if (allocations.length === 0 && re.reconciliation_type === 'offset') {
        allocations.push({ ...blank, reconciledTo: 'Offset (Funds Returned)', entityDetails: '-' });
      }

      // A transfer to one of our own accounts has no P&L entity to point at, so it would
      // otherwise fall through with zero allocations and be reported as orphaned - and its
      // full amount counted as unallocated. It is reconciled; it just nets to nothing.
      if (allocations.length === 0 && re.reconciliation_type === 'internal_transfer') {
        const transfer = internalTransferMap[re.internal_transfer_id];
        const account = transfer ? internalAccountMap[transfer.internal_account_id] : null;
        allocations.push({
          ...blank,
          reconciledTo: 'Internal Transfer',
          entityDetails: account?.name || transfer?.description || '-'
        });
      }

      // Divide the reconciled amount across the legs of this row by their own values, so a mixed
      // capital + interest investor withdrawal doesn't report its bank amount twice
      const reconAmount = parseFloat(re.amount);
      const legTotal = allocations.reduce((sum, a) => sum + a.legAmount, 0);
      allocations.forEach(a => {
        if (!Number.isFinite(reconAmount)) {
          a.amount = null;
        } else if (allocations.length === 1) {
          a.amount = reconAmount;
        } else if (legTotal > 0) {
          a.amount = reconAmount * (a.legAmount / legTotal);
        } else {
          a.amount = reconAmount / allocations.length;
        }
      });

      return allocations;
    };

    return bankStatements
      .filter(bs => {
        const date = new Date(bs.statement_date);
        return date >= from && date <= to;
      })
      // Sorted per bank entry, before the flatMap, so an entry's allocation lines stay grouped
      // beneath it whichever direction the accountant reads the period in
      .sort((a, b) => {
        const diff = new Date(a.statement_date) - new Date(b.statement_date);
        return sortOrder === 'asc' ? diff : -diff;
      })
      .flatMap(bs => {
        const recons = reconByBankId[bs.id] || [];
        const allocations = recons.flatMap(resolveAllocations);

        // Does this entry hold up against "every transaction is matched to something"?
        const verdict = classifyBankEntry({
          amount: bs.amount,
          isReconciled: bs.is_reconciled,
          isUnreconcilable: bs.is_unreconcilable,
          unreconcilableReason: bs.unreconcilable_reason,
          allocationCount: allocations.length,
          brokenCount: allocations.filter(a => a.isBroken).length
        });

        const base = {
          bankEntryId: bs.id,
          bankReference: bs.external_reference || null,
          date: bs.statement_date,
          description: bs.description,
          isReconciled: bs.is_reconciled,
          // Carried on every line of a split block so the whole block renders consistently
          matchStatus: verdict.status,
          matchReason: verdict.reason,
          // Notes show unreconcilable reason (for entries that couldn't be reconciled)
          notes: bs.unreconcilable_reason || null,
          splitCount: allocations.length
        };

        // The bank entry's own movement is stated once, on its first line only, so that summing
        // the Amount column still gives the bank movement however many allocations there are
        const firstLine = {
          isFirstLine: true,
          isContinuation: false,
          amount: bs.amount,
          // The part of the bank movement this entry failed to account for - like amount, it
          // belongs to the bank entry, so it is stated once on the first line
          unallocatedAmount: verdict.residual,
          type: bs.amount >= 0 ? 'Credit' : 'Debit'
        };

        // Unreconciled, or a plain 1:1 match - a single row
        if (allocations.length <= 1) {
          const alloc = allocations[0];
          return [{
            ...base,
            ...firstLine,
            id: bs.id,
            splitCount: 1,
            // A link to a deleted record accounts for nothing. Everything else reports the bank
            // movement: reconciliation_entries.amount cannot be used here, because a net receipt
            // group stores the full transaction amount on every member line and would double count
            allocatedAmount: !alloc ? null
              : alloc.isBroken ? null
              : bs.amount,
            reconciledTo: alloc?.reconciledTo || null,
            entityDetails: alloc?.entityDetails || null,
            borrowerId: alloc?.borrowerId || null,
            principalAmount: alloc?.principalAmount ?? null,
            interestAmount: alloc?.interestAmount ?? null,
            feesAmount: alloc?.feesAmount ?? null
          }];
        }

        // Split across several transactions. Most writers store reconciliation_entries.amount as a
        // positive magnitude, but the net receipt path keeps the sign - so only trust the stored
        // signs when they already add up to the bank movement.
        const bankSign = bs.amount < 0 ? -1 : 1;
        const hasAmounts = allocations.every(a => Number.isFinite(a.amount));
        const signedSum = allocations.reduce((sum, a) => sum + (a.amount || 0), 0);
        const signsAreMeaningful = hasAmounts && Math.abs(signedSum - bs.amount) < 0.01;

        return allocations.map((alloc, index) => {
          let allocatedAmount;
          if (alloc.isBroken) {
            // Its target is gone, so this leg accounts for nothing
            allocatedAmount = null;
          } else if (!hasAmounts) {
            allocatedAmount = bs.amount / allocations.length;
          } else if (signsAreMeaningful) {
            allocatedAmount = alloc.amount;
          } else {
            allocatedAmount = bankSign * Math.abs(alloc.amount);
          }

          return {
            ...base,
            ...(index === 0 ? firstLine : { isFirstLine: false, isContinuation: true, amount: null, unallocatedAmount: null, type: null }),
            id: `${bs.id}:${index}`,
            allocatedAmount,
            reconciledTo: alloc.reconciledTo,
            entityDetails: alloc.entityDetails,
            borrowerId: alloc.borrowerId,
            principalAmount: alloc.principalAmount,
            interestAmount: alloc.interestAmount,
            feesAmount: alloc.feesAmount
          };
        });
      });
  }, [bankStatements, fromDate, toDate, sortOrder, reconByBankId, allocatedByTarget, loanTxMap, loanMap, borrowerMap, investorTxMap, investorMap, expenseMap, expenseTypeMap, interestMap, otherIncomeMap, internalTransferMap, internalAccountMap]);

  // Summary stats - counts are per bank entry, and credits/debits sum the first line of each
  // entry (the only line carrying the bank movement), not every allocation row
  const summary = useMemo(() => summariseAccountantReport(reportData), [reportData]);

  // Which exception category the panel is showing; 'all' covers every actionable one
  const [exceptionFilter, setExceptionFilter] = useState('all');

  const visibleExceptions = useMemo(() => {
    if (exceptionFilter === MATCH_STATUS.UNRECONCILABLE) return summary.accepted;
    if (exceptionFilter !== 'all') return summary.exceptions.filter(r => r.matchStatus === exceptionFilter);
    // Nothing actionable but some accepted entries to review - show those rather than a blank table
    return summary.exceptionCount === 0 ? summary.accepted : summary.exceptions;
  }, [summary, exceptionFilter]);

  const handleExportPDF = async () => {
    setIsExporting(true);
    try {
      generateAccountantReportPDF(reportData, {
        fromDate,
        toDate,
        sortOrder,
        organization: currentOrganization
      });
    } finally {
      setIsExporting(false);
    }
  };

  const handleExportCSV = async () => {
    setIsExporting(true);
    try {
      generateAccountantReportCSV(reportData, { fromDate, toDate });
    } finally {
      setIsExporting(false);
    }
  };

  return (
    <div className="px-6 py-6 space-y-6">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">Accountant Report</h1>
          <p className="text-sm text-slate-500">Bank transactions with reconciliation details for your accountant</p>
        </div>
        <div className="flex gap-2">
          <Button
            variant="outline"
            onClick={handleExportCSV}
            disabled={isLoading || isExporting || reportData.length === 0}
          >
            {isExporting ? <Loader2 className="w-4 h-4 mr-2 animate-spin" /> : <FileSpreadsheet className="w-4 h-4 mr-2" />}
            Export CSV
          </Button>
          <Button
            onClick={handleExportPDF}
            disabled={isLoading || isExporting || reportData.length === 0}
          >
            {isExporting ? <Loader2 className="w-4 h-4 mr-2 animate-spin" /> : <FileDown className="w-4 h-4 mr-2" />}
            Export PDF
          </Button>
        </div>
      </div>

      {/* Date Range Filters */}
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-base flex items-center gap-2">
            <Calendar className="w-4 h-4" />
            Report Period
          </CardTitle>
        </CardHeader>
        <CardContent>
          <div className="flex items-end gap-4">
            <div className="space-y-1.5">
              <Label htmlFor="from-date">From Date</Label>
              <Input
                id="from-date"
                type="date"
                value={fromDate}
                onChange={(e) => setFromDate(e.target.value)}
                className="w-44"
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="to-date">To Date</Label>
              <Input
                id="to-date"
                type="date"
                value={toDate}
                onChange={(e) => setToDate(e.target.value)}
                className="w-44"
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="sort-order">Date Order</Label>
              <Select value={sortOrder} onValueChange={setSortOrder}>
                <SelectTrigger id="sort-order" className="w-48">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="desc">Newest first (descending)</SelectItem>
                  <SelectItem value="asc">Oldest first (ascending)</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="text-sm text-slate-500">
              {summary.total} transactions in selected period
              {reportData.length !== summary.total && ` (${reportData.length} allocation lines)`}
            </div>
          </div>
          <DateRangePresetButtons
            fromDate={fromDate}
            toDate={toDate}
            onSelect={(preset) => { setFromDate(preset.from); setToDate(preset.to); }}
            className="mt-4"
          />
        </CardContent>
      </Card>

      {/* Summary Cards */}
      <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-4">
        <Card>
          <CardContent className="pt-4">
            <p className="text-xs text-slate-500 uppercase tracking-wide">Total Transactions</p>
            <p className="text-2xl font-bold">{summary.total}</p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="pt-4">
            <p className="text-xs text-slate-500 uppercase tracking-wide">Total Credits</p>
            <p className="text-2xl font-bold text-emerald-600">{formatCurrency(summary.totalCredits)}</p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="pt-4">
            <p className="text-xs text-slate-500 uppercase tracking-wide">Total Debits</p>
            <p className="text-2xl font-bold text-red-600">{formatCurrency(summary.totalDebits)}</p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="pt-4">
            <p className="text-xs text-slate-500 uppercase tracking-wide">Net Movement</p>
            <p className={`text-2xl font-bold ${summary.netMovement >= 0 ? 'text-emerald-600' : 'text-red-600'}`}>
              {formatCurrency(summary.netMovement)}
            </p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="pt-4">
            <p className="text-xs text-slate-500 uppercase tracking-wide">Allocated</p>
            <p className="text-2xl font-bold">{formatCurrency(summary.totalAllocated)}</p>
            {/* Credits and debits stated apart - netting them let an unmatched credit and an
                equal unmatched debit cancel out to nothing */}
            {summary.exceptionCount === 0 ? (
              <p className="text-xs text-slate-400">Nothing unallocated</p>
            ) : (
              <>
                <p className="text-xs text-amber-600">
                  +{formatCurrency(summary.unallocatedCredits)} / -{formatCurrency(summary.unallocatedDebits)} unallocated
                </p>
                <p className="text-xs text-slate-400">
                  across {summary.exceptionCount} {summary.exceptionCount === 1 ? 'entry' : 'entries'}
                </p>
              </>
            )}
          </CardContent>
        </Card>
        <Card>
          <CardContent className="pt-4">
            <p className="text-xs text-slate-500 uppercase tracking-wide">Accounted For</p>
            <p className="text-2xl font-bold">{summary.accountedPercent}%</p>
            <p className="text-xs text-slate-400">{summary.accountedCount} of {summary.total}</p>
            {summary.acceptedCount > 0 && (
              <p className="text-xs text-slate-400">incl. {summary.acceptedCount} unreconcilable</p>
            )}
          </CardContent>
        </Card>
      </div>

      {/* Exceptions - the entries that break "every transaction is matched to something" */}
      {!isLoading && reportData.length > 0 && (
        summary.exceptionCount === 0 && summary.acceptedCount === 0 ? (
          <Card className="border-emerald-200 bg-emerald-50/50">
            <CardContent className="py-3 flex items-center gap-2 text-sm text-emerald-800">
              <CheckCircle2 className="w-4 h-4 text-emerald-600" />
              All {summary.total} bank transactions in the period are matched.
            </CardContent>
          </Card>
        ) : (
          <Card className={summary.exceptionCount > 0 ? 'border-amber-300' : undefined}>
            <CardHeader className="pb-3">
              <CardTitle className="text-base flex items-center gap-2">
                {summary.exceptionCount > 0
                  ? <AlertCircle className="w-4 h-4 text-amber-500" />
                  : <CheckCircle2 className="w-4 h-4 text-emerald-600" />}
                Unmatched &amp; Exceptions
              </CardTitle>
              <p className="text-sm text-slate-500">
                {summary.exceptionCount > 0 ? (
                  <>
                    {summary.exceptionCount} of {summary.total} bank {summary.exceptionCount === 1 ? 'entry is' : 'entries are'} not
                    matched — +{formatCurrency(summary.unallocatedCredits)} credits / -{formatCurrency(summary.unallocatedDebits)} debits
                    ({formatCurrency(summary.unallocatedGross)} gross)
                  </>
                ) : (
                  <>All {summary.total} bank transactions are accounted for.</>
                )}
                {summary.acceptedCount > 0 && (
                  <>{summary.exceptionCount > 0 ? ', plus ' : ' '}{summary.acceptedCount} marked unreconcilable</>
                )}
              </p>
            </CardHeader>
            <CardContent>
              <div className="flex flex-wrap gap-2 mb-4">
                {summary.exceptionCount > 0 && (
                  <Badge
                    variant={exceptionFilter === 'all' ? 'default' : 'outline'}
                    className="cursor-pointer"
                    onClick={() => setExceptionFilter('all')}
                  >
                    All ({summary.exceptionCount})
                  </Badge>
                )}
                {EXCEPTION_ORDER.filter(status => summary.byStatus[status].count > 0).map(status => (
                  <Badge
                    key={status}
                    variant={exceptionFilter === status ? 'default' : 'outline'}
                    className="cursor-pointer"
                    onClick={() => setExceptionFilter(status)}
                  >
                    {MATCH_STATUS_META[status].label} ({summary.byStatus[status].count})
                  </Badge>
                ))}
                {summary.acceptedCount > 0 && (
                  <Badge
                    variant={exceptionFilter === MATCH_STATUS.UNRECONCILABLE ? 'default' : 'outline'}
                    className="cursor-pointer"
                    onClick={() => setExceptionFilter(MATCH_STATUS.UNRECONCILABLE)}
                  >
                    Unreconcilable — accepted ({summary.acceptedCount})
                  </Badge>
                )}
              </div>

              <div className="overflow-x-auto">
                <Table>
                  <TableHeader>
                    <TableRow className="bg-slate-50">
                      <TableHead className="w-24">Date</TableHead>
                      <TableHead className="w-32">Bank Reference</TableHead>
                      <TableHead className="min-w-[200px]">Description</TableHead>
                      {/* No Allocated / Unallocated columns: an exception accounts for none of
                          its movement, so both would just restate Amount */}
                      <TableHead className="w-28 text-right">Amount</TableHead>
                      <TableHead className="w-36">Category</TableHead>
                      <TableHead className="min-w-[200px]">Reason</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {visibleExceptions.map(row => (
                      <TableRow key={row.bankEntryId} className={MATCH_STATUS_META[row.matchStatus].rowClass}>
                        <TableCell className="font-mono text-sm">
                          {format(new Date(row.date), 'dd/MM/yyyy')}
                        </TableCell>
                        <TableCell
                          className="font-mono text-xs text-slate-400 max-w-[130px] truncate"
                          title={row.bankReference || undefined}
                        >
                          {row.bankReference || '-'}
                        </TableCell>
                        <TableCell className="max-w-[300px] text-sm truncate" title={row.description}>
                          {row.description}
                        </TableCell>
                        <TableCell className={`text-right font-mono text-sm ${row.amount >= 0 ? 'text-emerald-600' : 'text-red-600'}`}>
                          {formatCurrency(row.amount)}
                        </TableCell>
                        <TableCell>
                          <Badge variant={MATCH_STATUS_META[row.matchStatus].badge} className="text-xs">
                            {MATCH_STATUS_META[row.matchStatus].label}
                          </Badge>
                        </TableCell>
                        <TableCell className="text-xs text-slate-500 max-w-[260px] truncate" title={row.matchReason || undefined}>
                          {row.matchReason || '-'}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            </CardContent>
          </Card>
        )
      )}

      {/* Transactions Table */}
      <Card>
        <CardContent className="p-0">
          {isLoading ? (
            <div className="flex items-center justify-center py-12">
              <Loader2 className="w-6 h-6 animate-spin text-slate-400" />
              <span className="ml-2 text-slate-500">Loading transactions...</span>
            </div>
          ) : reportData.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-12 text-slate-500">
              <AlertCircle className="w-8 h-8 mb-2" />
              <p>No transactions found in the selected date range</p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow className="bg-slate-50">
                    <TableHead className="w-24">Date</TableHead>
                    <TableHead className="w-32">Bank Reference</TableHead>
                    <TableHead className="min-w-[200px]">Description</TableHead>
                    <TableHead className="w-28 text-right">Amount</TableHead>
                    <TableHead className="w-28 text-right">Allocated</TableHead>
                    <TableHead className="w-20">Type</TableHead>
                    <TableHead className="w-36">Reconciled To</TableHead>
                    <TableHead className="min-w-[180px]">Entity Details</TableHead>
                    <TableHead className="w-24">Borrower ID</TableHead>
                    <TableHead className="w-24 text-right">Principal</TableHead>
                    <TableHead className="w-24 text-right">Interest</TableHead>
                    <TableHead className="w-24 text-right">Fees</TableHead>
                    <TableHead className="min-w-[150px]">Unreconcilable Reason</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {reportData.map((row) => (
                    <TableRow
                      key={row.id}
                      className={`${MATCH_STATUS_META[row.matchStatus].rowClass} ${row.isContinuation ? 'border-l-2 border-l-slate-200' : ''}`}
                    >
                      <TableCell className="font-mono text-sm">
                        {row.isContinuation ? '' : format(new Date(row.date), 'dd/MM/yyyy')}
                      </TableCell>
                      <TableCell
                        className={`font-mono text-xs max-w-[130px] truncate ${row.isContinuation ? 'text-slate-300' : 'text-slate-400'}`}
                        title={row.bankReference || undefined}
                      >
                        {row.bankReference || '-'}
                      </TableCell>
                      <TableCell className="max-w-[300px] text-sm" title={row.description}>
                        <div className={`flex items-center gap-1.5 ${row.isContinuation ? 'pl-6 text-slate-500' : ''}`}>
                          {row.isContinuation && <span className="shrink-0 text-slate-400">↳</span>}
                          <span className="truncate">{row.description}</span>
                        </div>
                      </TableCell>
                      <TableCell className={`text-right font-mono text-sm ${row.amount === null ? 'text-slate-300' : row.amount >= 0 ? 'text-emerald-600' : 'text-red-600'}`}>
                        {row.amount === null ? '—' : (
                          <span className="inline-flex items-center gap-1.5">
                            {row.splitCount > 1 && (
                              <span className="text-[10px] font-sans text-slate-400" title={`Split across ${row.splitCount} transactions`}>
                                split {row.splitCount}
                              </span>
                            )}
                            {formatCurrency(row.amount)}
                          </span>
                        )}
                      </TableCell>
                      <TableCell className={`text-right font-mono text-sm ${row.allocatedAmount === null ? 'text-slate-300' : 'text-slate-600'}`}>
                        {row.allocatedAmount === null ? '—' : formatCurrency(row.allocatedAmount)}
                      </TableCell>
                      <TableCell>
                        {row.type && (
                          <Badge variant={row.type === 'Credit' ? 'default' : 'secondary'} className="text-xs">
                            {row.type}
                          </Badge>
                        )}
                      </TableCell>
                      <TableCell>
                        {/* Driven by the match verdict, not the is_reconciled flag - the flag is
                            set on orphaned entries too, which is what used to give them a tick */}
                        {row.matchStatus === MATCH_STATUS.MATCHED ? (
                          <div className="flex items-center gap-1">
                            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-500" />
                            <span className="text-xs text-slate-600">{row.reconciledTo || 'Matched'}</span>
                          </div>
                        ) : (
                          <Badge
                            variant={MATCH_STATUS_META[row.matchStatus].badge}
                            className="text-xs"
                            title={row.matchReason || undefined}
                          >
                            {MATCH_STATUS_META[row.matchStatus].label}
                          </Badge>
                        )}
                      </TableCell>
                      <TableCell className="text-sm text-slate-600 max-w-[200px] truncate" title={row.entityDetails}>
                        {row.entityDetails || '-'}
                      </TableCell>
                      <TableCell className="text-sm font-mono text-slate-500">
                        {row.borrowerId || '-'}
                      </TableCell>
                      <TableCell className="text-right font-mono text-sm text-slate-600">
                        {row.principalAmount !== null ? formatCurrency(row.principalAmount) : '-'}
                      </TableCell>
                      <TableCell className="text-right font-mono text-sm text-slate-600">
                        {row.interestAmount !== null ? formatCurrency(row.interestAmount) : '-'}
                      </TableCell>
                      <TableCell className="text-right font-mono text-sm text-slate-600">
                        {row.feesAmount !== null && row.feesAmount > 0 ? formatCurrency(row.feesAmount) : '-'}
                      </TableCell>
                      <TableCell className="text-xs text-slate-500 max-w-[200px] truncate" title={row.notes}>
                        {row.notes || '-'}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
