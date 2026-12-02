/**
 * InternalAccounts - the organisation's own accounts (savings pots, reserves) and the
 * money sitting in each.
 *
 * These are not investors and not expenses. Money moved into a pot has not left the
 * business, so transfers do not appear in the accountant or income & expenditure reports -
 * those balances are simply where some of the cash currently is.
 *
 * Interest is the exception, and the reason this page can import a statement. A pot that
 * pays interest is earning money that never passes through the current account, so it
 * never reaches the bank feed and so never reaches the books. Importing the pot's own
 * statement is the only way to see it: transfers on it are already recorded from the
 * current account's side and are skipped, and the interest is added here and booked as
 * income. See PotStatementImportDialog.
 */

import { useState, useMemo } from 'react';
import { api } from '@/api/dataClient';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useOrganization } from '@/lib/OrganizationContext';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Card, CardContent } from '@/components/ui/card';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import { Plus, PiggyBank, Edit, Trash2, ArrowDownLeft, ArrowUpRight, Upload, Percent,
         CheckCircle2, AlertTriangle } from 'lucide-react';
import { format } from 'date-fns';
import { toast } from 'sonner';
import { formatCurrency } from '@/components/loan/LoanCalculator';
import EmptyState from '@/components/ui/EmptyState';
import {
  internalAccountBalances,
  internalAccountInterestTotal,
  internalAccountTotals
} from '@/lib/internalAccounts';
import PotStatementImportDialog from '@/components/internal-accounts/PotStatementImportDialog';
import { deletePotInterest } from '@/lib/reconciliation/reconcileHandler';

const EMPTY_FORM = { name: '', description: '', match_keyword: '' };

