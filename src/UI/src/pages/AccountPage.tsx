import { useEffect, useMemo, useRef, useState } from 'react';
import {
  currentMinimumBalance, minimumAmountError, minimumPercentage,
  moneyCents, parseMinimumAmount, sumMoney, totalAccountMinimum,
} from '../domain/accountMinimum';
import type { IncomeSourceRepository } from '../domain/incomeSourceRepository';
import type { BudgetRepository } from '../domain/budgetRepository';
import type { AccountRepository } from '../domain/accountRepository';
import type { IncomeSource } from '../domain/incomeSource';
import type { BudgetCategoryWithSubCategories } from '../domain/budget';
import { BankColumnVisibilityDialog } from '../components/BankColumnVisibilityDialog';
import {
  FinanceMoneyCellInput,
  FinanceTable,
  FinanceTableHeaderCell,
} from '../components/FinanceTable';
import { ProjectionPeriodControls } from '../components/ProjectionPeriodControls';
import { useLocalProjectionMonth } from '../hooks/useLocalProjectionMonth';
import {
  type Account,
  type AccountColumn,
  type AccountDraft,
  type AccountType,
  emptyAccountDraft,
  toAccountDraft,
} from '../domain/account';
import {
  activeAssignedIncomeSources, emptyProjectionRecord, isLedgerColumnActive,
  scheduledIncomeForMonth, type ScheduledIncomeTransaction, updateProjectionRecords,
} from '../domain/bankProjectionPeriod';
import {
  type ProjectionMode, type ProjectionMonth, calendarStart, createProjectionPeriod, formatProjectionMonth,
  monthDistance, projectionMonth, projectionMonthsFrom, recordMonthCode, yearOf,
} from '../domain/projectionPeriod';

type AccountPageProps = {
  incomeRepository: IncomeSourceRepository;
  budgetRepository: BudgetRepository;
  accountRepository: AccountRepository;
  defaultViewMode?: 'aggregate' | 'account';
};

const currencyFormatter = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
});
const accountSelectorMaxWidth = '100%';
const maxAccountNameLength = 100;
const maxAccountBalance = 999_999_999.99;
const accountTypeOrder: Record<AccountType, number> = {
  Checking: 0,
  Savings: 1,
  Investment: 2,
};
const accountTypeIcon = (type: AccountType) => {
  if (type === 'Checking') return 'payments';
  if (type === 'Investment') return 'show_chart';
  return 'savings';
};

const accountTypeIconColor = (type: AccountType) => {
  if (type === 'Checking') return '#d97706';
  if (type === 'Investment') return '#38bdf8';
  return '#a78bfa';
};

const createColumnId = (name: string) => {
  const base = name.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  return `${base || 'column'}-${crypto.randomUUID().slice(0, 6)}`;
};

const budgetCategoryColumnId = (categoryId: string) => `budget-category-${categoryId}`;

const budgetSubCategoryColumnId = (subCategoryId: string) => `budget-sub-category-${subCategoryId}`;

const formatMoney = (amount: number) => {
  if (amount < 0) {
    return `(${currencyFormatter.format(Math.abs(amount))})`;
  }
  if (amount === 0) {
    return '$   -   ';
  }
  return currencyFormatter.format(amount);
};

const parseMoneyInput = (value: string) => Number(value.replace(/[$,\s]/g, '')) || 0;

const legacyMonthlyNetIncome = (sources: IncomeSource[], monthCode: string): number => {
  let totalNet = 0;
  for (const source of sources) {
    if (source.paySchedule) continue;
    const period = source.periods.find((p) => {
      const startMonth = p.startDate.slice(0, 7);
      const endMonth = p.endDate ? p.endDate.slice(0, 7) : '9999-12';
      return startMonth <= monthCode && monthCode <= endMonth;
    });

    if (period) {
      const monthlyGross = period.yearlyGrossAmount / 12;
      const monthlyNet = monthlyGross * (period.netPercentage / 100);
      totalNet += monthlyNet;
    }
  }
  return Math.round(totalNet);
};

const creditForAccountRecord = (
  incomeSources: IncomeSource[],
  monthCode: string | undefined,
  account: Pick<Account, 'type' | 'startDate' | 'assignedIncomeSourceIds'>,
  savedCredit: number,
): number => {
  if (account.type === 'Savings') return Number(savedCredit) || 0;
  if (!monthCode) return savedCredit;
  if (monthCode < openingMonth(account)) return 0;
  const sources = activeAssignedIncomeSources(incomeSources, account.assignedIncomeSourceIds || []);
  return sumMoney(
    legacyMonthlyNetIncome(sources, monthCode),
    scheduledIncomeForMonth(sources, monthCode, account.startDate).total,
  );
};

const sortAccounts = (items: Account[]) =>
  [...items].sort((a, b) => {
    const typeDelta = accountTypeOrder[a.type] - accountTypeOrder[b.type];
    return typeDelta || a.name.localeCompare(b.name);
  });

const openingMonth = (account: Pick<Account, 'startDate'>) =>
  account.startDate?.slice(0, 7) || '2026-01';

const linkedSavingsRecords = (savings: Account, contributors: Pick<Account, 'monthlyRecords' | 'startDate'>[]) => {
  const transfers = new Map<string, number>();
  const savingsOpeningMonth = openingMonth(savings);
  for (const account of contributors) {
    const contributorOpeningMonth = openingMonth(account);
    for (const record of account.monthlyRecords) {
      const dateCode = recordMonthCode(record.month);
      if (dateCode && dateCode >= contributorOpeningMonth && dateCode >= savingsOpeningMonth && record.savings) {
        transfers.set(dateCode, sumMoney(transfers.get(dateCode) ?? 0, record.savings));
      }
    }
  }
  const months = new Set(transfers.keys());
  for (const record of savings.monthlyRecords) {
    const dateCode = recordMonthCode(record.month);
    if (dateCode) months.add(dateCode);
  }
  return updateProjectionRecords(
    savings.monthlyRecords,
    Array.from(months, (code) => projectionMonth(code)),
    (record, dateCode) => ({ ...record, savings: transfers.get(dateCode) ?? 0 }),
  );
};

type ComputedRecord = {
  month: string;
  dateCode: string;
  start: number;
  credit: number;
  scheduledIncome: number;
  scheduledTransactions: ScheduledIncomeTransaction[];
  additionalIncome: number;
  outflows: Record<string, number>;
  expenses: number;
  subtotal: number;
  invest: number;
  savings: number;
  net: number;
};

type ColumnModalMode = 'custom' | 'budget';

const computeAccountRecords = (
  account: Account,
  incomeSources: IncomeSource[],
  firstMonth: string,
  lastMonth: string,
): Map<string, ComputedRecord> => {
  let currentStart = 0;
  const startCode = openingMonth(account);
  const assignedIncomeSources = activeAssignedIncomeSources(incomeSources, account.assignedIncomeSourceIds || []);
  const savedRecords = new Map(account.monthlyRecords.map((record) => [recordMonthCode(record.month), record]));
  const firstCalculatedMonth = startCode < firstMonth ? startCode : firstMonth;
  const computedRecords = new Map<string, ComputedRecord>();

  // Compute every month from the opening balance before taking the visible slice.
  const monthCount = monthDistance(firstCalculatedMonth, lastMonth) + 1;
  for (let offset = 0; offset < monthCount; offset += 1) {
    const { name, dateCode } = projectionMonth(firstCalculatedMonth, offset);
    const record = dateCode >= startCode ? savedRecords.get(dateCode) : undefined;
    const start = dateCode === startCode ? Number(account.startingBalance) || 0 : currentStart;
    const isSavings = account.type === 'Savings';
    const scheduled = dateCode >= startCode
      ? scheduledIncomeForMonth(assignedIncomeSources, dateCode, account.startDate)
      : { total: 0, transactions: [] };
    const credit = isSavings
      ? Number(record?.credit) || 0
      : dateCode >= startCode ? sumMoney(legacyMonthlyNetIncome(assignedIncomeSources, dateCode), scheduled.total) : 0;
    const separateScheduledIncome = isSavings ? scheduled.total : 0;
    const additionalIncome = account.type === 'Checking' ? Number(record?.additionalIncome) || 0 : 0;
    const outflows: Record<string, number> = {};
    let expenses = 0;

    account.columns.forEach((col) => {
      if (!isLedgerColumnActive(col, dateCode)) return;
      const val = Number(record?.outflows[col.id]) || 0;
      outflows[col.id] = val;
      expenses = sumMoney(expenses, val);
    });

    const invest = Number(record?.invest) || 0;
    const savings = Number(record?.savings) || 0;
    const net = sumMoney(start, credit, separateScheduledIncome, additionalIncome, -expenses, -invest, isSavings ? savings : -savings);
    currentStart = net;

    if (dateCode < firstMonth) continue;
    computedRecords.set(dateCode, {
      month: name,
      dateCode,
      start,
      credit,
      scheduledIncome: separateScheduledIncome,
      scheduledTransactions: scheduled.transactions,
      additionalIncome,
      outflows,
      expenses,
      subtotal:
        sumMoney(start, credit, separateScheduledIncome, additionalIncome, -expenses, isSavings ? savings : 0),
      invest,
      savings,
      net,
    });
  }
  return computedRecords;
};

