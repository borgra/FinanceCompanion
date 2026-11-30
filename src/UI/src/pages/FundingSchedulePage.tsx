import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  FinanceMoneyCellInput,
  FinanceMoneyCellValue,
  FinanceTable,
  FinanceTableHeaderCell,
} from '../components/FinanceTable';
import { getAnnualEmployeeContribution, parseAnnualContributionAmount } from '../domain/accountContribution';
import type { AccountRepository } from '../domain/accountRepository';
import type { IncomeSource } from '../domain/incomeSource';
import type { IncomeSourceRepository } from '../domain/incomeSourceRepository';
import { emptyProjectionRecord, updateProjectionRecords } from '../domain/bankProjectionPeriod';
import { getPensionProjectionRows } from '../domain/pensionProjection';
import {
  calendarStart,
  createProjectionPeriod,
  formatProjectionMonth,
  localMonthCode,
  projectionMonthsFrom,
  recordMonthCode,
  type ProjectionMonth,
  type ProjectionPeriod,
  yearOf,
} from '../domain/projectionPeriod';
import {
  toAccountDraft,
  type Account,
  type AccountDraft,
  type InvestmentBrokerage,
  type InvestmentAccountType,
} from '../domain/account';

type FundingSchedulePageProps = {
  accountRepository: AccountRepository;
  incomeRepository: IncomeSourceRepository;
  period?: ProjectionPeriod;
};

type InvestmentGroupId = 'taxable' | 'retirement' | 'hsa' | 'pension';

const currencyFormatter = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
});

const payrollDeductibleTypes: InvestmentAccountType[] = ['401k', 'HSA'];
const maxAccountNameLength = 100;
const maxAccountBalance = 999_999_999.99;
const investmentGroups: Array<{
  id: InvestmentGroupId;
  label: string;
  description: string;
}> = [
  {
    id: 'taxable',
    label: 'After-Tax Accounts',
    description: 'Funded from after-tax investment dollars available.',
  },
  {
    id: 'retirement',
    label: 'Before-Tax Accounts',
    description: 'Driven by planned contributions and employer match rules.',
  },
  {
    id: 'hsa',
    label: 'HSA',
    description: 'Driven by planned contributions and employer match rules.',
  },
  {
    id: 'pension',
    label: 'Pension',
    description: 'Project fixed income pension growth and special contributions.',
  },
];

type ContributionChangeDraft = {
  id: number;
  year: string;
  amount: string;
};

type ContributionError = {
  field: 'year' | 'amount';
  rowId?: number;
  message: string;
};

type ContributionPlan = {
  defaultAmount: number;
  changes: Record<string, number>;
};

type InvestmentAccountDraft = {
  name: string;
  investmentAccountType: InvestmentAccountType;
  investmentBrokerage: InvestmentBrokerage;
  manageHoldings: boolean;
  startingBalance: string;
  startDate: string;
  yieldRate: string;
  yearlyContribution: string;
  yearlyContributionChanges: ContributionChangeDraft[];
  employerIncomeSourceId: string;
  employerMatchRatePercent: string;
  employerMatchCapPercent: string;
  employerMatchStartDate: string;
  employerMatchAmount: string;
  employerMatchPercent: string;
  employerName: string;
};

const brokerageOptions: Array<{
  value: InvestmentBrokerage;
  label: string;
  icon: string;
  className: string;
}> = [
  { value: 'Fidelity', label: 'Fidelity', icon: 'F', className: 'brokerage-fidelity' },
  { value: 'eTrade', label: 'eTrade', icon: 'E', className: 'brokerage-etrade' },
  { value: 'Robinhood', label: 'Robinhood', icon: 'R', className: 'brokerage-robinhood' },
];

const formatMoney = (amount: number) => {
  if (amount === 0) return '$   -   ';
  return currencyFormatter.format(amount);
};

const formatPercent = (value: number | undefined) =>
  value === undefined ? '-' : `${value.toFixed(1)}%`;

const getBrokerageOption = (brokerage: InvestmentBrokerage | undefined) =>
  brokerageOptions.find((option) => option.value === brokerage) ?? brokerageOptions[0];

const parseMoneyInput = (value: string) => Number(value.replace(/[$,\s]/g, '')) || 0;

const toMonthInputValue = (dateValue: string) => dateValue.slice(0, 7);

const toStoredMonthStart = (monthValue: string) => monthValue ? `${monthValue}-01` : '';

const isPayrollDeductible = (account: Account) =>
  account.type === 'Investment' &&
  payrollDeductibleTypes.includes(account.investmentAccountType || 'Taxable');

const isAfterTaxAssignable = (account: Account) =>
  account.type === 'Investment' &&
  (account.investmentAccountType === 'Taxable' || account.investmentAccountType === 'IRA');

const getInvestmentGroupIdForType = (
  investmentAccountType: InvestmentAccountType | undefined,
): InvestmentGroupId => {
  if (investmentAccountType === 'HSA') return 'hsa';
  if (investmentAccountType === 'Pension') return 'pension';
  if (investmentAccountType === 'Taxable' || investmentAccountType === 'IRA') return 'taxable';
  return 'retirement';
};

const getInvestmentGroupId = (account: Account): InvestmentGroupId =>
  getInvestmentGroupIdForType(account.investmentAccountType);

const openingMonth = (account: Account) => account.startDate?.slice(0, 7) || '2026-01';

const isOpenInMonth = (account: Account, month: string) => month >= openingMonth(account);

const getScheduledInvestment = (account: Account, month: string): number => isOpenInMonth(account, month)
  ? account.monthlyRecords.find((record) => recordMonthCode(record.month) === month)?.invest ?? 0
  : 0;

const contributionAmountError = 'Enter an amount from $0 to $999,999,999.99 with up to two decimal places.';
const defaultContributionInputId = 'investment-default-yearly-contribution';
const contributionErrorId = 'investment-contribution-error';
const contributionChangeInputId = (id: number, field: ContributionError['field']) =>
  `investment-contribution-change-${id}-${field}`;

const readContributionPlan = (draft: InvestmentAccountDraft, savedDefault?: number): ContributionPlan | ContributionError => {
  const defaultText = draft.yearlyContribution.trim();
  const preservesSavedDefault = savedDefault !== undefined && Number.isFinite(savedDefault) &&
    savedDefault >= 0 && defaultText === String(savedDefault);
  const defaultAmount = preservesSavedDefault ? savedDefault : defaultText ? parseAnnualContributionAmount(defaultText) : 0;
  if (defaultAmount === undefined) return { field: 'amount', message: contributionAmountError };

  const changes: Record<string, number> = {};
  for (const change of draft.yearlyContributionChanges) {
    const year = change.year.trim();
    if (!/^[1-9]\d{3}$/.test(year)) {
      return { rowId: change.id, field: 'year', message: 'Enter a four-digit effective year.' };
    }
    if (changes[year] !== undefined) {
      return { rowId: change.id, field: 'year', message: `A contribution change already exists for ${year}.` };
    }
    const amount = parseAnnualContributionAmount(change.amount);
    if (amount === undefined) return { rowId: change.id, field: 'amount', message: contributionAmountError };
    changes[year] = amount;
  }
  return { defaultAmount, changes };
};