export default function InternalAccounts() {
  const { currentOrganization } = useOrganization();
  const queryClient = useQueryClient();

  const [isDialogOpen, setIsDialogOpen] = useState(false);
  const [editingAccount, setEditingAccount] = useState(null);
  const [formData, setFormData] = useState(EMPTY_FORM);
  const [selectedAccountId, setSelectedAccountId] = useState(null);
  const [importingAccount, setImportingAccount] = useState(null);

  const { data: accounts = [], isLoading } = useQuery({
    queryKey: ['internal-accounts', currentOrganization?.id],
    queryFn: () => api.entities.InternalAccount.list('name'),
    enabled: !!currentOrganization
  });

  const { data: transfers = [] } = useQuery({
    queryKey: ['internal-transfers', currentOrganization?.id],
    queryFn: () => api.entities.InternalTransfer.list('-date'),
    enabled: !!currentOrganization
  });

  const balances = useMemo(() => internalAccountBalances(transfers), [transfers]);
  const totalHeld = useMemo(
    () => [...balances.values()].reduce((sum, v) => sum + v, 0),
    [balances]
  );

  const selectedAccount = accounts.find(a => a.id === selectedAccountId) || null;
  const selectedTransfers = useMemo(
    () => transfers.filter(t => t.internal_account_id === selectedAccountId),
    [transfers, selectedAccountId]
  );
  const selectedTotals = useMemo(
    () => internalAccountTotals(transfers, selectedAccountId),
    [transfers, selectedAccountId]
  );
  const selectedInterest = useMemo(
    () => internalAccountInterestTotal(transfers, selectedAccountId),
    [transfers, selectedAccountId]
  );

  const invalidate = () => {
    queryClient.invalidateQueries({ queryKey: ['internal-accounts'] });
    queryClient.invalidateQueries({ queryKey: ['internal-transfers'] });
  };

  const closeDialog = () => {
    setIsDialogOpen(false);
    setEditingAccount(null);
    setFormData(EMPTY_FORM);
  };

  const saveMutation = useMutation({
    mutationFn: ({ id, data }) =>
      id ? api.entities.InternalAccount.update(id, data) : api.entities.InternalAccount.create(data),
    onSuccess: () => {
      invalidate();
      closeDialog();
      toast.success(editingAccount ? 'Account updated' : 'Account created');
    },
    onError: (e) => toast.error(`Failed to save: ${e.message}`)
  });

  const deleteMutation = useMutation({
    mutationFn: (id) => api.entities.InternalAccount.delete(id),
    onSuccess: () => {
      invalidate();
      setSelectedAccountId(null);
      toast.success('Account deleted');
    },
    // The FK is ON DELETE RESTRICT, so the database refuses while transfers reference it.
    onError: () =>
      toast.error('Cannot delete an account that still has transfers against it. Unreconcile them first.')
  });

  // Transfers are removed by unreconciling the bank line that created them. Interest has
  // no bank line, so it is removed here - together with the income row it created, or the
  // P&L would keep income for money the pot no longer shows.
  const deleteInterestMutation = useMutation({
    mutationFn: (transfer) => deletePotInterest(transfer),
    onSuccess: () => {
      invalidate();
      toast.success('Interest removed, along with its income entry');
    },
    onError: (e) => toast.error(`Failed to remove: ${e.message}`)
  });

  const handleDeleteInterest = (transfer) => {
    const amount = formatCurrency(Math.abs(parseFloat(transfer.amount) || 0));
    if (window.confirm(
      `Remove ${amount} of interest dated ${transfer.date}?\n\nThe matching income entry will be removed too.`
    )) {
      deleteInterestMutation.mutate(transfer);
    }
  };

  const openNew = () => {
    setEditingAccount(null);
    setFormData(EMPTY_FORM);
    setIsDialogOpen(true);
  };

  const openEdit = (account) => {
    setEditingAccount(account);
    setFormData({
      name: account.name || '',
      description: account.description || '',
      match_keyword: account.match_keyword || ''
    });
    setIsDialogOpen(true);
  };

  const handleSave = () => {
    if (!formData.name.trim()) {
      toast.error('Name is required');
      return;
    }
    saveMutation.mutate({
      id: editingAccount?.id,
      data: {
        name: formData.name.trim(),
        description: formData.description.trim() || null,
        match_keyword: formData.match_keyword.trim() || null
      }
    });
  };

  const handleDelete = (account) => {
    const held = balances.get(account.id) ?? 0;
    const warning = Math.abs(held) > 0.01
      ? `\n\nIt currently holds ${formatCurrency(held)}.`
      : '';
    if (window.confirm(`Delete "${account.name}"?${warning}`)) {
      deleteMutation.mutate(account.id);
    }
  };

  return (
    <div className="p-4 md:p-6 space-y-6">
      {/* Header */}
      <div className="flex items-start justify-between gap-4 flex-wrap">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 flex items-center gap-2">
            <PiggyBank className="w-6 h-6 text-indigo-500" />
            Internal Accounts
          </h1>
          <p className="text-sm text-slate-500 mt-1 max-w-2xl">
            Your own savings pots and reserve accounts. Money moved here has not left the
            business, so transfers are excluded from income, expenditure and investor
            figures &mdash; these balances just show where the cash is sitting. Interest a
            pot earns is different: that is real income, and it is booked as such.
          </p>
        </div>
        <div className="flex items-center gap-4">
          {accounts.length > 0 && (
            <div className="text-right">
              <p className="text-xs text-slate-500">Total held</p>
              <p className="text-xl font-bold text-slate-900">{formatCurrency(totalHeld)}</p>
            </div>
          )}
          <Button onClick={openNew}>
            <Plus className="w-4 h-4 mr-1" />
            New Account
          </Button>
        </div>
      </div>

      {/* Accounts */}
      <Card>
        <CardContent className="p-0">
          {isLoading ? (
            <div className="p-6 text-center text-sm text-slate-500">Loading…</div>
          ) : accounts.length === 0 ? (
            <EmptyState
              icon={PiggyBank}
              title="No internal accounts yet"
              description="Add a savings pot or reserve account, then file transfers against it from Bank Reconciliation."
              action={<Button onClick={openNew}><Plus className="w-4 h-4 mr-1" />New Account</Button>}
            />
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Account</TableHead>
                  <TableHead>Bank description contains</TableHead>
                  <TableHead className="text-right">Movements</TableHead>
                  <TableHead className="text-right">Balance</TableHead>
                  <TableHead className="w-32"></TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {accounts.map(account => {
                  const balance = balances.get(account.id) ?? 0;
                  const totals = internalAccountTotals(transfers, account.id);
                  const isSelected = account.id === selectedAccountId;
                  return (
                    <TableRow
                      key={account.id}
                      className={`cursor-pointer ${isSelected ? 'bg-indigo-50' : ''}`}
                      onClick={() => setSelectedAccountId(isSelected ? null : account.id)}
                    >
                      <TableCell>
                        <div className="font-medium text-slate-900">{account.name}</div>
                        {account.description && (
                          <div className="text-xs text-slate-500">{account.description}</div>
                        )}
                      </TableCell>
                      <TableCell>
                        {account.match_keyword ? (
                          <Badge variant="outline" className="font-mono text-xs">
                            {account.match_keyword}
                          </Badge>
                        ) : (
                          <span className="text-xs text-slate-400">&mdash;</span>
                        )}
                      </TableCell>
                      <TableCell className="text-right text-sm text-slate-500">
                        {totals.count}
                      </TableCell>
                      <TableCell className={`text-right font-mono font-medium ${
                        balance < -0.01 ? 'text-red-600' : 'text-slate-900'
                      }`}>
                        {formatCurrency(balance)}
                        {/* Checked against the last statement, so a missed movement shows
                            up here instead of quietly understating the balance. */}
                        {account.last_statement_balance != null && (() => {
                          const stated = parseFloat(account.last_statement_balance) || 0;
                          const agrees = Math.abs(balance - stated) < 0.01;
                          return (
                            <div className={`text-[11px] font-sans font-normal flex items-center gap-1 justify-end mt-0.5 ${
                              agrees ? 'text-emerald-600' : 'text-amber-600'
                            }`}>
                              {agrees ? (
                                <><CheckCircle2 className="w-3 h-3" /> matches statement</>
                              ) : (
                                <>
                                  <AlertTriangle className="w-3 h-3" />
                                  bank said {formatCurrency(stated)}
                                </>
                              )}
                            </div>
                          );
                        })()}
                      </TableCell>
                      <TableCell onClick={(e) => e.stopPropagation()}>
                        <div className="flex items-center gap-1 justify-end">
                          <Button variant="ghost" size="icon" className="h-8 w-8"
                                  title="Import statement"
                                  onClick={() => setImportingAccount(account)}>
                            <Upload className="w-4 h-4" />
                          </Button>
                          <Button variant="ghost" size="icon" className="h-8 w-8"
                                  onClick={() => openEdit(account)}>
                            <Edit className="w-4 h-4" />
                          </Button>
                          <Button variant="ghost" size="icon" className="h-8 w-8 text-red-600"
                                  onClick={() => handleDelete(account)}>
                            <Trash2 className="w-4 h-4" />
                          </Button>
                        </div>
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      {/* Movements for the selected account */}
      {selectedAccount && (
        <Card>
          <CardContent className="p-0">
            <div className="flex items-center justify-between px-4 py-3 border-b">
              <div>
                <h2 className="font-semibold text-slate-900">{selectedAccount.name}</h2>
                <p className="text-xs text-slate-500">
                  {formatCurrency(selectedTotals.in)} in &middot;{' '}
                  {formatCurrency(selectedTotals.out)} out &middot;{' '}
                  {selectedInterest > 0 && (
                    <>
                      <span className="text-indigo-600">
                        {formatCurrency(selectedInterest)} interest
                      </span>
                      {' '}&middot;{' '}
                    </>
                  )}
                  <span className="font-medium text-slate-700">
                    {formatCurrency(selectedTotals.balance)} held
                  </span>
                </p>
              </div>
              <div className="flex items-center gap-1">
                <Button variant="outline" size="sm"
                        onClick={() => setImportingAccount(selectedAccount)}>
                  <Upload className="w-3.5 h-3.5 mr-1" />
                  Import statement
                </Button>
                <Button variant="ghost" size="sm" onClick={() => setSelectedAccountId(null)}>
                  Close
                </Button>
              </div>
            </div>
            {selectedTransfers.length === 0 ? (
              <div className="p-6 text-center text-sm text-slate-500">
                No movements yet. File a bank entry against this account from Bank
                Reconciliation, or import this pot&rsquo;s own statement to pick up its interest.
              </div>
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className="w-28">Date</TableHead>
                    <TableHead className="w-32">Direction</TableHead>
                    <TableHead>Description</TableHead>
                    <TableHead className="text-right w-32">Amount</TableHead>
                    <TableHead className="w-12"></TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {selectedTransfers.map(t => {
                    const isIn = t.direction !== 'out';
                    // Interest is money the pot made, not money moved from elsewhere, so
                    // it is labelled apart from a transfer even though it also comes in.
                    const isInterest = t.kind === 'interest';
                    return (
                      <TableRow key={t.id}>
                        <TableCell className="text-sm text-slate-600">
                          {t.date ? format(new Date(t.date), 'dd MMM yyyy') : '—'}
                        </TableCell>
                        <TableCell>
                          <span className={`inline-flex items-center gap-1 text-xs font-medium ${
                            isInterest ? 'text-violet-600' : isIn ? 'text-indigo-600' : 'text-emerald-600'
                          }`}>
                            {isInterest
                              ? <><Percent className="w-3.5 h-3.5" /> Interest</>
                              : isIn
                                ? <><ArrowDownLeft className="w-3.5 h-3.5" /> Into pot</>
                                : <><ArrowUpRight className="w-3.5 h-3.5" /> Back out</>}
                          </span>
                        </TableCell>
                        <TableCell className="text-sm text-slate-600 truncate max-w-md">
                          {t.description || '—'}
                        </TableCell>
                        <TableCell className={`text-right font-mono text-sm ${
                          isIn ? 'text-slate-900' : 'text-emerald-600'
                        }`}>
                          {isIn ? '+' : '−'}{formatCurrency(Math.abs(parseFloat(t.amount) || 0))}
                        </TableCell>
                        <TableCell>
                          {isInterest && (
                            <Button
                              variant="ghost" size="icon"
                              className="h-7 w-7 text-slate-400 hover:text-red-600"
                              title="Remove this interest and its income entry"
                              disabled={deleteInterestMutation.isPending}
                              onClick={() => handleDeleteInterest(t)}
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </Button>
                          )}
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            )}
          </CardContent>
        </Card>
      )}

      {/* Create / edit */}
      <Dialog open={isDialogOpen} onOpenChange={(open) => !open && closeDialog()}>
        <DialogContent>
          <DialogHeader className="space-y-1">
            <DialogTitle>{editingAccount ? 'Edit Account' : 'New Internal Account'}</DialogTitle>
          </DialogHeader>
          <div className="space-y-4">
            <div>
              <Label htmlFor="ia-name">Name</Label>
              <Input
                id="ia-name"
                value={formData.name}
                onChange={(e) => setFormData({ ...formData, name: e.target.value })}
                placeholder="e.g. Savings Pot"
              />
            </div>
            <div>
              <Label htmlFor="ia-keyword">Bank description contains</Label>
              <Input
                id="ia-keyword"
                value={formData.match_keyword}
                onChange={(e) => setFormData({ ...formData, match_keyword: e.target.value })}
                placeholder="e.g. SAVINGS POT"
              />
              <p className="text-xs text-slate-500 mt-1">
                Optional. If the bank puts a consistent label on these lines, enter it here and
                the account will be pre-selected when you reconcile one.
              </p>
            </div>
            <div>
              <Label htmlFor="ia-description">Description</Label>
              <Input
                id="ia-description"
                value={formData.description}
                onChange={(e) => setFormData({ ...formData, description: e.target.value })}
                placeholder="Optional note"
              />
            </div>
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <Button variant="outline" onClick={closeDialog}>Cancel</Button>
            <Button onClick={handleSave} disabled={saveMutation.isPending}>
              {editingAccount ? 'Save Changes' : 'Create Account'}
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      {/* Statement import */}
      {importingAccount && (
        <PotStatementImportDialog
          open={!!importingAccount}
          account={importingAccount}
          transfers={transfers}
          onClose={() => setImportingAccount(null)}
          onImported={invalidate}
        />
      )}
    </div>
  );
}