export function AccountPage({
  incomeRepository,
  budgetRepository,
  accountRepository,
  defaultViewMode = 'aggregate',
}: AccountPageProps) {
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [incomeSources, setIncomeSources] = useState<IncomeSource[]>([]);
  const [budgetCategories, setBudgetCategories] = useState<BudgetCategoryWithSubCategories[]>([]);
  const [selectedAccountId, setSelectedAccountId] = useState<string | undefined>();
  const [isLoading, setIsLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | undefined>();
  const [loadAttempt, setLoadAttempt] = useState(0);
  const { currentMonthCode, refreshCurrentMonth } = useLocalProjectionMonth();

  const [viewMode, setViewMode] = useState<'aggregate' | 'account'>(defaultViewMode);
  const [periodMode, setPeriodMode] = useState<ProjectionMode>('calendar');
  const [selectedYear, setSelectedYear] = useState<number>();
  const currentYear = yearOf(currentMonthCode);
  const calendarYear = viewMode === 'account' ? selectedYear ?? currentYear : currentYear;
  const [hoveredMonth, setHoveredMonth] = useState<string | null>(null);
  const [showMinimumMigration, setShowMinimumMigration] = useState(() => {
    try { return localStorage.getItem('finance-companion-emergency-threshold') !== null; }
    catch { return false; }
  });
  const threshold = useMemo(() => totalAccountMinimum(accounts), [accounts]);
  const hasMinimum = threshold > 0;

  useEffect(() => {
    // Retire the legacy setting without consuming or distributing its value.
    try { localStorage.removeItem('finance-companion-emergency-threshold'); } catch { /* Storage may be disabled. */ }
  }, []);

  // Draft editing states
  const [draftAccount, setDraftAccount] = useState<Account>();
  const [isDirty, setIsDirty] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | undefined>();

  // Account modal state
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [modalAccountId, setModalAccountId] = useState<string | null>(null);
  const [modalDraft, setModalDraft] = useState<AccountDraft>(() => emptyAccountDraft());
  const [modalSaveError, setModalSaveError] = useState<string>();
  const modalOpener = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (!isModalOpen) return;
    return () => modalOpener.current?.focus();
  }, [isModalOpen]);
  const [isColumnModalOpen, setIsColumnModalOpen] = useState(false);
  const [isColumnVisibilityOpen, setIsColumnVisibilityOpen] = useState(false);
  const manageColumnsButton = useRef<HTMLButtonElement>(null);
  const [columnModalMode, setColumnModalMode] = useState<ColumnModalMode>('custom');
  const [newColumnName, setNewColumnName] = useState('');
  const [selectedBudgetCategoryId, setSelectedBudgetCategoryId] = useState('');
  const [selectedBudgetSubCategoryId, setSelectedBudgetSubCategoryId] = useState('');

  const isEditingAccount = modalAccountId !== null;
  const sortedAccounts = useMemo(
    () => sortAccounts(accounts).filter((account) => account.type !== 'Investment'),
    [accounts],
  );
  const assignedIncomeAccountBySourceId = useMemo(() => {
    const assignments = new Map<string, Account>();
    accounts.forEach((account) => {
      if (account.id === modalAccountId) return;
      (account.assignedIncomeSourceIds || []).forEach((sourceId) => {
        assignments.set(sourceId, account);
      });
    });
    return assignments;
  }, [accounts, modalAccountId]);
  const selectedBudgetCategory = useMemo(
    () => budgetCategories.find((category) => category.id === selectedBudgetCategoryId),
    [budgetCategories, selectedBudgetCategoryId],
  );
  const selectedBudgetSubCategory = useMemo(
    () =>
      selectedBudgetCategory?.subCategories.find(
        (subCategory) => subCategory.id === selectedBudgetSubCategoryId,
      ),
    [selectedBudgetCategory, selectedBudgetSubCategoryId],
  );
  const selectedBudgetAssociation = useMemo(() => {
    if (!selectedBudgetCategory) return undefined;

    if (selectedBudgetSubCategory) {
      return {
        columnId: budgetSubCategoryColumnId(selectedBudgetSubCategory.id),
        name: selectedBudgetSubCategory.name,
        monthlyAmount: selectedBudgetSubCategory.monthlyAmountUsd,
      };
    }

    return {
      columnId: budgetCategoryColumnId(selectedBudgetCategory.id),
      name: selectedBudgetCategory.name,
      monthlyAmount: selectedBudgetCategory.subCategories.reduce(
        (total, subCategory) => total + subCategory.monthlyAmountUsd,
        0,
      ),
    };
  }, [selectedBudgetCategory, selectedBudgetSubCategory]);
  const parsedModalBalance = Number(modalDraft.startingBalance);
  const isModalBalanceValid =
    modalDraft.startingBalance !== '' &&
    !Number.isNaN(parsedModalBalance) &&
    parsedModalBalance >= 0 &&
    parsedModalBalance <= maxAccountBalance;
  const modalMinimumError = useMemo(() => {
    try { parseMinimumAmount(modalDraft.minimumAmount); return undefined; }
    catch { return minimumAmountError; }
  }, [modalDraft.minimumAmount]);
  const isModalAccountValid =
    modalDraft.name.trim().length > 0 &&
    modalDraft.name.trim().length <= maxAccountNameLength &&
    isModalBalanceValid && !modalMinimumError;

  const openCreateAccountModal = () => {
    modalOpener.current = document.activeElement as HTMLElement;
    setModalAccountId(null);
    setModalDraft({
      ...emptyAccountDraft(),
      startDate: `${calendarStart(currentYear)}-01`,
      monthlyRecords: [],
    });
    setModalSaveError(undefined);
    setSaveError(undefined);
    setIsModalOpen(true);
  };

  const openEditAccountModal = (account: Account) => {
    modalOpener.current = document.activeElement as HTMLElement;
    setModalAccountId(account.id);
    setModalDraft(toAccountDraft(account));
    setModalSaveError(undefined);
    setSaveError(undefined);
    setIsModalOpen(true);
  };

  const resetAccountModal = () => {
    setModalAccountId(null);
    setModalDraft(emptyAccountDraft());
    setModalSaveError(undefined);
    setIsModalOpen(false);
  };
  const closeAccountModal = () => {
    if (!isSaving) resetAccountModal();
  };

  const openColumnModal = () => {
    setColumnModalMode('custom');
    setNewColumnName('');
    setSelectedBudgetCategoryId('');
    setSelectedBudgetSubCategoryId('');
    setIsColumnModalOpen(true);
  };

  const closeColumnModal = () => {
    setIsColumnModalOpen(false);
    setNewColumnName('');
    setSelectedBudgetCategoryId('');
    setSelectedBudgetSubCategoryId('');
  };

  const period = useMemo(
    () => createProjectionPeriod(currentMonthCode, calendarYear, periodMode),
    [currentMonthCode, calendarYear, periodMode],
  );
  const { months: projectionMonths, label: periodLabel } = period;
  const firstVisibleMonth = projectionMonths[0].dateCode;
  const lastVisibleMonth = projectionMonths[projectionMonths.length - 1];
  const firstComputedMonth = firstVisibleMonth < currentMonthCode ? firstVisibleMonth : currentMonthCode;
  const lastComputedMonth = lastVisibleMonth.dateCode > currentMonthCode ? lastVisibleMonth.dateCode : currentMonthCode;

  // Load all accounts, income sources, and budget categories.
  useEffect(() => {
    const loadAllData = async () => {
      setIsLoading(true);
      setLoadError(undefined);
      try {
        const [accts, sources, categories] = await Promise.all([
          accountRepository.listAccounts(),
          incomeRepository.listIncomeSources(),
          budgetRepository.listCategoriesWithSubCategories(),
        ]);
        const sorted = sortAccounts(accts);
        setAccounts(sorted);
        setIncomeSources(sources);
        setBudgetCategories(categories);
        setSelectedAccountId((prev) => prev ?? sorted.find((account) => account.type !== 'Investment')?.id);
      } catch {
        setLoadError('Failed to load required finance data. Try again.');
      } finally {
        setIsLoading(false);
      }
    };

    void loadAllData();
  }, [accountRepository, incomeRepository, budgetRepository, loadAttempt]);

  const selectedAccount = useMemo(
    () => sortedAccounts.find((a) => a.id === selectedAccountId),
    [sortedAccounts, selectedAccountId],
  );

  // Sync draft state on account switch
  useEffect(() => {
    if (!selectedAccount) return;
    setDraftAccount(selectedAccount);
    setNewColumnName('');
    setIsDirty(false);
    setSaveError(undefined);
  }, [selectedAccount]);

  // Check unsaved changes
  const ensureSavedBeforeSwitch = async (nextId: string) => {
    if (nextId === selectedAccountId) return;
    if (!isDirty) {
      setSelectedAccountId(nextId);
      return;
    }
    const ok = window.confirm('You have unsaved account changes. Save before switching?');
    if (!ok) return;
    if (await saveAccountChanges()) setSelectedAccountId(nextId);
  };

  const applySavedAccounts = (savedAccounts: Account[], targetAccountId: string) => {
    const savedIds = new Set(savedAccounts.map((account) => account.id));
    setAccounts((previous) => sortAccounts([
      ...previous.filter((account) => !savedIds.has(account.id)), ...savedAccounts,
    ]));
    setSelectedAccountId(targetAccountId);
  };

  const persistAccountDraft = async (draft: AccountDraft, accountId: string | null) => {
    const savingsAccount = draft.type === 'Checking' && draft.savingsAccountId
      ? accounts.find((account) => account.id === draft.savingsAccountId)
      : undefined;
    const savingsDraft = savingsAccount ? {
      ...toAccountDraft(savingsAccount),
      monthlyRecords: linkedSavingsRecords(savingsAccount, [
        draft,
        ...accounts.filter((account) =>
          account.id !== accountId && account.type === 'Checking' && account.savingsAccountId === savingsAccount.id),
      ]),
    } : undefined;
    if (accountId) {
      // The existing batch endpoint commits both linked ledgers together.
      const savedAccounts = savingsAccount && savingsDraft
        ? await accountRepository.updateAccountsBatch([
          { id: accountId, draft }, { id: savingsAccount.id, draft: savingsDraft },
        ])
        : [await accountRepository.updateAccount(accountId, draft)];
      return { savedAccounts, targetAccountId: accountId };
    }
    // For a linked creation, publish its minimum only with the linked batch.
    const created = await accountRepository.createAccount(savingsAccount ? { ...draft, minimumAmount: '' } : draft);
    if (!savingsAccount || !savingsDraft) return { savedAccounts: [created], targetAccountId: created.id };
    try {
      const savedAccounts = await accountRepository.updateAccountsBatch([
        { id: created.id, draft }, { id: savingsAccount.id, draft: savingsDraft },
      ]);
      return { savedAccounts, targetAccountId: created.id };
    } catch (error) {
      try { await accountRepository.deleteAccount(created.id); }
      catch {
        // Keep a failed compensation visible and retry it as an edit, avoiding duplicates.
        setModalAccountId(created.id);
        applySavedAccounts([created], created.id);
        throw new Error('Account was created without a minimum, but linked savings could not be saved. Retry Save Account to finish.');
      }
      throw error;
    }
  };

  const saveAccountChanges = async () => {
    if (!draftAccount || !selectedAccountId) return false;
    setIsSaving(true);
    setSaveError(undefined);
    try {
      const recordsPayload = draftAccount.monthlyRecords.map((r) => {
        return {
          ...r,
          credit: creditForAccountRecord(incomeSources, recordMonthCode(r.month), draftAccount, r.credit),
          outflows: ledgerColumns.reduce((acc, col) => {
            acc[col.id] = r.outflows[col.id] || 0;
            return acc;
          }, {} as Record<string, number>),
        };
      });

      const draftInput: AccountDraft = {
        name: draftAccount.name,
        type: draftAccount.type,
        startingBalance: String(draftAccount.startingBalance),
        minimumAmount: toAccountDraft(draftAccount).minimumAmount,
        startDate: draftAccount.startDate,
        yieldRate: String(draftAccount.yieldRate),
        assignedIncomeSourceIds: draftAccount.assignedIncomeSourceIds || [],
        savingsAccountId: draftAccount.savingsAccountId || '',
        investmentAccountType: draftAccount.investmentAccountType || 'Taxable',
        investmentBrokerage: draftAccount.investmentBrokerage || 'Fidelity',
        manageHoldings: draftAccount.manageHoldings ?? draftAccount.investmentAccountType !== '401k',
        yearlyContribution: String(draftAccount.yearlyContribution || 0),
        employerIncomeSourceId: draftAccount.employerIncomeSourceId || '',
        employerMatchRatePercent: String(draftAccount.employerMatchRatePercent || 0),
        employerMatchCapPercent: String(draftAccount.employerMatchCapPercent || 0),
        employerMatchStartDate: draftAccount.employerMatchStartDate || '',
        employerMatchAmount: String(draftAccount.employerMatchAmount || 0),
        employerMatchPercent: String(draftAccount.employerMatchPercent || 0),
        columns: ledgerColumns,
        monthlyRecords: recordsPayload,
      };
      const result = await persistAccountDraft(draftInput, selectedAccountId);
      applySavedAccounts(result.savedAccounts, result.targetAccountId);
      setIsDirty(false);
      return true;
    } catch {
      setSaveError('Failed to save account configurations. Try again.');
      return false;
    } finally {
      setIsSaving(false);
    }
  };

  const saveModalAccount = async () => {
    const name = modalDraft.name.trim();
    const balanceNum = Number(modalDraft.startingBalance);

    if (
      !name ||
      name.length > maxAccountNameLength ||
      Number.isNaN(balanceNum) ||
      modalDraft.startingBalance === '' ||
      balanceNum < 0 ||
      balanceNum > maxAccountBalance || modalMinimumError
    ) {
      return;
    }

    setIsSaving(true);
    setModalSaveError(undefined);

    try {
      const modalColumns = modalDraft.columns.filter((col) => !col.isDeleted);

      const startDate = modalDraft.startDate || `${calendarStart(currentYear)}-01`;
      const initialRecordsYear = Math.max(currentYear, yearOf(startDate));
      const records = isEditingAccount
        ? modalDraft.monthlyRecords
        : projectionMonthsFrom(calendarStart(initialRecordsYear)).map(emptyProjectionRecord);
      const previousType = accounts.find(({ id }) => id === modalAccountId)?.type;
      const convertingToSavings = modalDraft.type === 'Savings' && previousType === 'Checking';
      const creditAccount = { ...modalDraft, startDate };
      const recordsPayload = records.map((r) => {
        return {
          ...r,
          credit: creditForAccountRecord(
            incomeSources, recordMonthCode(r.month), creditAccount, convertingToSavings ? 0 : r.credit,
          ),
          outflows: modalColumns.reduce((acc, col) => {
            acc[col.id] = r.outflows[col.id] || 0;
            return acc;
          }, {} as Record<string, number>),
        };
      });

      const draftInput: AccountDraft = {
        name,
        type: modalDraft.type,
        startingBalance: String(balanceNum),
        minimumAmount: modalDraft.minimumAmount,
        startDate,
        yieldRate: String(Number(modalDraft.yieldRate) || 0),
        assignedIncomeSourceIds:
          modalDraft.type === 'Investment' ? [] : modalDraft.assignedIncomeSourceIds,
        savingsAccountId: modalDraft.type === 'Checking' ? modalDraft.savingsAccountId || '' : '',
        investmentAccountType:
          modalDraft.type === 'Investment' ? modalDraft.investmentAccountType : 'Taxable',
        investmentBrokerage:
          modalDraft.type === 'Investment' ? modalDraft.investmentBrokerage : 'Fidelity',
        manageHoldings:
          modalDraft.type === 'Investment'
            ? modalDraft.manageHoldings
            : false,
        yearlyContribution:
          modalDraft.type === 'Investment' ? String(Number(modalDraft.yearlyContribution) || 0) : '',
        employerIncomeSourceId:
          modalDraft.type === 'Investment' ? modalDraft.employerIncomeSourceId || '' : '',
        employerMatchRatePercent:
          modalDraft.type === 'Investment' ? String(Number(modalDraft.employerMatchRatePercent) || 0) : '',
        employerMatchCapPercent:
          modalDraft.type === 'Investment' ? String(Number(modalDraft.employerMatchCapPercent) || 0) : '',
        employerMatchStartDate:
          modalDraft.type === 'Investment' ? modalDraft.employerMatchStartDate || '' : '',
        employerMatchAmount:
          modalDraft.type === 'Investment' ? String(Number(modalDraft.employerMatchAmount) || 0) : '',
        employerMatchPercent:
          modalDraft.type === 'Investment'
            ? String(Math.min(Math.max(Number(modalDraft.employerMatchPercent) || 0, 0), 50))
            : '0',
        columns: modalColumns,
        monthlyRecords: recordsPayload,
      };

      const result = await persistAccountDraft(draftInput, modalAccountId);
      applySavedAccounts(result.savedAccounts, result.targetAccountId);
      resetAccountModal();
    } catch (error) {
      setModalSaveError(error instanceof Error && error.message.startsWith('Account was created')
        ? error.message
        : isEditingAccount ? 'Failed to update account. Try again.' : 'Failed to create account. Try again.');
    } finally {
      setIsSaving(false);
    }
  };

  const deleteAccount = async (id: string) => {
    if (id === selectedAccountId && isDirty) {
      const ok = window.confirm('Unsaved changes will be lost. Save before deleting?');
      if (ok) { if (!await saveAccountChanges()) return; }
      else return;
    }
    const ok = window.confirm('Are you sure you want to delete this account?');
    if (!ok) return;
    try {
      await accountRepository.deleteAccount(id);
      setAccounts((previous) => previous.filter((account) => account.id !== id));
      setSelectedAccountId((previous) => previous === id
        ? sortedAccounts.find((account) => account.id !== id)?.id
        : previous);
    } catch {
      setSaveError('Failed to delete account. Try again.');
    }
  };

  const updateCell = (
    month: ProjectionMonth,
    field: 'credit' | 'additionalIncome' | 'invest' | 'savings',
    value: string,
    fillDown = false,
  ) => {
    const amount = parseMoneyInput(value);
    const months = fillDown ? projectionMonths.filter((item) => item.dateCode >= month.dateCode) : [month];
    setDraftAccount((previous) => previous && {
      ...previous,
      monthlyRecords: updateProjectionRecords(previous.monthlyRecords, months, (record) => ({
        ...record,
        [field]: amount,
      })),
    });
    setIsDirty(true);
  };

  const updateOutflowCell = (month: ProjectionMonth, column: AccountColumn, value: string, fillDown = false) => {
    const amount = parseMoneyInput(value);
    const candidateMonths = fillDown ? projectionMonths.filter((item) => item.dateCode >= month.dateCode) : [month];
    const months = candidateMonths.filter(({ dateCode }) => isLedgerColumnActive(column, dateCode));
    if (!months.length) return;
    setDraftAccount((previous) => previous && {
      ...previous,
      monthlyRecords: updateProjectionRecords(previous.monthlyRecords, months, (record) => ({
        ...record,
        outflows: { ...record.outflows, [column.id]: amount },
      })),
    });
    setIsDirty(true);
  };

  const addAccountColumn = () => {
    if (!draftAccount) return false;
    const name = newColumnName.trim();
    if (!name) return false;

    const column = {
      id: createColumnId(name),
      name,
      icon: 'payments',
    };
    const monthlyRecords = draftAccount.monthlyRecords.map((record) => ({
      ...record,
      outflows: {
        ...record.outflows,
        [column.id]: 0,
      },
    }));

    setDraftAccount({
      ...draftAccount,
      columns: [...draftAccount.columns, column],
      monthlyRecords,
    });
    setNewColumnName('');
    setIsDirty(true);
    return true;
  };

  const associateBudgetSelectionToAccount = () => {
    if (!draftAccount || !selectedBudgetAssociation) return false;

    const existingColumn = draftAccount.columns.find(
      (column) => column.id === selectedBudgetAssociation.columnId,
    );
    const nextColumns = existingColumn
      ? draftAccount.columns.map((column) =>
          column.id === selectedBudgetAssociation.columnId
            ? { ...column, name: selectedBudgetAssociation.name, icon: 'payments', isDeleted: false }
            : column,
        )
      : [
          ...draftAccount.columns,
          {
            id: selectedBudgetAssociation.columnId,
            name: selectedBudgetAssociation.name,
            icon: 'payments',
          },
        ];
    const activeMonths = projectionMonths.filter(({ dateCode }) =>
      !existingColumn?.hiddenFromMonth || dateCode < existingColumn.hiddenFromMonth);
    const monthlyRecords = updateProjectionRecords(draftAccount.monthlyRecords, activeMonths, (record) => ({
      ...record,
      outflows: {
        ...record.outflows,
        [selectedBudgetAssociation.columnId]: selectedBudgetAssociation.monthlyAmount,
      },
    }));

    setDraftAccount({
      ...draftAccount,
      columns: nextColumns,
      monthlyRecords,
    });
    setIsDirty(true);
    return true;
  };

  const addColumnFromModal = () => {
    const didAdd =
      columnModalMode === 'custom'
        ? addAccountColumn()
        : associateBudgetSelectionToAccount();
    if (didAdd) {
      closeColumnModal();
    }
  };

  const moveAccountColumn = (columnId: string, direction: -1 | 1) => {
    if (!draftAccount) return;
    const visibleIndex = visibleColumns.findIndex((column) => column.id === columnId);
    const neighbor = visibleColumns[visibleIndex + direction];
    if (visibleIndex < 0 || !neighbor) return;
    const columns = [...draftAccount.columns];
    const index = columns.findIndex((column) => column.id === columnId);
    const nextIndex = columns.findIndex((column) => column.id === neighbor.id);

    const [column] = columns.splice(index, 1);
    columns.splice(nextIndex, 0, column);
    setDraftAccount({ ...draftAccount, columns });
    setIsDirty(true);
  };

  const closeColumnVisibility = () => {
    setIsColumnVisibilityOpen(false);
    manageColumnsButton.current?.focus();
  };

  const saveColumnVisibility = (hideMonths: Record<string, string>) => {
    closeColumnVisibility();
    if (!draftAccount) return;
    const columns = draftAccount.columns.map((column) => {
      if (column.isDeleted) return column;
      const hideMonth = hideMonths[column.id];
      return hideMonth === undefined || hideMonth === (column.hiddenFromMonth ?? '')
        ? column
        : { ...column, hiddenFromMonth: hideMonth || null };
    });
    if (columns.every((column, index) => column === draftAccount.columns[index])) return;
    setDraftAccount({ ...draftAccount, columns });
    setIsDirty(true);
  };

  const removeAccountColumn = (columnId: string) => {
    if (!draftAccount) return;
    const columns = draftAccount.columns.filter((column) => column.id !== columnId);
    const monthlyRecords = draftAccount.monthlyRecords.map((record) => {
      const outflows = { ...record.outflows };
      delete outflows[columnId];
      return {
        ...record,
        outflows,
      };
    });
    setDraftAccount({ ...draftAccount, columns, monthlyRecords });
    setIsDirty(true);
  };

  const toggleModalIncomeSource = (sourceId: string) => {
    const assigned = new Set(modalDraft.assignedIncomeSourceIds);
    if (assigned.has(sourceId)) {
      assigned.delete(sourceId);
    } else {
      assigned.add(sourceId);
    }
    setModalDraft({ ...modalDraft, assignedIncomeSourceIds: [...assigned] });
  };

  // Active columns are owned by the account so each account can keep a distinct ledger shape.
  const ledgerColumns = useMemo(() => {
    return (draftAccount?.columns || []).filter((col) => !col.isDeleted);
  }, [draftAccount]);
  const visibleColumns = ledgerColumns.filter((column) =>
    projectionMonths.some(({ dateCode }) => isLedgerColumnActive(column, dateCode)));
  const isSavingsLedger = draftAccount?.type === 'Savings';

  // Simulation calculations with dynamic balance realization and cascading
  const draftProjections = useMemo(
    () => draftAccount && computeAccountRecords(draftAccount, incomeSources, firstComputedMonth, lastComputedMonth),
    [draftAccount, incomeSources, firstComputedMonth, lastComputedMonth],
  );
  const computedRecords = useMemo(
    () => projectionMonths.flatMap(({ dateCode }) => draftProjections?.get(dateCode) ?? []),
    [draftProjections, projectionMonths],
  );
  const scheduledTransactions = computedRecords.flatMap((row) => row.scheduledTransactions);
  const showSavingsScheduledIncome = isSavingsLedger && scheduledTransactions.length > 0;
  const currentProjectionMonth = projectionMonth(currentMonthCode);
  const currentDraftProjection = draftProjections?.get(currentMonthCode);
  const minimumCurrentAmount = draftAccount?.id === selectedAccount?.id && draftAccount && currentDraftProjection
    ? currentMinimumBalance(draftAccount, [currentDraftProjection], [currentProjectionMonth], currentMonthCode)
    : undefined;
  const currentMonthLabel = new Date(`${currentMonthCode}-01T12:00:00`).toLocaleDateString('en-US', { month: 'long', year: 'numeric' });

  const savedProjectionStart = viewMode === 'aggregate' ? firstComputedMonth : currentMonthCode;
  const savedProjectionEnd = viewMode === 'aggregate' ? lastComputedMonth : currentMonthCode;
  const savedProjectionsByAccountId = useMemo(() => new Map(
    sortedAccounts.map((account) => [
      account.id,
      computeAccountRecords(account, incomeSources, savedProjectionStart, savedProjectionEnd),
    ]),
  ), [sortedAccounts, incomeSources, savedProjectionStart, savedProjectionEnd]);
  const currentBalanceByAccountId = useMemo(() => new Map(
    Array.from(savedProjectionsByAccountId, ([id, records]) => [id, records.get(currentMonthCode)?.net ?? 0]),
  ), [savedProjectionsByAccountId, currentMonthCode]);

  // Overall sums/averages for KPIs and Summary Table footer
  const summaryTotals = useMemo(() => {
    let creditSum = 0;
    let scheduledIncomeSum = 0;
    let expenseSum = 0;
    let investSum = 0;
    let savingsSum = 0;
    
    computedRecords.forEach((r) => {
      creditSum = sumMoney(creditSum, r.credit, r.additionalIncome);
      scheduledIncomeSum = sumMoney(scheduledIncomeSum, r.scheduledIncome);
      expenseSum += r.expenses;
      investSum += r.invest;
      savingsSum += r.savings;
    });

    return {
      creditSum,
      scheduledIncomeSum,
      expenseSum,
      investSum,
      savingsSum,
    };
  }, [computedRecords]);

  const totalMonthlyIncome = useMemo(() => {
    const activeSources = incomeSources.filter(({ status }) => status === 'Active');
    return sumMoney(
      legacyMonthlyNetIncome(activeSources, currentMonthCode),
      scheduledIncomeForMonth(activeSources, currentMonthCode).total,
    );
  }, [incomeSources, currentMonthCode]);

  const totalMonthlyBudget = useMemo(() => {
    let sum = 0;
    budgetCategories.forEach((cat) => {
      cat.subCategories.forEach((sub) => {
        sum += sub.monthlyAmountUsd;
      });
    });
    return sum;
  }, [budgetCategories]);

  const essentialMonthlyBudget = useMemo(() => {
    return budgetCategories.reduce(
      (total, category) => total + (category.isEssential
        ? category.subCategories.reduce((sum, subCategory) => sum + subCategory.monthlyAmountUsd, 0)
        : 0),
      0,
    );
  }, [budgetCategories]);

  const currentAggregateBalance = useMemo(() => {
    return sortedAccounts.reduce((sum, account) => {
      const balance = currentBalanceByAccountId.get(account.id) ?? 0;
      return sum + balance;
    }, 0);
  }, [sortedAccounts, currentBalanceByAccountId]);

  const monthlyAggregates = useMemo(() => {
    if (viewMode !== 'aggregate') return [];
    return projectionMonths.map((month) => {
      const contributions = sortedAccounts.map((account) => ({
        id: account.id,
        name: account.name,
        amount: savedProjectionsByAccountId.get(account.id)?.get(month.dateCode)?.net ?? 0,
      }));
      return {
        ...month,
        contributions,
        total: sumMoney(...contributions.map(({ amount }) => amount)),
      };
    });
  }, [viewMode, sortedAccounts, savedProjectionsByAccountId, projectionMonths]);

  const maxAggregateMonthTotal = useMemo(() => {
    return Math.max(...monthlyAggregates.map((m) => m.total), 0);
  }, [monthlyAggregates]);

  return (
    <main className="app-shell budget-shell">
      <header className="page-header compact-header">
        <div className="page-header-text">
          <h1>Bank Management</h1>
        </div>
      </header>

      {loadError ? (
        <div className="alert error-alert" role="alert">
          <span className="material-symbols-outlined" aria-hidden="true">error</span>
          <span>{loadError}</span>
          <button type="button" className="secondary-action" onClick={() => setLoadAttempt((attempt) => attempt + 1)}>Retry</button>
        </div>
      ) : null}

      {showMinimumMigration ? (
        <div className="alert" role="status">
          <p>Minimums are now configured per account. Set Account Minimum in each account’s settings; your previous emergency fund setting has not been applied.</p>
          <button type="button" className="secondary-action" aria-label="Dismiss account minimum notice" onClick={() => setShowMinimumMigration(false)}>Dismiss</button>
        </div>
      ) : null}

      {saveError && !isModalOpen ? (
        <div className="alert error-alert" role="alert">
          <span className="material-symbols-outlined" aria-hidden="true">error</span>
          <span>{saveError}</span>
        </div>
      ) : null}

      {/* View Mode Toggle */}
      <section className="toolbar projection-toolbar bank-view-toolbar" aria-label="Bank Management views and timeframe">
        <div className="filter-tabs" role="tablist" aria-label="Bank Management views">
          <button
            aria-selected={viewMode === 'aggregate'}
            className="filter-tab"
            role="tab"
            type="button"
            onClick={() => { refreshCurrentMonth(); setViewMode('aggregate'); }}
          >
            Bank Dashboard
          </button>
          <button
            aria-selected={viewMode === 'account'}
            className="filter-tab"
            role="tab"
            type="button"
            onClick={() => { refreshCurrentMonth(); setViewMode('account'); }}
          >
            Single Account View
          </button>
        </div>
        <ProjectionPeriodControls
          period={period}
          onCalendarYearChange={viewMode === 'account' ? setSelectedYear : undefined}
          onToggle={() => {
            refreshCurrentMonth();
            setHoveredMonth(null);
            setPeriodMode((current) => current === 'calendar' ? 'rolling' : 'calendar');
          }}
        />
      </section>

      {isLoading ? <p role="status">Loading accounts...</p> : loadError ? null : viewMode === 'aggregate' ? (
        <section className="aggregate-dashboard-workspace" aria-labelledby="bank-dashboard-heading" style={{ maxWidth: '100%', margin: '0 auto 40px auto' }}>
          <div className="bank-dashboard-header">
            <div>
              <h2 id="bank-dashboard-heading" style={{ fontSize: '1.25rem', fontFamily: 'var(--md-sys-font-display)', fontWeight: 800 }}>
                Bank Dashboard
              </h2>
              <p style={{ color: 'var(--md-sys-color-on-surface-variant)', fontSize: '0.9rem' }}>
                Combined view of all checking and savings accounts.
              </p>
            </div>
            <section className="bank-minimum-total" aria-labelledby="total-account-minimum-heading">
              <h3 id="total-account-minimum-heading">Total Account Minimum</h3>
              <strong>{currencyFormatter.format(threshold)}</strong>
              <p>Combined minimums for your checking and savings accounts. Edit minimums in account settings.</p>
              {!hasMinimum ? <p>No account minimums configured</p> : null}
            </section>
          </div>

          {/* Square Cards Grid */}
          <div style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))',
            gap: '20px',
            marginBottom: '32px'
          }}>
            {/* Card 1: Income Coverage Paradigm */}
            <div style={{
              border: '1.5px solid var(--md-sys-color-outline-variant)',
              borderRadius: 'var(--md-sys-shape-corner-m)',
              padding: '20px',
              backgroundColor: 'rgba(255, 255, 255, 0.015)',
              display: 'flex',
              flexDirection: 'column',
              justifyContent: 'space-between',
              minHeight: '168px'
            }}>
              <div>
                <span style={{ fontSize: '0.85rem', fontWeight: 600, color: 'var(--md-sys-color-on-surface-variant)', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
                  Income Coverage
                </span>
                <h3 style={{ fontSize: '1.6rem', fontWeight: 800, color: 'var(--md-sys-color-primary)', margin: '8px 0 4px 0' }}>
                  {totalMonthlyIncome > 0 
                    ? `${(currentAggregateBalance / totalMonthlyIncome).toFixed(1)} months` 
                    : 'N/A'}
                </h3>
                <span style={{ fontSize: '0.78rem', color: 'var(--md-sys-color-on-surface-variant)' }}>
                  Emergency fund multiple based on net monthly income.
                </span>
              </div>
              <div style={{ borderTop: '1px solid var(--md-sys-color-outline-variant)', paddingTop: '12px', display: 'flex', flexDirection: 'column', gap: '4px' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.8rem' }}>
                  <span style={{ color: 'var(--md-sys-color-on-surface-variant)' }}>Total Balance</span>
                  <span style={{ fontWeight: 'bold', fontFamily: 'Consolas, monospace' }}>{formatMoney(currentAggregateBalance)}</span>
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.8rem' }}>
                  <span style={{ color: 'var(--md-sys-color-on-surface-variant)' }}>Monthly Income</span>
                  <span style={{ fontWeight: 'bold', fontFamily: 'Consolas, monospace', color: '#34d399' }}>{formatMoney(totalMonthlyIncome)}</span>
                </div>
              </div>
            </div>

            {/* Card 2: Budget Coverage Paradigm */}
            <div style={{
              border: '1.5px solid var(--md-sys-color-outline-variant)',
              borderRadius: 'var(--md-sys-shape-corner-m)',
              padding: '20px',
              backgroundColor: 'rgba(255, 255, 255, 0.015)',
              display: 'flex',
              flexDirection: 'column',
              justifyContent: 'space-between',
              minHeight: '168px'
            }}>
              <div>
                <span style={{ fontSize: '0.85rem', fontWeight: 600, color: 'var(--md-sys-color-on-surface-variant)', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
                  Budget Coverage
                </span>
                <div className="bank-budget-coverage-metrics">
                  <div>
                    <span>Essential</span>
                    <strong>
                      {essentialMonthlyBudget > 0
                        ? `${(currentAggregateBalance / essentialMonthlyBudget).toFixed(1)} months`
                        : 'N/A'}
                    </strong>
                    <small>{formatMoney(essentialMonthlyBudget)} monthly</small>
                  </div>
                  <div>
                    <span>Total</span>
                    <strong>
                      {totalMonthlyBudget > 0
                        ? `${(currentAggregateBalance / totalMonthlyBudget).toFixed(1)} months`
                        : 'N/A'}
                    </strong>
                    <small>{formatMoney(totalMonthlyBudget)} monthly</small>
                  </div>
                </div>
              </div>
              <div style={{ borderTop: '1px solid var(--md-sys-color-outline-variant)', paddingTop: '12px', display: 'flex', flexDirection: 'column', gap: '4px' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.8rem' }}>
                  <span style={{ color: 'var(--md-sys-color-on-surface-variant)' }}>Total Balance</span>
                  <span style={{ fontWeight: 'bold', fontFamily: 'Consolas, monospace' }}>{formatMoney(currentAggregateBalance)}</span>
                </div>
              </div>
            </div>
          </div>

          <section className="passive-income-chart-section" aria-labelledby="aggregate-chart-heading" style={{ marginBottom: '32px' }}>
            <div className="passive-income-section-heading">
              <div>
                <h3 id="aggregate-chart-heading">Bank Monthly Projections</h3>
                <p className="bank-projection-period" id="aggregate-projection-period" aria-live="polite">{periodLabel}</p>
              </div>
              <span>
                {hasMinimum
                  ? 'Green: meets Total Account Minimum. Amber: below Total Account Minimum. Combined coverage does not mean each account meets its minimum.'
                  : 'No account minimums configured. Bars show projected balances without a minimum target.'}
              </span>
            </div>
            <div className="passive-income-chart" role="img" aria-label={`Aggregate bank balance projection by month. Current month: ${currentProjectionMonth.name}`} aria-describedby="aggregate-projection-period aggregate-minimum-description">
              <span className="sr-only" id="aggregate-minimum-description">
                {hasMinimum
                  ? `Total Account Minimum: ${currencyFormatter.format(threshold)}. Combined coverage does not mean each account meets its minimum.`
                  : 'No account minimums configured.'}
                {' '}{monthlyAggregates.map((month) => {
                  const balance = `${formatProjectionMonth(month)} ${currencyFormatter.format(month.total)}`;
                  if (!hasMinimum) return balance;
                  return `${balance}, ${moneyCents(month.total) >= moneyCents(threshold) ? 'meets' : 'below'} Total Account Minimum`;
                }).join('. ')}.
              </span>
              <div className="passive-income-y-axis">
                <span>{formatMoney(maxAggregateMonthTotal)}</span>
                <span>{formatMoney(maxAggregateMonthTotal / 2)}</span>
                <span>$0</span>
              </div>
              <div className="passive-income-bars bank-projection-bars">
                {monthlyAggregates.map((month) => {
                  const isAbove = moneyCents(month.total) >= moneyCents(threshold);
                  
                  const { contributions } = month;

                  const greenShades = ['#059669', '#10b981', '#34d399', '#6ee7b7', '#a7f3d0'];
                  const amberShades = ['#d97706', '#f59e0b', '#fbbf24', '#fcd34d', '#fde68a'];

                  const trackBorderColor = !hasMinimum ? 'var(--md-sys-color-outline-variant)' : isAbove
                    ? 'rgba(52, 211, 153, 0.42)'
                    : 'rgba(251, 191, 36, 0.42)';
                  const trackBgColor = !hasMinimum ? 'transparent' : isAbove
                    ? 'rgba(52, 211, 153, 0.04)'
                    : 'rgba(251, 191, 36, 0.04)';

                  const isHovered = hoveredMonth === month.dateCode;
                  const isCurrentMonth = month.dateCode === currentMonthCode;

                  return (
                    <div
                      className="passive-income-bar-item"
                      key={month.dateCode}
                      aria-current={isCurrentMonth ? 'date' : undefined}
                      onMouseEnter={() => setHoveredMonth(month.dateCode)}
                      onMouseLeave={() => setHoveredMonth(null)}
                      style={{ display: 'grid', gridTemplateRows: hasMinimum ? 'minmax(150px, 1fr) 20px 20px 32px' : 'minmax(150px, 1fr) 20px 20px', gap: '4px', textAlign: 'center', position: 'relative' }}
                    >
                      {/* Hover Tooltip Breakdown */}
                      {isHovered && (
                        <div className="bank-projection-breakdown" style={{
                          position: 'absolute',
                          left: '50%',
                          transform: 'translateX(-50%)',
                          marginBottom: '8px',
                          backgroundColor: 'var(--md-sys-color-surface-container-high)',
                          border: '1.5px solid var(--md-sys-color-outline-variant)',
                          borderRadius: 'var(--md-sys-shape-corner-s)',
                          padding: '8px 12px',
                          zIndex: 100,
                          width: '220px',
                          boxShadow: '0 4px 12px rgba(0,0,0,0.5)',
                          pointerEvents: 'none',
                        }}>
                          <div style={{ fontWeight: 'bold', fontSize: '0.75rem', marginBottom: '6px', borderBottom: '1px solid var(--md-sys-color-outline-variant)', paddingBottom: '4px', textAlign: 'left' }}>
                            {month.name} Breakdown
                          </div>
                          {contributions.map((contrib) => (
                            <div key={contrib.id} style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.7rem', gap: '8px', marginBottom: '3px' }}>
                              <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: '130px', textAlign: 'left' }}>
                                {contrib.name}
                              </span>
                              <span style={{ fontWeight: 'bold', fontFamily: 'Consolas, monospace' }}>
                                {formatMoney(contrib.amount)}
                              </span>
                            </div>
                          ))}
                          <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.7rem', fontWeight: 'bold', marginTop: '6px', borderTop: '1px solid var(--md-sys-color-outline-variant)', paddingTop: '4px' }}>
                            <span>Total</span>
                            <span>{formatMoney(month.total)}</span>
                          </div>
                        </div>
                      )}

                      <span 
                        className="passive-income-bar-track" 
                        aria-hidden="true"
                        style={{
                          borderColor: trackBorderColor,
                          backgroundColor: trackBgColor,
                          display: 'flex',
                          flexDirection: 'column-reverse',
                          alignItems: 'stretch'
                        }}
                      >
                        {contributions.map((contrib, idx) => {
                          const segmentHeight = maxAggregateMonthTotal > 0
                            ? (Math.max(contrib.amount, 0) / maxAggregateMonthTotal) * 100
                            : 0;
                          const segmentColor = !hasMinimum ? 'var(--md-sys-color-on-surface-variant)' : isAbove
                            ? greenShades[idx % greenShades.length]
                            : amberShades[idx % amberShades.length];

                          return (
                            <span
                              key={contrib.id}
                              style={{
                                height: `${segmentHeight}%`,
                                backgroundColor: segmentColor,
                                display: 'block',
                                transition: 'height var(--md-sys-motion-duration-short) var(--md-sys-motion-easing-standard)'
                              }}
                            />
                          );
                        })}
                      </span>
                      <strong style={{ fontSize: '0.68rem', fontFamily: 'Consolas, monospace' }}>
                        {formatMoney(month.total)}
                      </strong>
                      <span
                        className={isCurrentMonth ? 'bank-projection-current-label' : undefined}
                        style={{ color: isCurrentMonth ? '#38bdf8' : undefined, fontSize: '0.72rem', fontWeight: 800 }}
                      >
                        {month.name}
                      </span>
                      {hasMinimum ? <small className="bank-minimum-month-status">{isAbove ? 'Meets minimum' : 'Below minimum'}</small> : null}
                    </div>
                  );
                })}
              </div>
            </div>
          </section>

          <section style={{ border: '1.5px solid var(--md-sys-color-outline-variant)', borderRadius: 'var(--md-sys-shape-corner-m)', padding: '20px', backgroundColor: 'rgba(255, 255, 255, 0.005)' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px' }}>
              <h3 style={{ fontSize: '1.05rem', fontWeight: 800, margin: 0 }}>Account Balances Breakdown</h3>
              <button
                className="secondary-action"
                type="button"
                onClick={openCreateAccountModal}
                style={{ minHeight: '28px', padding: '0 10px', fontSize: '0.75rem', borderRadius: 'var(--md-sys-shape-corner-s)' }}
              >
                <span className="material-symbols-outlined" style={{ fontSize: '14px' }} aria-hidden="true">add</span>
                Add Account
              </button>
            </div>
            <div className="accounts-vertical-stack" role="list">
              {sortedAccounts.map((acc) => {
                const balance = currentBalanceByAccountId.get(acc.id) ?? 0;
                return (
                  <div
                    key={acc.id}
                    className="account-selector-item"
                    role="button"
                    tabIndex={0}
                    onClick={() => {
                      setSelectedAccountId(acc.id);
                      setViewMode('account');
                    }}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter' || event.key === ' ') {
                        event.preventDefault();
                        setSelectedAccountId(acc.id);
                        setViewMode('account');
                      }
                    }}
                  >
                    <div className="account-selector-item-left">
                      <span
                        className="material-symbols-outlined"
                        style={{ fontSize: '1.25rem', color: accountTypeIconColor(acc.type) }}
                        aria-hidden="true"
                      >
                        {accountTypeIcon(acc.type)}
                      </span>
                      <span className="account-selector-item-name">{acc.name}</span>
                      <span className="account-selector-item-type">({acc.type})</span>
                    </div>
                    <div className="account-selector-item-right">
                      <span className="account-selector-item-bal">
                        Current Balance: {formatMoney(balance)}
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>
          </section>
        </section>
      ) : (
        <section style={{ display: 'flex', flexDirection: 'column', gap: '8px', marginBottom: '20px' }} aria-label="Bank accounts selectors">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', maxWidth: accountSelectorMaxWidth }}>
            <span style={{ fontSize: '0.8rem', fontWeight: 'bold', textTransform: 'uppercase', color: '#d97706', letterSpacing: '0.05em' }}>
              Select Account
            </span>
            <button
              className="secondary-action"
              type="button"
              onClick={openCreateAccountModal}
              style={{ minHeight: '28px', padding: '0 10px', fontSize: '0.75rem', borderRadius: 'var(--md-sys-shape-corner-s)' }}
            >
              <span className="material-symbols-outlined" style={{ fontSize: '14px' }} aria-hidden="true">add</span>
              Add Account
            </button>
          </div>

          <div className="accounts-vertical-stack" role="list" style={{ maxWidth: accountSelectorMaxWidth }}>
            {isLoading ? (
              <div style={{ fontSize: '0.85rem', padding: '8px' }}>Loading accounts...</div>
            ) : sortedAccounts.length === 0 ? (
              <div style={{ fontSize: '0.85rem', padding: '8px', fontStyle: 'italic' }}>No accounts. Add one.</div>
            ) : (
              sortedAccounts.map((acc) => {
                const isSelected = acc.id === selectedAccountId;
                const balance = currentBalanceByAccountId.get(acc.id) ?? 0;
                
                return (
                  <div
                    key={acc.id}
                    className={isSelected ? 'account-selector-item active' : 'account-selector-item'}
                    onClick={() => void ensureSavedBeforeSwitch(acc.id)}
                    role="button"
                    tabIndex={0}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        void ensureSavedBeforeSwitch(acc.id);
                      }
                    }}
                    style={{ cursor: 'pointer' }}
                  >
                    <div className="account-selector-item-left">
                      <span className="material-symbols-outlined" style={{ fontSize: '1.25rem', color: accountTypeIconColor(acc.type) }}>
                        {accountTypeIcon(acc.type)}
                      </span>
                      <span className="account-selector-item-name">{acc.name}</span>
                      <span className="account-selector-item-type">({acc.type})</span>
                    </div>
                    <div className="account-selector-item-right">
                      <span className="account-selector-item-bal">Current Balance: {formatMoney(balance)}</span>
                      <button
                        className="link-button"
                        type="button"
                        aria-label={`Edit ${acc.name}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          openEditAccountModal(acc);
                        }}
                        style={{ minHeight: 'auto', padding: 0 }}
                      >
                        <span className="material-symbols-outlined" style={{ fontSize: '1.1rem' }}>edit</span>
                      </button>
                      <button
                        className="link-button link-button-danger"
                        type="button"
                        aria-label={`Delete ${acc.name}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          void deleteAccount(acc.id);
                        }}
                        style={{ minHeight: 'auto', padding: 0 }}
                      >
                        <span className="material-symbols-outlined" style={{ fontSize: '1.1rem' }}>close</span>
                      </button>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </section>
      )}

      {/* POP-UP MODAL: ADD ACCOUNT */}
      {isModalOpen && (
        <div className="modal-overlay" onClick={closeAccountModal}>
          <div className="modal-container" role="dialog" aria-modal="true" aria-labelledby="account-modal-heading" aria-describedby={modalSaveError ? 'account-modal-error' : undefined} onClick={(e) => e.stopPropagation()} onKeyDown={(event) => {
            if (event.key === 'Escape') { event.stopPropagation(); closeAccountModal(); }
            if (event.key === 'Tab') {
              event.stopPropagation();
              const controls = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('input:not(:disabled), select:not(:disabled), button:not(:disabled), [tabindex="0"]'));
              const first = controls[0];
              const last = controls[controls.length - 1];
              if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
              if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
            }
          }}>
            <h2 id="account-modal-heading">{isEditingAccount ? 'Edit Account' : 'Add New Account'}</h2>
            <p>Configure starting details for a checking or savings account.</p>
            {modalSaveError ? <p id="account-modal-error" role="alert">{modalSaveError}</p> : null}
            <div className="modal-form">
              <label className="field">
                <span>Account Name</span>
                <input
                  value={modalDraft.name}
                  onChange={(e) => setModalDraft({ ...modalDraft, name: e.target.value })}
                  placeholder="e.g. Liberty Federal Credit Union"
                  maxLength={maxAccountNameLength}
                  autoFocus
                />
              </label>
              
              <label className="field">
                <span>Account Type</span>
                <select
                  value={modalDraft.type}
                  onChange={(e) => {
                    const nextType = e.target.value as AccountType;
                    setModalDraft({
                      ...modalDraft,
                      type: nextType,
                      savingsAccountId:
                        nextType === 'Checking' ? modalDraft.savingsAccountId : '',
                    });
                  }}
                  style={{ border: '1.5px solid var(--md-sys-color-outline)', borderRadius: 'var(--md-sys-shape-corner-s)', height: '48px', color: 'var(--md-sys-color-on-surface)', backgroundColor: 'transparent', padding: '10px' }}
                >
                  <option value="Checking" style={{ backgroundColor: 'var(--md-sys-color-surface)' }}>Checking</option>
                  <option value="Savings" style={{ backgroundColor: 'var(--md-sys-color-surface)' }}>Savings</option>
                </select>
              </label>

              <label className="field">
                <span>Starting Balance</span>
                <div className="input-wrapper">
                  <span className="input-prefix" aria-hidden="true">$</span>
                  <input
                    value={modalDraft.startingBalance}
                    onChange={(e) =>
                      setModalDraft({ ...modalDraft, startingBalance: e.target.value })
                    }
                    placeholder="0.00"
                    inputMode="decimal"
                    maxLength={14}
                    data-has-prefix="true"
                  />
                </div>
              </label>

              <div className="field">
                <label htmlFor="account-minimum-input">Account Minimum (optional)</label>
                <div className="input-wrapper">
                  <span className="input-prefix" aria-hidden="true">$</span>
                  <input id="account-minimum-input" inputMode="decimal" data-has-prefix="true"
                    value={modalDraft.minimumAmount ?? ''}
                    onChange={(event) => setModalDraft({ ...modalDraft, minimumAmount: event.target.value })}
                    aria-invalid={Boolean(modalMinimumError)}
                    aria-describedby={`account-minimum-help${modalMinimumError ? ' account-minimum-error' : ''}`}
                    placeholder="No minimum"
                  />
                </div>
                <small id="account-minimum-help">The minimum amount you want to keep in this account. Leave blank for no minimum.</small>
                {modalMinimumError ? <small id="account-minimum-error" role="alert">{modalMinimumError}</small> : null}
              </div>

              {modalDraft.type === 'Savings' && (
                <label className="field">
                  <span>Yield / APY (%)</span>
                  <input
                    type="number"
                    step="0.01"
                    value={modalDraft.yieldRate}
                    onChange={(e) => setModalDraft({ ...modalDraft, yieldRate: e.target.value })}
                    placeholder="e.g. 4.5"
                  />
                </label>
              )}

              {modalDraft.type === 'Checking' && (
                <label className="field">
                  <span>Associated Savings Account</span>
                  <select
                    value={modalDraft.savingsAccountId}
                    onChange={(e) =>
                      setModalDraft({ ...modalDraft, savingsAccountId: e.target.value })
                    }
                    style={{ border: '1.5px solid var(--md-sys-color-outline)', borderRadius: 'var(--md-sys-shape-corner-s)', height: '48px', color: 'var(--md-sys-color-on-surface)', backgroundColor: 'transparent', padding: '10px' }}
                  >
                    <option value="" style={{ backgroundColor: 'var(--md-sys-color-surface)' }}>-- No Associated Savings Account --</option>
                    {(accounts || [])
                      .filter((acc) => acc.type === 'Savings' && acc.id !== modalAccountId)
                      .map((acc) => (
                        <option key={acc.id} value={acc.id} style={{ backgroundColor: 'var(--md-sys-color-surface)' }}>
                          {acc.name}
                        </option>
                      ))}
                  </select>
                </label>
              )}

              <fieldset className="field compact-fieldset">
                <span>Credited Income</span>
                <div className="income-credit-table">
                  {incomeSources.length === 0 ? (
                    <span className="income-credit-empty">
                      No income sources available.
                    </span>
                  ) : (
                    <>
                      <div className="income-credit-row income-credit-row-header" aria-hidden="true">
                        <span>Use</span>
                        <span>Income Source</span>
                        <span>Status</span>
                      </div>
                      {incomeSources.map((source) => {
                        const assignedAccount = assignedIncomeAccountBySourceId.get(source.id);
                        const isChecked = modalDraft.assignedIncomeSourceIds.includes(source.id);
                        const isDisabled = Boolean(assignedAccount);

                        return (
                          <label
                            key={source.id}
                            className={`income-credit-row${isDisabled ? ' income-credit-row-disabled' : ''}`}
                          >
                            <span className="income-credit-control">
                              <input
                                className="income-credit-checkbox"
                                type="checkbox"
                                aria-label={`Credit ${source.name} to this account`}
                                checked={isChecked}
                                disabled={isDisabled}
                                onChange={() => toggleModalIncomeSource(source.id)}
                              />
                            </span>
                            <span className="income-credit-name">{source.name}</span>
                            <span className="income-credit-status">
                              {assignedAccount
                                ? `Assigned to ${assignedAccount.name}`
                                : isChecked
                                  ? 'Credits this account'
                                  : 'Available'}
                            </span>
                          </label>
                        );
                      })}
                    </>
                  )}
                </div>
              </fieldset>
            </div>

            <div className="modal-actions">
              <button className="secondary-action" type="button" onClick={closeAccountModal} disabled={isSaving}>
                Cancel
              </button>
              <button
                className="primary-action"
                type="button"
                onClick={() => void saveModalAccount()}
                disabled={
                  !isModalAccountValid ||
                  isSaving
                }
              >
                {isSaving ? 'Saving...' : isEditingAccount ? 'Save Account' : 'Create Account'}
              </button>
            </div>
          </div>
        </div>
      )}

      {isColumnModalOpen && (
        <div className="modal-overlay" onClick={closeColumnModal}>
          <div className="modal-container" onClick={(e) => e.stopPropagation()}>
            <h2>Add Ledger Column</h2>
            <div className="modal-form">
              <fieldset className="field compact-fieldset">
                <span>Column Type</span>
                <div className="column-mode-options">
                  <label className={`column-mode-option${columnModalMode === 'custom' ? ' selected' : ''}`}>
                    <input
                      className="compact-radio"
                      type="radio"
                      name="column-mode"
                      checked={columnModalMode === 'custom'}
                      onChange={() => setColumnModalMode('custom')}
                    />
                    <span>Add Custom Column</span>
                  </label>
                  <label className={`column-mode-option${columnModalMode === 'budget' ? ' selected' : ''}`}>
                    <input
                      className="compact-radio"
                      type="radio"
                      name="column-mode"
                      checked={columnModalMode === 'budget'}
                      onChange={() => setColumnModalMode('budget')}
                    />
                    <span>Add Budget Item</span>
                  </label>
                </div>
              </fieldset>

              {columnModalMode === 'custom' ? (
                <label className="field">
                  <span>Column Name</span>
                  <input
                    aria-label="New account column name"
                    value={newColumnName}
                    onChange={(e) => setNewColumnName(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        addColumnFromModal();
                      }
                    }}
                    placeholder="Column name"
                    autoFocus
                  />
                </label>
              ) : (
                <>
                  <label className="field">
                    <span>Budget Category</span>
                    <select
                      aria-label="Budget category to associate"
                      value={selectedBudgetCategoryId}
                      onChange={(e) => {
                        setSelectedBudgetCategoryId(e.target.value);
                        setSelectedBudgetSubCategoryId('');
                      }}
                    >
                      <option value="">Budget category</option>
                      {budgetCategories.map((category) => (
                        <option key={category.id} value={category.id}>
                          {category.name}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="field">
                    <span>Budget Sub-Category</span>
                    <select
                      aria-label="Budget sub-category to associate"
                      value={selectedBudgetSubCategoryId}
                      onChange={(e) => setSelectedBudgetSubCategoryId(e.target.value)}
                      disabled={!selectedBudgetCategory}
                    >
                      <option value="">--</option>
                      {selectedBudgetCategory?.subCategories.map((subCategory) => (
                        <option key={subCategory.id} value={subCategory.id}>
                          {subCategory.name}
                        </option>
                      ))}
                    </select>
                  </label>
                </>
              )}
            </div>

            <div className="modal-actions">
              <button className="secondary-action" type="button" onClick={closeColumnModal}>
                Cancel
              </button>
              <button
                className="primary-action"
                type="button"
                onClick={addColumnFromModal}
                disabled={
                  columnModalMode === 'custom'
                    ? !newColumnName.trim()
                    : !selectedBudgetAssociation
                }
              >
                Add Column
              </button>
            </div>
          </div>
        </div>
      )}

      {isColumnVisibilityOpen ? (
        <BankColumnVisibilityDialog columns={ledgerColumns} onApply={saveColumnVisibility} onClose={closeColumnVisibility} />
      ) : null}

      {!isLoading && !loadError && viewMode === 'account' && (
        draftAccount && draftAccount.id === selectedAccount?.id ? (
          <>
            {/* WORKSPACE DETAIL WORKSPACE WITH INLINE SPENDING COLUMN CONFIGURATOR */}
            <section className="budget-right" style={{ padding: '20px', width: '100%' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px', borderBottom: '1px solid var(--md-sys-color-outline-variant)', paddingBottom: '12px' }}>
                <div>
                  <h2 style={{ fontSize: '1.25rem', fontFamily: 'var(--md-sys-font-display)', fontWeight: 800 }}>
                    {draftAccount.name || 'Untitled Account'}
                    <button className="edit-title-btn" aria-label="Edit account" disabled={isSaving} onClick={() => openEditAccountModal(draftAccount)}>
                      <span className="material-symbols-outlined">edit</span>
                    </button>
                  </h2>
                </div>
                <div style={{ display: 'flex', gap: '8px' }}>
                  <button
                    className="primary-action"
                    type="button"
                    disabled={!isDirty || isSaving}
                    onClick={() => void saveAccountChanges()}
                  >
                    <span className="material-symbols-outlined" style={{ fontSize: '1.1rem' }} aria-hidden="true">save</span>
                    {isSaving ? 'Saving...' : 'Save changes'}
                  </button>
                </div>
              </div>

              {/* Account totals for the selected projection period. */}
              <div className="account-summary-grid">
              <section className="account-year-summary" aria-labelledby="account-projection-period">
                <h3 className="bank-projection-period" id="account-projection-period" aria-live="polite">{periodLabel}</h3>
                {draftAccount.type === 'Savings' ? (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
                    <span style={{ fontSize: '0.75rem', fontWeight: 600, color: 'var(--md-sys-color-on-surface-variant)' }}>Yield / APY</span>
                    <strong style={{ fontSize: '1.1rem', fontWeight: 800, color: '#a78bfa' }}>{draftAccount.yieldRate}%</strong>
                  </div>
                ) : null}
                <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
                  <span style={{ fontSize: '0.75rem', fontWeight: 600, color: 'var(--md-sys-color-on-surface-variant)' }}>
                    {isSavingsLedger ? 'Total Interest' : 'Total Credits'}
                  </span>
                  <strong style={{ fontSize: '1.1rem', fontWeight: 800, color: '#34d399' }}>{formatMoney(summaryTotals.creditSum)}</strong>
                </div>
                {showSavingsScheduledIncome ? (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
                    <span style={{ fontSize: '0.75rem', fontWeight: 600, color: 'var(--md-sys-color-on-surface-variant)' }}>Total Scheduled Income</span>
                    <strong style={{ fontSize: '1.1rem', fontWeight: 800, color: '#34d399' }}>{formatMoney(summaryTotals.scheduledIncomeSum)}</strong>
                  </div>
                ) : null}
                <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
                  <span style={{ fontSize: '0.75rem', fontWeight: 600, color: 'var(--md-sys-color-on-surface-variant)' }}>Total Expenses</span>
                  <strong style={{ fontSize: '1.1rem', fontWeight: 800, color: 'var(--md-sys-color-error)' }}>
                    {summaryTotals.expenseSum > 0 ? `-${formatMoney(summaryTotals.expenseSum)}` : formatMoney(0)}
                  </strong>
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
                  <span style={{ fontSize: '0.75rem', fontWeight: 600, color: 'var(--md-sys-color-on-surface-variant)' }}>Total Investments</span>
                  <strong style={{ fontSize: '1.1rem', fontWeight: 800, color: '#38bdf8' }}>{formatMoney(summaryTotals.investSum)}</strong>
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
                  <span style={{ fontSize: '0.75rem', fontWeight: 600, color: 'var(--md-sys-color-on-surface-variant)' }}>Total Savings</span>
                  <strong style={{ fontSize: '1.1rem', fontWeight: 800, color: '#38bdf8' }}>{formatMoney(summaryTotals.savingsSum)}</strong>
                </div>
              </section>
              {(selectedAccount.minimumAmount ?? 0) > 0 ? (
                <section className="account-minimum-card" aria-labelledby="account-minimum-heading" aria-live="polite">
                  <h3 id="account-minimum-heading">Account Minimum</h3>
                  <p>Current-month projected ending balance{isDirty ? ' · Unsaved preview' : ''}</p>
                  <dl>
                    <div><dt>Minimum Amount</dt><dd>{currencyFormatter.format(selectedAccount.minimumAmount!)}</dd></div>
                    <div><dt>Current Amount <small>({currentMonthLabel})</small></dt><dd>{minimumCurrentAmount === undefined ? 'Unavailable' : currencyFormatter.format(minimumCurrentAmount)}</dd></div>
                    <div><dt>% of Minimum</dt><dd>{minimumCurrentAmount === undefined ? 'Unavailable' : minimumPercentage(minimumCurrentAmount, selectedAccount.minimumAmount!)}</dd></div>
                  </dl>
                  {minimumCurrentAmount !== undefined ? <p>{moneyCents(minimumCurrentAmount) >= moneyCents(selectedAccount.minimumAmount!) ? 'Meets account minimum' : 'Below account minimum'}</p> : null}
                </section>
              ) : null}
              </div>

              {scheduledTransactions.length > 0 ? (
                <details className="bank-scheduled-income">
                  <summary>Scheduled income transactions</summary>
                  <FinanceTable wrapperClassName="bank-scheduled-income-table" aria-label="Scheduled income transactions">
                    <thead>
                      <tr>
                        <FinanceTableHeaderCell>Pay date</FinanceTableHeaderCell>
                        <FinanceTableHeaderCell>Income source</FinanceTableHeaderCell>
                        <FinanceTableHeaderCell>Projected deposit</FinanceTableHeaderCell>
                      </tr>
                    </thead>
                    <tbody>
                      {scheduledTransactions.map(({ sourceId, sourceName, scheduledDate, date, amount }) => (
                        <tr key={`${sourceId}:${scheduledDate}`}>
                          <td><time dateTime={date}>{date}</time></td>
                          <td>{sourceName}</td>
                          <td>{currencyFormatter.format(amount)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </FinanceTable>
                </details>
              ) : null}

              {/* FULL WIDTH LEDGER GRID WITH TIGHT PADDING AND NO FOOTER TOTALS */}
              <div className="excel-table-fullwidth">
                <div className="bank-ledger-column-actions">
                  <button
                    ref={manageColumnsButton}
                    className="secondary-action"
                    type="button"
                    onClick={() => setIsColumnVisibilityOpen(true)}
                    disabled={isSaving || !ledgerColumns.length}
                  >
                    Manage columns
                  </button>
                  <button
                    className="secondary-action"
                    type="button"
                    onClick={openColumnModal}
                    disabled={isSaving}
                  >
                    Add
                  </button>
                </div>
                <FinanceTable wrapperStyle={{ margin: 0 }}>
                    <thead>
                      <tr>
                        <FinanceTableHeaderCell>Month</FinanceTableHeaderCell>
                        <FinanceTableHeaderCell>Start</FinanceTableHeaderCell>
                        {isSavingsLedger ? (
                          <FinanceTableHeaderCell
                            contentClassName="excel-col-credit"
                            icon="add_circle"
                            title="Savings added from associated checking accounts this month"
                            style={{ borderBottom: '2.5px solid #34d399' }}
                          >
                            Savings Added
                          </FinanceTableHeaderCell>
                        ) : null}
                        
                        {/* Credit/Interest Header: Savings interest is editable, checking credit is derived. */}
                        <FinanceTableHeaderCell
                          contentClassName="excel-col-credit"
                          icon="add_circle"
                          isEditable={isSavingsLedger}
                          title={
                            isSavingsLedger
                              ? 'Interest earned for this savings account'
                              : 'Projected deposits from assigned income sources'
                          }
                          style={{ borderBottom: '2.5px solid #34d399' }}
                        >
                          {isSavingsLedger ? 'Interest' : 'Credit'}
                        </FinanceTableHeaderCell>

                        {showSavingsScheduledIncome ? (
                          <FinanceTableHeaderCell title="Projected deposits from assigned income sources">
                            Scheduled Income
                          </FinanceTableHeaderCell>
                        ) : null}

                        {!isSavingsLedger ? (
                          <FinanceTableHeaderCell
                            contentClassName="excel-col-credit"
                            icon="add_circle"
                            isEditable
                            title="Miscellaneous income received this month"
                            style={{ borderBottom: '2.5px solid #34d399' }}
                          >
                            Additional Income
                          </FinanceTableHeaderCell>
                        ) : null}
                        {/* Active category columns */}
                        {visibleColumns.map((col, index) => (
                          <FinanceTableHeaderCell
                            key={col.id}
                            icon={col.icon}
                            isEditable
                            title={col.name}
                            isMoveLeftDisabled={isSaving || index === 0}
                            isMoveRightDisabled={isSaving || index === visibleColumns.length - 1}
                            removeLabel={`Remove ${col.name} permanently`}
                            onMoveLeft={() => moveAccountColumn(col.id, -1)}
                            onMoveRight={() => moveAccountColumn(col.id, 1)}
                            onRemove={isSaving ? undefined : () => removeAccountColumn(col.id)}
                          >
                            {col.name.length > 15 ? `${col.name.slice(0, 12)}...` : col.name}
                          </FinanceTableHeaderCell>
                        ))}
                        {!isSavingsLedger ? (
                          <FinanceTableHeaderCell>Expenses</FinanceTableHeaderCell>
                        ) : null}
                        <FinanceTableHeaderCell>SubTotal</FinanceTableHeaderCell>
                        
                        {/* Invest Column Header: Special style */}
                        <FinanceTableHeaderCell
                          className="excel-col-special-header"
                          icon="trending_up"
                          isEditable
                          title="Investment outflows"
                        >
                          Invest
                        </FinanceTableHeaderCell>

                        {/* Savings Column Header: Special style */}
                        {!isSavingsLedger ? (
                          <FinanceTableHeaderCell
                            className="excel-col-special-header"
                            icon="savings"
                            isEditable
                            title="Savings allocations"
                          >
                            Savings
                          </FinanceTableHeaderCell>
                        ) : null}

                        <FinanceTableHeaderCell style={{ color: 'var(--md-sys-color-primary)' }}>
                          Net Total
                        </FinanceTableHeaderCell>
                      </tr>
                    </thead>
                    <tbody>
                      {computedRecords.map((row, m) => {
                        const month = { name: row.month, dateCode: row.dateCode };
                        const isCurrent = row.dateCode === currentMonthCode;
                        const isForecast = row.dateCode > currentMonthCode;
                        const isRowReadOnly = isSaving || row.dateCode < openingMonth(draftAccount);
                        const rowClass = isCurrent
                          ? 'excel-row-current'
                          : isForecast
                          ? 'excel-row-forecast'
                          : 'excel-row-actual';

                        return (
                          <tr key={row.dateCode} className={rowClass} aria-current={isCurrent ? 'date' : undefined}>
                            <td className="excel-bold-col" style={{ color: isCurrent ? '#a78bfa' : 'var(--md-sys-color-on-surface)' }}>{row.month}</td>
                            <td>
                              <span className="excel-cell-val">{formatMoney(row.start)}</span>
                            </td>
                            {isSavingsLedger ? (
                              <td className="excel-col-credit">
                                <span className="excel-cell-val excel-bold-col" style={{ color: '#34d399' }}>
                                  {formatMoney(row.savings)}
                                </span>
                              </td>
                            ) : null}
                            <td className="excel-col-credit">
                              {isSavingsLedger ? (
                                <FinanceMoneyCellInput
                                  value={row.credit}
                                  formatValue={formatMoney}
                                  onValueChange={(val) => updateCell(month, 'credit', val)}
                                  focusId={`interest-${m}`}
                                  nextFocusId={
                                    m < computedRecords.length - 1 ? `interest-${m + 1}` : undefined
                                  }
                                  fillDownLabel={`Auto-populate Interest from ${row.month} down`}
                                  onFillDown={(val) => updateCell(month, 'credit', val, true)}
                                  disabled={isRowReadOnly}
                                />
                              ) : (
                                <span className="excel-cell-val excel-bold-col" style={{ color: '#34d399' }}>
                                  {formatMoney(row.credit)}
                                </span>
                              )}
                            </td>
                            {showSavingsScheduledIncome ? (
                              <td className="excel-col-credit">
                                <span className="excel-cell-val">{formatMoney(row.scheduledIncome)}</span>
                              </td>
                            ) : null}
                            {!isSavingsLedger ? (
                              <td className="excel-col-credit">
                                <FinanceMoneyCellInput
                                  aria-label={`Additional Income ${row.month}`}
                                  value={row.additionalIncome}
                                  formatValue={formatMoney}
                                  onValueChange={(val) => updateCell(month, 'additionalIncome', val)}
                                  focusId={`additional-income-${m}`}
                                  nextFocusId={
                                    m < computedRecords.length - 1
                                      ? `additional-income-${m + 1}`
                                      : undefined
                                  }
                                  fillDownLabel={`Auto-populate Additional Income from ${row.month} down`}
                                  onFillDown={(val) => updateCell(month, 'additionalIncome', val, true)}
                                  disabled={isRowReadOnly}
                                />
                              </td>
                            ) : null}
                            {visibleColumns.map((col) => (
                              <td key={col.id}>
                                {isLedgerColumnActive(col, row.dateCode) ? <FinanceMoneyCellInput
                                  aria-label={`${col.name} ${row.month}`}
                                  value={row.outflows[col.id] || 0}
                                  formatValue={formatMoney}
                                  onValueChange={(val) => updateOutflowCell(month, col, val)}
                                  focusId={`outflow-${col.id}-${m}`}
                                  nextFocusId={
                                    m < computedRecords.length - 1 ? `outflow-${col.id}-${m + 1}` : undefined
                                  }
                                  fillDownLabel={`Auto-populate ${col.name} from ${row.month} down`}
                                  onFillDown={(val) => updateOutflowCell(month, col, val, true)}
                                  disabled={isRowReadOnly}
                                /> : <><span aria-hidden="true">—</span><span className="sr-only">Hidden for {row.month}</span></>}
                              </td>
                            ))}
                            {!isSavingsLedger ? (
                              <td>
                                <span className="excel-cell-val excel-bold-col" style={{ color: 'var(--md-sys-color-error)' }}>
                                  {row.expenses > 0 ? `-${formatMoney(row.expenses)}` : (row.expenses < 0 ? formatMoney(Math.abs(row.expenses)) : '$   -   ')}
                                </span>
                              </td>
                            ) : null}
                            <td>
                              <span className="excel-cell-val excel-bold-col">{formatMoney(row.subtotal)}</span>
                            </td>
                            <td className="excel-col-special">
                              <FinanceMoneyCellInput
                                value={row.invest}
                                formatValue={formatMoney}
                                onValueChange={(val) => updateCell(month, 'invest', val)}
                                focusId={`invest-${m}`}
                                nextFocusId={m < computedRecords.length - 1 ? `invest-${m + 1}` : undefined}
                                fillDownLabel={`Auto-populate Invest from ${row.month} down`}
                                onFillDown={(val) => updateCell(month, 'invest', val, true)}
                                disabled={isRowReadOnly}
                              />
                            </td>
                            {!isSavingsLedger ? (
                              <td className="excel-col-special">
                                <FinanceMoneyCellInput
                                  value={row.savings}
                                  formatValue={formatMoney}
                                  onValueChange={(val) => updateCell(month, 'savings', val)}
                                  focusId={`savings-${m}`}
                                  nextFocusId={m < computedRecords.length - 1 ? `savings-${m + 1}` : undefined}
                                  fillDownLabel={`Auto-populate Savings from ${row.month} down`}
                                  onFillDown={(val) => updateCell(month, 'savings', val, true)}
                                  disabled={isRowReadOnly || !draftAccount.savingsAccountId}
                                />
                              </td>
                            ) : null}
                            <td>
                              <span className="excel-cell-val excel-bold-col" style={{ color: 'var(--md-sys-color-primary)', fontWeight: '800' }}>
                                {formatMoney(row.net)}
                              </span>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                </FinanceTable>
              </div>
            </section>
          </>
        ) : (
          <div className="empty-state">
            <span className="material-symbols-outlined" aria-hidden="true">ads_click</span>
            <h2>Select an account</h2>
            <p>Choose an account above to edit ledger values and forecast.</p>
          </div>
        )
      )}
    </main>
  );
}