const emptyInvestmentDraft = (
  investmentAccountType: InvestmentAccountType = 'Taxable',
  startDate = `${calendarStart(yearOf(localMonthCode()))}-01`,
): InvestmentAccountDraft => ({
  name: '',
  investmentAccountType,
  investmentBrokerage: 'Fidelity',
  manageHoldings: true,
  startingBalance: '',
  startDate,
  yieldRate: '',
  yearlyContribution: '',
  yearlyContributionChanges: [],
  employerIncomeSourceId: '',
  employerMatchRatePercent: '100',
  employerMatchCapPercent: '3',
  employerMatchStartDate: '',
  employerMatchAmount: '',
  employerMatchPercent: '0',
  employerName: '',
});

const accountToInvestmentDraft = (account: Account): InvestmentAccountDraft => ({
  name: account.name,
  investmentAccountType: account.investmentAccountType || 'Taxable',
  investmentBrokerage: account.investmentBrokerage || 'Fidelity',
  manageHoldings: account.manageHoldings ?? account.investmentAccountType !== '401k',
  startingBalance: String(account.startingBalance),
  startDate: account.startDate || '2026-01-01',
  yieldRate: String(account.yieldRate || 0),
  yearlyContribution:
    account.yearlyContribution !== undefined ? String(account.yearlyContribution) : '',
  yearlyContributionChanges: Object.entries(account.yearlyContributionChanges ?? {})
    .map(([year, amount], id) => ({ id, year, amount: String(amount) })),
  employerIncomeSourceId: account.employerIncomeSourceId || '',
  employerMatchRatePercent:
    account.employerMatchRatePercent !== undefined
      ? String(account.employerMatchRatePercent)
      : '100',
  employerMatchCapPercent:
    account.employerMatchCapPercent !== undefined
      ? String(account.employerMatchCapPercent)
      : '3',
  employerMatchStartDate: account.employerMatchStartDate || '',
  employerMatchAmount:
    account.employerMatchAmount !== undefined
      ? String(account.employerMatchAmount)
      : account.employerMatchPercent !== undefined && account.yearlyContribution !== undefined
        ? String((account.yearlyContribution * account.employerMatchPercent) / 100)
        : '',
  employerMatchPercent:
    account.employerMatchPercent !== undefined ? String(account.employerMatchPercent) : '0',
  employerName: account.employerName || '',
});

const draftToAccountDraft = (
  draft: InvestmentAccountDraft,
  startDate: string,
  contributionPlan?: ContributionPlan,
): AccountDraft => ({
  name: draft.name.trim(),
  type: 'Investment',
  startingBalance: String(Number(draft.startingBalance) || 0),
  startDate,
  yieldRate: String(Number(draft.yieldRate) || 0),
  assignedIncomeSourceIds: [],
  savingsAccountId: '',
  investmentAccountType: draft.investmentAccountType,
  investmentBrokerage: draft.investmentAccountType === 'Pension' ? 'Fidelity' : draft.investmentBrokerage,
  manageHoldings: draft.investmentAccountType === 'Pension' ? false : draft.manageHoldings,
  yearlyContribution: String(contributionPlan?.defaultAmount ?? (Number(draft.yearlyContribution) || 0)),
  yearlyContributionChanges: contributionPlan?.changes ?? {},
  employerIncomeSourceId: draft.employerIncomeSourceId,
  employerMatchRatePercent: String(Number(draft.employerMatchRatePercent) || 0),
  employerMatchCapPercent: String(Number(draft.employerMatchCapPercent) || 0),
  employerMatchStartDate: draft.employerMatchStartDate,
  employerMatchAmount: String(Number(draft.employerMatchAmount) || 0),
  employerMatchPercent: draft.employerMatchPercent,
  employerName: draft.employerName,
  columns: [],
  monthlyRecords: projectionMonthsFrom(calendarStart(yearOf(startDate))).map(emptyProjectionRecord),
});

const getIncomePeriod = (source: IncomeSource | undefined, month: string) =>
  source?.periods.reduce<IncomeSource['periods'][number] | undefined>((latest, period) => {
    if (period.startDate.slice(0, 7) > month || (period.endDate && period.endDate.slice(0, 7) < month)) return latest;
    return !latest || period.startDate > latest.startDate ? period : latest;
  }, undefined);

const getMonthlyIncome = (sources: IncomeSource[], month: string) =>
  sources.reduce((income, source) => {
    const period = getIncomePeriod(source, month);
    const gross = (period?.yearlyGrossAmount ?? 0) / 12;
    return { gross: income.gross + gross, net: income.net + gross * (period?.netPercentage ?? 0) / 100 };
  }, { gross: 0, net: 0 });

const getEmployerMatchDefaultStartDate = (source: IncomeSource | undefined) => {
  if (!source?.periods.length) return '';
  const firstPeriod = [...source.periods].sort((left, right) =>
    left.startDate.localeCompare(right.startDate),
  )[0];
  const start = new Date(`${firstPeriod.startDate}T00:00:00.000Z`);
  start.setUTCFullYear(start.getUTCFullYear() + 1);
  return `${start.getUTCFullYear()}-${String(start.getUTCMonth() + 1).padStart(2, '0')}-01`;
};

const getEmployeeContribution = (account: Account, month: string) =>
  isOpenInMonth(account, month) ? getAnnualEmployeeContribution(account, yearOf(month)) / 12 : 0;

const formatYearlyContributionRates = (account: Account, years: number[]) => {
  const rates = years.map((year) => ({ year, amount: getAnnualEmployeeContribution(account, year) }));
  if (rates.every(({ amount }) => amount === rates[0]?.amount)) {
    return `${currencyFormatter.format(rates[0]?.amount ?? 0)} yearly`;
  }
  return rates.map(({ year, amount }) => `${currencyFormatter.format(amount)} for ${year}`).join(', ');
};

const calculateEmployerMatch = (
  account: Account,
  incomeSources: IncomeSource[],
  month: string,
) => {
  if (!isOpenInMonth(account, month)) return 0;
  const matchStartCode = account.employerMatchStartDate?.slice(0, 7);
  if (matchStartCode && month < matchStartCode) return 0;

  if (!account.employerIncomeSourceId) {
    return account.employerMatchAmount ?? 0;
  }

  const employer = incomeSources.find((source) => source.id === account.employerIncomeSourceId);
  const basePay = getIncomePeriod(employer, month)?.yearlyGrossAmount ?? 0;
  const employeeAnnualContribution = getAnnualEmployeeContribution(account, yearOf(month));
  const matchableContribution = Math.min(
    employeeAnnualContribution,
    basePay * ((account.employerMatchCapPercent || 0) / 100),
  );

  return (matchableContribution * ((account.employerMatchRatePercent || 0) / 100)) / 12;
};

const getMonthlyContribution = (
  account: Account,
  month: string,
  incomeSources: IncomeSource[],
) => {
  if (isPayrollDeductible(account)) {
    return getEmployeeContribution(account, month) + calculateEmployerMatch(account, incomeSources, month);
  }
  return getScheduledInvestment(account, month);
};

const getTotalContribution = (
  accounts: Account[],
  month: string,
  incomeSources: IncomeSource[],
) => accounts.reduce((sum, account) => sum + getMonthlyContribution(account, month, incomeSources), 0);

const getProjectionRowClass = (month: string, currentMonth: string) => {
  if (month === currentMonth) return 'excel-row-current';
  return month > currentMonth ? 'excel-row-forecast' : 'excel-row-actual';
};

export function FundingSchedulePage({
  accountRepository,
  incomeRepository,
  period: selectedPeriod,
}: FundingSchedulePageProps) {
  const fallbackMonthCode = localMonthCode();
  const period = useMemo(
    () => selectedPeriod ?? createProjectionPeriod(fallbackMonthCode),
    [selectedPeriod, fallbackMonthCode],
  );
  const { currentMonthCode, months: scheduleMonths } = period;
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [draftAccounts, setDraftAccounts] = useState<Account[]>([]);
  const [incomeSources, setIncomeSources] = useState<IncomeSource[]>([]);
  const [activeGroupId, setActiveGroupId] = useState<InvestmentGroupId>('taxable');
  const [selectedPensionAccountId, setSelectedPensionAccountId] = useState<string>();
  const [isLoading, setIsLoading] = useState(true);
  const [isSaving, setIsSaving] = useState(false);
  const [isAccountModalOpen, setIsAccountModalOpen] = useState(false);
  const [editingAccountId, setEditingAccountId] = useState<string | null>(null);
  const [accountDraft, setAccountDraft] =
    useState<InvestmentAccountDraft>(() => emptyInvestmentDraft());
  const [investmentAccountOrder, setInvestmentAccountOrder] = useState<string[]>([]);
  const [loadError, setLoadError] = useState<string>();
  const [saveError, setSaveError] = useState<string>();
  const [accountError, setAccountError] = useState<string>();
  const [pensionValidationError, setPensionValidationError] = useState<string>();
  const [contributionError, setContributionError] = useState<ContributionError>();
  const nextContributionYearFocusId = useRef<number>();
  const addContributionChangeButton = useRef<HTMLButtonElement>(null);
  const needsPayrollSettings = payrollDeductibleTypes.includes(accountDraft.investmentAccountType);

  const syncInvestmentAccountOrder = useCallback((loadedAccounts: Account[]) => {
    const investmentIds = loadedAccounts
      .filter((account) => account.type === 'Investment')
      .sort((left, right) => left.name.localeCompare(right.name))
      .map((account) => account.id);

    setInvestmentAccountOrder((currentOrder) => [
      ...currentOrder.filter((id) => investmentIds.includes(id)),
      ...investmentIds.filter((id) => !currentOrder.includes(id)),
    ]);
  }, []);

  useEffect(() => {
    void (async () => {
      setIsLoading(true);
      setLoadError(undefined);
      try {
        const [loadedAccounts, loadedIncomeSources] = await Promise.all([
          accountRepository.listAccounts(),
          incomeRepository.listIncomeSources(),
        ]);
        setAccounts(loadedAccounts);
        setDraftAccounts(loadedAccounts.map((account) => ({ ...account })));
        syncInvestmentAccountOrder(loadedAccounts);
        setIncomeSources(loadedIncomeSources.filter((source) => source.status === 'Active'));
      } catch {
        setLoadError('Investment accounts could not be loaded. Try again.');
      } finally {
        setIsLoading(false);
      }
    })();
  }, [accountRepository, incomeRepository, syncInvestmentAccountOrder]);

  const applySavedAccounts = (savedAccounts: Account[]) => {
    const savedIds = new Set(savedAccounts.map(({ id }) => id));
    const mergeSaved = (previous: Account[]) => [
      ...previous.filter(({ id }) => !savedIds.has(id)),
      ...savedAccounts,
    ];
    setAccounts(mergeSaved);
    setDraftAccounts(mergeSaved);
    setInvestmentAccountOrder((previous) => [
      ...previous,
      ...savedAccounts.map(({ id }) => id).filter((id) => !previous.includes(id)),
    ]);
  };

  const checkingAccounts = useMemo(
    () => accounts.filter((account) => account.type === 'Checking'),
    [accounts],
  );
  const investmentAccounts = useMemo(
    () => {
      const orderIndex = new Map(investmentAccountOrder.map((id, index) => [id, index]));
      return draftAccounts
        .filter((account) => account.type === 'Investment')
        .sort((left, right) => {
          const leftIndex = orderIndex.get(left.id) ?? Number.MAX_SAFE_INTEGER;
          const rightIndex = orderIndex.get(right.id) ?? Number.MAX_SAFE_INTEGER;
          return leftIndex - rightIndex || left.name.localeCompare(right.name);
        });
    },
    [draftAccounts, investmentAccountOrder],
  );
  const investmentAccountsByGroup = useMemo(
    () => ({
      taxable: investmentAccounts.filter((account) => getInvestmentGroupId(account) === 'taxable'),
      retirement: investmentAccounts.filter((account) => getInvestmentGroupId(account) === 'retirement'),
      hsa: investmentAccounts.filter((account) => getInvestmentGroupId(account) === 'hsa'),
      pension: investmentAccounts.filter((account) => getInvestmentGroupId(account) === 'pension'),
    }),
    [investmentAccounts],
  );
  const nonPayrollInvestmentAccounts = useMemo(
    () => investmentAccounts.filter(isAfterTaxAssignable),
    [investmentAccounts],
  );
  const activeGroup = investmentGroups.find((group) => group.id === activeGroupId) ?? investmentGroups[0];
  const activeInvestmentAccounts = investmentAccountsByGroup[activeGroup.id];
  const selectedPension = investmentAccountsByGroup.pension.find(
    (account) => account.id === selectedPensionAccountId,
  ) ?? investmentAccountsByGroup.pension[0];
  const pensionProjectionRows = useMemo(
    () => selectedPension ? getPensionProjectionRows(selectedPension, scheduleMonths) : [],
    [selectedPension, scheduleMonths],
  );
  const showsBudgetColumn = activeGroup.id === 'taxable';
  const showsRemainingColumn = activeGroup.id === 'taxable';
  const visibleCurrentMonths = scheduleMonths.filter(({ dateCode }) => dateCode <= currentMonthCode);
  const visibleYears = [...new Set(scheduleMonths.map(({ dateCode }) => yearOf(dateCode)))];

  const monthlyIncomeByDate = useMemo(() => new Map(
    scheduleMonths.map(({ dateCode }) => [dateCode, getMonthlyIncome(incomeSources, dateCode)]),
  ), [incomeSources, scheduleMonths]);
  const periodIncome = Array.from(monthlyIncomeByDate.values()).reduce((total, { gross, net }) => ({
    gross: total.gross + gross,
    net: total.net + net,
  }), { gross: 0, net: 0 });
  const contributionsByAccount = useMemo(() => new Map(
    investmentAccounts.map((account) => {
      let current = 0;
      let planned = 0;
      for (const { dateCode } of scheduleMonths) {
        const amount = getMonthlyContribution(account, dateCode, incomeSources);
        planned += amount;
        if (dateCode <= currentMonthCode) current += amount;
      }
      return [account.id, { current, planned }];
    }),
  ), [investmentAccounts, scheduleMonths, incomeSources, currentMonthCode]);
  const plannedByGroup = Object.entries(investmentAccountsByGroup).map(([group, items]) => [
    group,
    items.reduce((total, account) => total + (contributionsByAccount.get(account.id)?.planned ?? 0), 0),
  ] as const);
  const plannedTotalByGroup = new Map(plannedByGroup);
  const plannedTotal = plannedByGroup.reduce((total, [, amount]) => total + amount, 0);

  const updateNonPayrollAllocation = (accountId: string, months: ProjectionMonth[], value: string) => {
    if (isSaving) return;
    const parsedValue = parseMoneyInput(value);

    setDraftAccounts((currentAccounts) =>
      currentAccounts.map((account) => {
        if (account.id !== accountId) return account;
        const otherAccounts = currentAccounts.filter(
          (candidate) => candidate.id !== accountId && isAfterTaxAssignable(candidate),
        );
        const editableMonths = months.filter(({ dateCode }) => isOpenInMonth(account, dateCode));
        const records = updateProjectionRecords(account.monthlyRecords, editableMonths, (record, month) => {
          const available = checkingAccounts.reduce((sum, candidate) => sum + getScheduledInvestment(candidate, month), 0);
          const otherAssigned = otherAccounts.reduce((sum, candidate) => sum + getScheduledInvestment(candidate, month), 0);
          const nextValue = Math.min(parsedValue, Math.max(0, available - otherAssigned));
          return { ...record, invest: nextValue };
        });

        return { ...account, monthlyRecords: records };
      }),
    );
  };


  const updatePensionContribution = (accountId: string, month: ProjectionMonth, value: string) => {
    if (isSaving) return;
    const nextValue = Math.max(0, parseMoneyInput(value));
    setDraftAccounts((currentAccounts) =>
      currentAccounts.map((account) =>
        account.id === accountId && isOpenInMonth(account, month.dateCode)
          ? {
              ...account,
              monthlyRecords: updateProjectionRecords(account.monthlyRecords, [month], (record) => ({
                ...record,
                invest: nextValue,
              })),
            }
          : account,
      ),
    );
  };
  const moveInvestmentAccountColumn = (accountId: string, direction: -1 | 1) => {
    const visibleIds = activeInvestmentAccounts.map((account) => account.id);
    const visibleIndex = visibleIds.indexOf(accountId);
    const nextVisibleIndex = visibleIndex + direction;
    if (
      visibleIndex < 0 ||
      nextVisibleIndex < 0 ||
      nextVisibleIndex >= visibleIds.length
    ) {
      return;
    }

    const swapWithId = visibleIds[nextVisibleIndex];
    setInvestmentAccountOrder((currentOrder) => {
      const knownIds = investmentAccounts.map((account) => account.id);
      const nextOrder = [
        ...currentOrder.filter((id) => knownIds.includes(id)),
        ...knownIds.filter((id) => !currentOrder.includes(id)),
      ];
      const currentIndex = nextOrder.indexOf(accountId);
      const swapIndex = nextOrder.indexOf(swapWithId);
      if (currentIndex < 0 || swapIndex < 0) return currentOrder;

      [nextOrder[currentIndex], nextOrder[swapIndex]] = [
        nextOrder[swapIndex],
        nextOrder[currentIndex],
      ];
      return nextOrder;
    });
  };

  const openCreateAccountModal = () => {
    setEditingAccountId(null);
    const defaultType: InvestmentAccountType =
      activeGroupId === 'retirement' ? '401k'
        : activeGroupId === 'hsa' ? 'HSA'
          : activeGroupId === 'pension' ? 'Pension'
            : 'Taxable';
    setAccountDraft(emptyInvestmentDraft(defaultType, `${calendarStart(yearOf(currentMonthCode))}-01`));
    setAccountError(undefined);
    setPensionValidationError(undefined);
    setContributionError(undefined);
    setIsAccountModalOpen(true);
  };

  const openEditAccountModal = (account: Account) => {
    setEditingAccountId(account.id);
    setAccountDraft(accountToInvestmentDraft(account));
    setAccountError(undefined);
    setPensionValidationError(undefined);
    setContributionError(undefined);
    setIsAccountModalOpen(true);
  };

  const closeAccountModal = () => {
    setEditingAccountId(null);
    setAccountDraft(emptyInvestmentDraft());
    setAccountError(undefined);
    setPensionValidationError(undefined);
    setContributionError(undefined);
    setIsAccountModalOpen(false);
  };

  const addContributionChange = () => {
    const id = accountDraft.yearlyContributionChanges.reduce((largest, change) => Math.max(largest, change.id), -1) + 1;
    nextContributionYearFocusId.current = id;
    setAccountDraft({
      ...accountDraft,
      yearlyContributionChanges: [...accountDraft.yearlyContributionChanges, { id, year: '', amount: '' }],
    });
  };

  const updateContributionChange = (id: number, field: ContributionError['field'], value: string) => {
    setContributionError(undefined);
    setAccountDraft((draft) => ({
      ...draft,
      yearlyContributionChanges: draft.yearlyContributionChanges.map((change) =>
        change.id === id ? { ...change, [field]: value } : change,
      ),
    }));
  };

  const removeContributionChange = (id: number) => {
    setContributionError(undefined);
    setAccountDraft((draft) => ({
      ...draft,
      yearlyContributionChanges: draft.yearlyContributionChanges.filter((change) => change.id !== id),
    }));
    addContributionChangeButton.current?.focus();
  };

  const saveInvestmentAccount = async () => {
    if (isSaving) return;
    const name = accountDraft.name.trim();
    const startingBalance = Number(accountDraft.startingBalance);
    const matchRate = Number(accountDraft.employerMatchRatePercent);
    const matchCap = Number(accountDraft.employerMatchCapPercent);
    const employerMatchAmount = Number(accountDraft.employerMatchAmount);
    const annualGrowth = Number(accountDraft.yieldRate);
    const hasStartingBalance = accountDraft.startingBalance.trim() !== '';
    const hasAnnualGrowth = accountDraft.yieldRate.trim() !== '';
    const isPension = accountDraft.investmentAccountType === 'Pension';

    if (
      !name ||
      name.length > maxAccountNameLength ||
      Number.isNaN(startingBalance) ||
      startingBalance < 0 ||
      startingBalance > maxAccountBalance ||
      (isPension &&
        (!hasStartingBalance ||
          !hasAnnualGrowth ||
          !accountDraft.employerName.trim() ||
          Number.isNaN(annualGrowth) ||
          annualGrowth < 0)) ||
      (needsPayrollSettings &&
        ((accountDraft.employerIncomeSourceId &&
            (Number.isNaN(matchRate) ||
              matchRate < 0 ||
              Number.isNaN(matchCap) ||
              matchCap < 0)) ||
          (!accountDraft.employerIncomeSourceId &&
            (Number.isNaN(employerMatchAmount) || employerMatchAmount < 0))))
    ) {
      if (isPension) {
        setPensionValidationError(
          'Enter a name, starting balance, annual growth percentage, and employer.',
        );
      }
      return;
    }

    const existingAccount = editingAccountId ? investmentAccounts.find((account) => account.id === editingAccountId) : undefined;
    const contributionPlan = needsPayrollSettings ? readContributionPlan(accountDraft, existingAccount?.yearlyContribution) : undefined;
    if (contributionPlan && 'message' in contributionPlan) {
      setContributionError(contributionPlan);
      const inputId = contributionPlan.rowId === undefined
        ? defaultContributionInputId
        : contributionChangeInputId(contributionPlan.rowId, contributionPlan.field);
      document.getElementById(inputId)?.focus();
      return;
    }

    setPensionValidationError(undefined);
    setContributionError(undefined);
    setIsSaving(true);
    setAccountError(undefined);
    try {
      const startDate = accountDraft.startDate || `${calendarStart(yearOf(currentMonthCode))}-01`;
      const payload = draftToAccountDraft(accountDraft, startDate, contributionPlan);
      if (editingAccountId) {
        if (!existingAccount) throw new Error('The investment account is unavailable.');
        const saved = await accountRepository.updateAccount(editingAccountId, {
          ...payload,
          columns: existingAccount.columns,
          monthlyRecords: existingAccount.monthlyRecords,
        });
        applySavedAccounts([saved]);
      } else {
        const created = await accountRepository.createAccount(payload);
        applySavedAccounts([created]);
        if (isPension) setSelectedPensionAccountId(created.id);
      }
      setActiveGroupId(getInvestmentGroupIdForType(accountDraft.investmentAccountType));
      closeAccountModal();
    } catch {
      setAccountError('Investment account could not be saved. Try again.');
    } finally {
      setIsSaving(false);
    }
  };

  const deleteInvestmentAccount = async (account: Account) => {
    if (isSaving || !window.confirm(`Delete ${account.name}?`)) return;
    setIsSaving(true);
    setAccountError(undefined);
    try {
      await accountRepository.deleteAccount(account.id);
      setAccounts((previous) => previous.filter(({ id }) => id !== account.id));
      setDraftAccounts((previous) => previous.filter(({ id }) => id !== account.id));
      setInvestmentAccountOrder((previous) => previous.filter((id) => id !== account.id));
    } catch {
      setAccountError('Investment account could not be deleted. Try again.');
    } finally {
      setIsSaving(false);
    }
  };

  const saveSchedule = async () => {
    if (isSaving) return;
    const changedAccounts = investmentAccounts.filter((account) => {
      const persisted = accounts.find((candidate) => candidate.id === account.id);
      return !persisted || JSON.stringify(account) !== JSON.stringify(persisted);
    });
    setIsSaving(true);
    setSaveError(undefined);
    try {
      if (changedAccounts.length === 0) return;
      const saved = await accountRepository.updateAccountsBatch(changedAccounts.map((account) => ({
        id: account.id,
        draft: toAccountDraft(account),
      })));
      applySavedAccounts(saved);
    } catch {
      setSaveError('Funding schedule could not be saved. Try again.');
    } finally {
      setIsSaving(false);
    }
  };

  if (isLoading) {
    return (
      <section className="empty-state" aria-live="polite">
        <span className="material-symbols-outlined" aria-hidden="true">
          sync
        </span>
        Loading funding schedule...
      </section>
    );
  }

  if (loadError) {
    return (
      <section className="empty-state" role="alert">
        <span className="material-symbols-outlined" aria-hidden="true">
          error
        </span>
        <h2>Schedule unavailable</h2>
        <p>{loadError}</p>
      </section>
    );
  }

  return (
    <section className="funding-schedule-shell" aria-label="Investment funding schedule">
      <section aria-labelledby="yearly-aggregate-statistics-heading">
        <h2 className="funding-schedule-summary-heading" id="yearly-aggregate-statistics-heading">
          Yearly Aggregate Statistics
        </h2>
        <p className="bank-projection-period" id="funding-schedule-period" aria-live="polite">{period.label}</p>
        <div className="funding-schedule-summary" aria-label="Funding schedule summary" aria-describedby="funding-schedule-period">
          {[
            { label: 'All Accounts', total: plannedTotal, showNet: true, tone: 'all' },
            { label: 'After-Tax Accounts', total: plannedTotalByGroup.get('taxable') ?? 0, showNet: true, tone: 'tax-advantaged' },
            { label: 'Before-Tax Accounts', total: plannedTotalByGroup.get('retirement') ?? 0, showNet: false, tone: 'tax-advantaged' },
            { label: 'HSA', total: plannedTotalByGroup.get('hsa') ?? 0, showNet: false, tone: 'tax-advantaged' },
          ].map((metric) => (
            <div className={`funding-schedule-summary-card funding-schedule-summary-card-${metric.tone}`} key={metric.label}>
              <span>{metric.label}</span>
            <strong>{formatMoney(metric.total)}</strong>
            <p>
              {formatPercent(periodIncome.gross > 0 ? (metric.total / periodIncome.gross) * 100 : undefined)} gross
              {metric.showNet
                ? ` / ${formatPercent(periodIncome.net > 0 ? (metric.total / periodIncome.net) * 100 : undefined)} net`
                : ''}
            </p>
          </div>          ))}
        </div>
      </section>

      {saveError ? (
        <div className="alert error-alert" role="alert">
          <span>{saveError}</span>
        </div>
      ) : null}
      {accountError && !isAccountModalOpen ? (
        <div className="alert error-alert" role="alert">
          <span>{accountError}</span>
        </div>
      ) : null}

      <section className="investment-workspace" aria-label="Investment account workspace">
        <div className="filter-tabs" role="tablist" aria-label="Investment account type" style={{ overflowX: 'auto', flexWrap: 'nowrap' }}>
          {investmentGroups.map((group) => (
            <button
              aria-selected={activeGroupId === group.id}
              className="filter-tab"
              key={group.id}
              role="tab"
              type="button"
              onClick={() => setActiveGroupId(group.id)}
            >
              {group.label}
            </button>
          ))}
        </div>
      </section>

      <section className="investment-account-manager" aria-label={`${activeGroup.label} investment accounts`}>
        <div className="investment-account-manager-header">
          <div>
            <h2>{activeGroup.label.endsWith('Accounts') ? activeGroup.label : `${activeGroup.label} Accounts`}</h2>
            <p>{activeGroup.description} {visibleCurrentMonths.length
              ? `Current contributions include scheduled amounts from ${formatProjectionMonth(visibleCurrentMonths[0])} through ${formatProjectionMonth(visibleCurrentMonths[visibleCurrentMonths.length - 1])}.`
              : 'All months in this period are upcoming.'}</p>
          </div>
        </div>

        <div className="funding-section-actions investment-list-actions">
          <button
            className="secondary-action compact-add-action"
            type="button"
            disabled={isSaving}
            onClick={openCreateAccountModal}
          >
            <span className="material-symbols-outlined" aria-hidden="true">
              add
            </span>
            Add Account
          </button>
        </div>

        {activeInvestmentAccounts.length === 0 ? (
          <p className="investment-account-empty">
            No {activeGroup.label.toLowerCase()} accounts. Add one to start planning this section.
          </p>
        ) : (
          <div className="investment-account-list compact-investment-list" role="list">
            {activeInvestmentAccounts.map((account) => {
              const brokerage = getBrokerageOption(account.investmentBrokerage);
              const contributions = contributionsByAccount.get(account.id);

              return (
                <article
                  className="account-selector-item investment-account-row"
                  key={account.id}
                  role="listitem"
                >
                  <div className="account-selector-item-left investment-account-row-main">
                    {account.investmentAccountType !== 'Pension' ? (
                      <span
                        className={`brokerage-icon ${brokerage.className}`}
                        aria-hidden="true"
                      >
                        {brokerage.icon}
                      </span>
                    ) : null}
                    <div className="investment-account-row-labels">
                      <span className="account-selector-item-name">{account.name}</span>
                      <span className="account-selector-item-type">
                        {account.investmentAccountType === 'Pension'
                          ? account.employerName || 'Employer not set'
                          : brokerage.label}
                        {isPayrollDeductible(account)
                          ? ` - ${formatYearlyContributionRates(account, visibleYears)}, ${
                              account.employerIncomeSourceId
                                ? `${account.employerMatchRatePercent || 0}% up to ${
                                    account.employerMatchCapPercent || 0
                                  }% of pay`
                                : `${formatMoney(account.employerMatchAmount || 0)} employer match`
                            }`
                          : ''}
                      </span>
                    </div>
                  </div>
                  <div className="account-selector-item-right">
                    <div className="investment-account-row-meta">
                      {visibleCurrentMonths.length ? (
                        <span className="account-selector-item-bal">
                          Current Contributions: {formatMoney(contributions?.current ?? 0)}
                        </span>
                      ) : null}
                      <span className="account-selector-item-type">
                        Planned Contributions: {formatMoney(contributions?.planned ?? 0)}
                      </span>
                    </div>
                    <div className="investment-account-actions">
                      {account.investmentAccountType === 'Pension' ? (
                        <button
                          className="secondary-action"
                          type="button"
                          aria-label={`View ${account.name} schedule`}
                          aria-controls={`pension-projection-${account.id}`}
                          aria-pressed={selectedPension?.id === account.id}
                          onClick={() => setSelectedPensionAccountId(account.id)}
                        >
                          View schedule
                        </button>
                      ) : null}
                      <button
                        className="link-button"
                        type="button"
                        disabled={isSaving}
                        aria-label={`Edit ${account.name}`}
                        onClick={() => openEditAccountModal(account)}
                      >
                        <span className="material-symbols-outlined" aria-hidden="true">
                          edit
                        </span>
                      </button>
                      <button
                        className="link-button link-button-danger"
                        type="button"
                        disabled={isSaving}
                        aria-label={`Delete ${account.name}`}
                        onClick={() => void deleteInvestmentAccount(account)}
                      >
                        <span className="material-symbols-outlined" aria-hidden="true">
                          close
                        </span>
                      </button>
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </section>

      {activeInvestmentAccounts.length === 0 ? (
        <section className="empty-state">
          <span className="material-symbols-outlined" aria-hidden="true">
            account_balance
          </span>
          <h2>No {activeGroup.label.toLowerCase()} accounts configured</h2>
          <p>Add an account above before assigning funding in this section.</p>
        </section>
      ) : (
        <>
          <div className="funding-section-actions table-save-actions">
            <button
              className="primary-action"
              type="button"
              onClick={() => void saveSchedule()}
              disabled={isSaving}
            >
              <span className="material-symbols-outlined" aria-hidden="true">
                save
              </span>
              {isSaving ? 'Saving...' : 'Save Changes'}
            </button>
          </div>
          {activeGroup.id === 'pension' && selectedPension ? (
            <div className="excel-table-fullwidth" id={`pension-projection-${selectedPension.id}`} role="region" aria-label={`${selectedPension.name} pension projection`}>
              <h3>{selectedPension.name} Projection</h3>
              <FinanceTable wrapperStyle={{ margin: 0 }} aria-label={`${selectedPension.name} pension projection`} aria-describedby="funding-schedule-period">
                <thead>
                  <tr>
                    <FinanceTableHeaderCell scope="col">Month</FinanceTableHeaderCell>
                    <FinanceTableHeaderCell scope="col">Starting Amount</FinanceTableHeaderCell>
                    <FinanceTableHeaderCell scope="col">Growth Amount</FinanceTableHeaderCell>
                    <FinanceTableHeaderCell scope="col" isEditable>Contribution</FinanceTableHeaderCell>
                    <FinanceTableHeaderCell scope="col">Total</FinanceTableHeaderCell>
                  </tr>
                </thead>
                <tbody>
                  {pensionProjectionRows.map((row) => (
                    <tr key={row.dateCode} className={getProjectionRowClass(row.dateCode, currentMonthCode)} aria-current={row.dateCode === currentMonthCode ? 'date' : undefined}>
                      <th className="excel-bold-col" scope="row">{row.name}</th>
                      <td><FinanceMoneyCellValue formatValue={formatMoney} value={row.startingAmount} /></td>
                      <td><FinanceMoneyCellValue formatValue={formatMoney} value={row.growthAmount} /></td>
                      <td>
                        <FinanceMoneyCellInput
                          aria-label={`${selectedPension.name} ${row.name} contribution`}
                          focusId={`pension-${selectedPension.id}-${row.dateCode}`}
                          disabled={isSaving || !isOpenInMonth(selectedPension, row.dateCode)}
                          formatValue={formatMoney}
                          value={row.contribution}
                          onValueChange={(nextValue) =>
                            updatePensionContribution(selectedPension.id, row, nextValue)
                          }
                        />
                      </td>
                      <td><FinanceMoneyCellValue className="excel-bold-col" formatValue={formatMoney} value={row.total} /></td>
                    </tr>
                  ))}
                </tbody>
              </FinanceTable>
            </div>
          ) : (
          <div className="excel-table-fullwidth">
            <FinanceTable wrapperStyle={{ margin: 0 }} aria-label={`${activeGroup.label} funding schedule`} aria-describedby="funding-schedule-period">
              <thead>
                <tr>
                  <FinanceTableHeaderCell>Month</FinanceTableHeaderCell>
                  {showsBudgetColumn ? <FinanceTableHeaderCell>Budget</FinanceTableHeaderCell> : null}
                  {activeInvestmentAccounts.flatMap((account, accountIndex) => {
                    const columnActions = {
                      isMoveLeftDisabled: accountIndex === 0,
                      isMoveRightDisabled: accountIndex === activeInvestmentAccounts.length - 1,
                      onMoveLeft: () => moveInvestmentAccountColumn(account.id, -1),
                      onMoveRight: () => moveInvestmentAccountColumn(account.id, 1),
                    };

                    if (isPayrollDeductible(account)) {
                      return [
                        <FinanceTableHeaderCell
                          key={`${account.id}-employee`}
                          {...columnActions}
                        >
                          {`${account.name} Employee`}
                        </FinanceTableHeaderCell>,
                        <FinanceTableHeaderCell key={`${account.id}-employer`}>
                          {`${account.name} Employer Match`}
                        </FinanceTableHeaderCell>,
                      ];
                    }

                    return [
                      <FinanceTableHeaderCell
                        key={account.id}
                        isEditable
                        {...columnActions}
                      >
                        {account.name}
                      </FinanceTableHeaderCell>,
                    ];
                  })}
                  <FinanceTableHeaderCell>Total</FinanceTableHeaderCell>
                  <FinanceTableHeaderCell>% Income (Gross)</FinanceTableHeaderCell>
                  <FinanceTableHeaderCell>% Income (Net)</FinanceTableHeaderCell>
                  {showsRemainingColumn ? (
                    <FinanceTableHeaderCell>Remaining</FinanceTableHeaderCell>
                  ) : null}
                </tr>
              </thead>
              <tbody>
                {scheduleMonths.map((month, monthIndex) => {
                  const { name, dateCode } = month;
                  const available = checkingAccounts.reduce(
                    (sum, account) => sum + getScheduledInvestment(account, dateCode),
                    0,
                  );
                  const assignedNonPayroll = nonPayrollInvestmentAccounts.reduce(
                    (sum, account) => sum + getScheduledInvestment(account, dateCode),
                    0,
                  );
                  const activeGroupTotal = getTotalContribution(activeInvestmentAccounts, dateCode, incomeSources);
                  const remaining = available - assignedNonPayroll;
                  const monthlyIncome = monthlyIncomeByDate.get(dateCode) ?? { gross: 0, net: 0 };

                  return (
                    <tr key={dateCode} className={getProjectionRowClass(dateCode, currentMonthCode)} aria-current={dateCode === currentMonthCode ? 'date' : undefined}>
                      <th className="excel-bold-col" scope="row">{name}</th>
                      {showsBudgetColumn ? (
                        <td>
                          <span className="excel-cell-val excel-bold-col">
                            {formatMoney(available)}
                          </span>
                        </td>
                      ) : null}
                      {activeInvestmentAccounts.flatMap((account) => {
                        if (isPayrollDeductible(account)) {
                          return [
                            <td key={`${account.id}-employee`}>
                              <FinanceMoneyCellValue
                                className="excel-bold-col"
                                formatValue={formatMoney}
                                value={getEmployeeContribution(account, dateCode)}
                              />
                            </td>,
                            <td key={`${account.id}-employer`}>
                              <FinanceMoneyCellValue
                                formatValue={formatMoney}
                                value={calculateEmployerMatch(account, incomeSources, dateCode)}
                              />
                            </td>,
                          ];
                        }

                        return [
                          <td key={account.id}>
                              <FinanceMoneyCellInput
                                aria-label={`${account.name} ${name} allocation`}
                                fillDownLabel={`Auto-populate ${account.name} from ${name} down`}
                                focusId={`investment-${account.id}-${dateCode}`}
                                formatValue={formatMoney}
                                value={getScheduledInvestment(account, dateCode)}
                                disabled={isSaving || !isOpenInMonth(account, dateCode)}
                                onFillDown={(nextValue) =>
                                  updateNonPayrollAllocation(
                                    account.id,
                                    scheduleMonths.slice(monthIndex),
                                    nextValue,
                                  )
                                }
                                onValueChange={(nextValue) =>
                                  updateNonPayrollAllocation(
                                    account.id,
                                    [month],
                                    nextValue,
                                  )
                                }
                              />
                          </td>,
                        ];
                      })}
                      <td><span className="excel-cell-val excel-bold-col">{formatMoney(activeGroupTotal)}</span></td>
                      <td><span className="excel-cell-val">{formatPercent(monthlyIncome.gross > 0 ? (activeGroupTotal / monthlyIncome.gross) * 100 : undefined)}</span></td>
                      <td><span className="excel-cell-val">{formatPercent(monthlyIncome.net > 0 && activeGroup.id !== 'retirement' && activeGroup.id !== 'hsa' ? (activeGroupTotal / monthlyIncome.net) * 100 : undefined)}</span></td>
                      {showsRemainingColumn ? (
                        <td>
                          <span
                            className="excel-cell-val excel-bold-col"
                            style={{
                              color:
                                remaining === available
                                  ? 'var(--md-sys-color-primary)'
                                  : remaining > 0 && remaining < available
                                    ? 'var(--md-sys-color-warning)'
                                    : remaining === 0
                                      ? 'var(--md-sys-color-on-surface-variant)'
                                      : 'var(--md-sys-color-error)',
                            }}
                          >
                            {formatMoney(remaining)}
                          </span>
                        </td>
                      ) : null}
                    </tr>
                  );
                })}
              </tbody>
            </FinanceTable>
          </div>
          )}

        </>
      )}

      {isAccountModalOpen ? (
        <div className="modal-overlay" onClick={closeAccountModal}>
          <div className="modal-container" role="dialog" aria-modal="true" aria-labelledby="investment-account-modal-title" style={{ maxHeight: '90vh', overflowY: 'auto' }} onClick={(event) => event.stopPropagation()}>
            <h2 id="investment-account-modal-title">{editingAccountId ? 'Edit Account' : 'Add Account'}</h2>
            {pensionValidationError ? <p role="alert" className="alert error-alert">{pensionValidationError}</p> : null}
            {accountError ? <p role="alert" className="alert error-alert">{accountError}</p> : null}
            <div className="modal-form">
              <label className="field">
                <span>Account Name</span>
                <input
                  value={accountDraft.name}
                  onChange={(event) =>
                    setAccountDraft({ ...accountDraft, name: event.target.value })
                  }
                  placeholder="e.g. Brokerage"
                  maxLength={maxAccountNameLength}
                  required
                  aria-invalid={Boolean(pensionValidationError && !accountDraft.name.trim())}
                  autoFocus
                />
              </label>

              {accountDraft.investmentAccountType !== 'Pension' ? (
              <label className="field">
                <span>Investment Account Type</span>
                <select
                  value={accountDraft.investmentAccountType}
                  onChange={(event) => {
                    const nextType = event.target.value as InvestmentAccountType;
                    setContributionError(undefined);
                    setAccountDraft({
                      ...accountDraft,
                      investmentAccountType: nextType,
                      manageHoldings:
                        nextType === '401k' || nextType === 'Pension'
                          ? false
                          : accountDraft.manageHoldings,
                    });
                  }}
                  style={{ border: '1.5px solid var(--md-sys-color-outline)', borderRadius: 'var(--md-sys-shape-corner-s)', height: '48px', color: 'var(--md-sys-color-on-surface)', backgroundColor: 'transparent', padding: '10px' }}
                >
                  <option value="Taxable" style={{ backgroundColor: 'var(--md-sys-color-surface)' }}>Taxable</option>
                  <option value="401k" style={{ backgroundColor: 'var(--md-sys-color-surface)' }}>401k</option>
                  <option value="IRA" style={{ backgroundColor: 'var(--md-sys-color-surface)' }}>IRA</option>
                  <option value="HSA" style={{ backgroundColor: 'var(--md-sys-color-surface)' }}>HSA</option>
                  <option value="Pension" style={{ backgroundColor: 'var(--md-sys-color-surface)' }}>Pension</option>
                </select>
              </label>
              ) : null}

              {accountDraft.investmentAccountType !== 'Pension' ? (
                <>
              <label className={`column-mode-option${accountDraft.manageHoldings ? ' selected' : ''}`}>
                <input
                  className="income-credit-checkbox"
                  type="checkbox"
                  checked={accountDraft.manageHoldings}
                  onChange={(event) =>
                    setAccountDraft({
                      ...accountDraft,
                      manageHoldings: event.target.checked,
                    })
                  }
                />
                <span>Manage Holdings</span>
              </label>

              <label className="field">
                <span>Brokerage</span>
                <select
                  value={accountDraft.investmentBrokerage}
                  onChange={(event) =>
                    setAccountDraft({
                      ...accountDraft,
                      investmentBrokerage: event.target.value as InvestmentBrokerage,
                    })
                  }
                  style={{ border: '1.5px solid var(--md-sys-color-outline)', borderRadius: 'var(--md-sys-shape-corner-s)', height: '48px', color: 'var(--md-sys-color-on-surface)', backgroundColor: 'transparent', padding: '10px' }}
                >
                  {brokerageOptions.map((option) => (
                    <option
                      key={option.value}
                      value={option.value}
                      style={{ backgroundColor: 'var(--md-sys-color-surface)' }}
                    >
                      {option.label}
                    </option>
                  ))}
                </select>
              </label>
                </>
              ) : null}

              <label className="field">
                <span>Starting Balance</span>
                <div className="input-wrapper">
                  <span className="input-prefix" aria-hidden="true">$</span>
                  <input
                    value={accountDraft.startingBalance}
                    onChange={(event) =>
                      setAccountDraft({
                        ...accountDraft,
                        startingBalance: event.target.value,
                      })
                    }
                    placeholder="0.00"
                    inputMode="decimal"
                    required={accountDraft.investmentAccountType === 'Pension'}
                    aria-invalid={Boolean(pensionValidationError && !accountDraft.startingBalance.trim())}
                    data-has-prefix="true"
                  />
                </div>
              </label>

              <label className="field">
                <span>Start Month</span>
                <input
                  type="month"
                  value={toMonthInputValue(accountDraft.startDate)}
                  onChange={(event) =>
                    setAccountDraft({
                      ...accountDraft,
                      startDate: toStoredMonthStart(event.target.value),
                    })
                  }
                />
              </label>

              <label className="field">
                <span>{accountDraft.investmentAccountType === 'Pension' ? 'Annual Growth (%)' : 'Yield / APY (%)'}</span>
                <input
                  type="number"
                  step="0.01"
                  min="0"
                  required={accountDraft.investmentAccountType === 'Pension'}
                  aria-invalid={Boolean(pensionValidationError && (!accountDraft.yieldRate.trim() || Number(accountDraft.yieldRate) < 0))}
                  value={accountDraft.yieldRate}
                  onChange={(event) =>
                    setAccountDraft({ ...accountDraft, yieldRate: event.target.value })
                  }
                  placeholder="e.g. 7"
                />
              </label>

              {accountDraft.investmentAccountType === 'Pension' ? (
                <label className="field">
                  <span>Employer</span>
                  <input
                    value={accountDraft.employerName}
                    onChange={(event) =>
                      setAccountDraft({ ...accountDraft, employerName: event.target.value })
                    }
                    placeholder="e.g. City of Chicago"
                    maxLength={maxAccountNameLength}
                    required
                    aria-invalid={Boolean(pensionValidationError && !accountDraft.employerName.trim())}
                  />
                </label>
              ) : null}
              {!needsPayrollSettings && accountDraft.yearlyContributionChanges.length > 0 ? (
                <p className="investment-contribution-help" role="status">
                  Saving this account type removes its contribution changes.
                </p>
              ) : null}
              {needsPayrollSettings ? (
                <>
                  <div className="field">
                    <label htmlFor={defaultContributionInputId}><span>Default Yearly Contribution</span></label>
                    <div className="input-wrapper">
                      <span className="input-prefix" aria-hidden="true">$</span>
                      <input
                        id={defaultContributionInputId}
                        value={accountDraft.yearlyContribution}
                        onChange={(event) => {
                          setContributionError(undefined);
                          setAccountDraft({ ...accountDraft, yearlyContribution: event.target.value });
                        }}
                        placeholder="0.00"
                        inputMode="decimal"
                        data-has-prefix="true"
                        disabled={isSaving}
                        aria-invalid={Boolean(contributionError && contributionError.rowId === undefined)}
                        aria-describedby={contributionError && contributionError.rowId === undefined
                          ? `investment-contribution-help ${contributionErrorId}`
                          : 'investment-contribution-help'}
                      />
                    </div>
                  </div>

                  <fieldset className="investment-contribution-schedule" aria-describedby="investment-contribution-help" disabled={isSaving}>
                    <legend>Contribution Changes</legend>
                    <p className="investment-contribution-help" id="investment-contribution-help">
                      The default amount applies before the first change. Each new amount applies from January of its effective year until the next change.
                    </p>
                    {contributionError ? <p id={contributionErrorId} className="investment-contribution-help form-error" role="alert">{contributionError.message}</p> : null}
                    {accountDraft.yearlyContributionChanges.map((change, index) => {
                      const yearInvalid = contributionError?.rowId === change.id && contributionError.field === 'year';
                      const amountInvalid = contributionError?.rowId === change.id && contributionError.field === 'amount';
                      return (
                        <div className="investment-contribution-change" role="group" aria-label={`Contribution change ${index + 1}`} key={change.id}>
                          <label className="field">
                            <span>Effective Year</span>
                            <input
                              id={contributionChangeInputId(change.id, 'year')}
                              ref={(input) => {
                                if (input && nextContributionYearFocusId.current === change.id) {
                                  nextContributionYearFocusId.current = undefined;
                                  input.focus();
                                }
                              }}
                              inputMode="numeric"
                              value={change.year}
                              onChange={(event) => updateContributionChange(change.id, 'year', event.target.value)}
                              aria-invalid={yearInvalid}
                              aria-describedby={yearInvalid ? contributionErrorId : undefined}
                            />
                          </label>
                          <div className="field">
                            <label htmlFor={contributionChangeInputId(change.id, 'amount')}><span>Annual Amount</span></label>
                            <div className="input-wrapper">
                              <span className="input-prefix" aria-hidden="true">$</span>
                              <input
                                id={contributionChangeInputId(change.id, 'amount')}
                                inputMode="decimal"
                                value={change.amount}
                                onChange={(event) => updateContributionChange(change.id, 'amount', event.target.value)}
                                aria-invalid={amountInvalid}
                                aria-describedby={amountInvalid ? contributionErrorId : undefined}
                                data-has-prefix="true"
                              />
                            </div>
                          </div>
                          <button className="secondary-action" type="button" aria-label={`Remove contribution change ${index + 1}`} onClick={() => removeContributionChange(change.id)}>
                            Remove
                          </button>
                        </div>
                      );
                    })}
                    <button className="secondary-action" type="button" ref={addContributionChangeButton} onClick={addContributionChange}>
                      Add Contribution Change
                    </button>
                  </fieldset>

                  <label className="field">
                    <span>Employer</span>
                    <select
                      value={accountDraft.employerIncomeSourceId}
                      onChange={(event) => {
                        const selectedEmployer = incomeSources.find(
                          (source) => source.id === event.target.value,
                        );
                        setAccountDraft({
                          ...accountDraft,
                          employerIncomeSourceId: event.target.value,
                          employerMatchStartDate: event.target.value
                            ? getEmployerMatchDefaultStartDate(selectedEmployer)
                            : '',
                        });
                      }}
                      style={{ border: '1.5px solid var(--md-sys-color-outline)', borderRadius: 'var(--md-sys-shape-corner-s)', height: '48px', color: 'var(--md-sys-color-on-surface)', backgroundColor: 'transparent', padding: '10px' }}
                    >
                      <option value="" style={{ backgroundColor: 'var(--md-sys-color-surface)' }}>No employer attached</option>
                      {incomeSources.map((source) => (
                        <option key={source.id} value={source.id} style={{ backgroundColor: 'var(--md-sys-color-surface)' }}>
                          {source.name}
                        </option>
                      ))}
                    </select>
                  </label>

                  {accountDraft.employerIncomeSourceId ? (
                    <>
                      <label className="field">
                        <span>Match Start Month</span>
                        <input
                          type="month"
                          value={toMonthInputValue(accountDraft.employerMatchStartDate)}
                          onChange={(event) =>
                            setAccountDraft({
                              ...accountDraft,
                              employerMatchStartDate: toStoredMonthStart(event.target.value),
                            })
                          }
                        />
                      </label>

                      <label className="field">
                        <span>Match Rate (%)</span>
                        <input
                          type="number"
                          min="0"
                          step="0.01"
                          value={accountDraft.employerMatchRatePercent}
                          onChange={(event) =>
                            setAccountDraft({
                              ...accountDraft,
                              employerMatchRatePercent: event.target.value,
                            })
                          }
                          placeholder="100"
                        />
                      </label>

                      <label className="field">
                        <span>Match Cap (% of pay)</span>
                        <input
                          type="number"
                          min="0"
                          step="0.01"
                          value={accountDraft.employerMatchCapPercent}
                          onChange={(event) =>
                            setAccountDraft({
                              ...accountDraft,
                              employerMatchCapPercent: event.target.value,
                            })
                          }
                          placeholder="3"
                        />
                      </label>
                    </>
                  ) : (
                    <label className="field">
                      <span>Expected Monthly Employer Match</span>
                      <div className="input-wrapper">
                        <span className="input-prefix" aria-hidden="true">$</span>
                        <input
                          value={accountDraft.employerMatchAmount}
                          onChange={(event) =>
                            setAccountDraft({
                              ...accountDraft,
                              employerMatchAmount: event.target.value,
                            })
                          }
                          placeholder="0.00"
                          inputMode="decimal"
                          data-has-prefix="true"
                        />
                      </div>
                    </label>
                  )}
                </>
              ) : null}
            </div>

            <div className="modal-actions">
              <button className="secondary-action" type="button" onClick={closeAccountModal}>
                Cancel
              </button>
              <button
                className="primary-action"
                type="button"
                onClick={() => void saveInvestmentAccount()}
                disabled={isSaving}
              >
                {isSaving ? 'Saving...' : editingAccountId ? 'Save Account' : 'Create Account'}
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </section>
  );
}

