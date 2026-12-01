export type AccountType = 'Checking' | 'Savings' | 'Investment';

export type InvestmentAccountType = 'Taxable' | '401k' | 'IRA' | 'HSA' | 'Pension';
export type InvestmentBrokerage = 'Fidelity' | 'eTrade' | 'Robinhood';

export type AccountColumn = {
  id: string;
  name: string;
  icon?: string; // e.g. "credit_card"
  isDeleted?: boolean; // soft-delete
  hiddenFromMonth?: string | null; // Inclusive YYYY-MM cutoff for presentation and projections.
};

export type MonthlyRecord = {
  month: string; // e.g. "Jan-26"
  credit: number;
  additionalIncome?: number;
  outflows: Record<string, number>; // key is column id or name
  invest: number;
  savings: number;
};

export type Account = {
  id: string;
  name: string;
  type: AccountType;
  startingBalance: number;
  minimumAmount?: number | null;
  startDate: string; // YYYY-MM-DD
  yieldRate: number; // APY percentage
  assignedIncomeSourceIds: string[];
  savingsAccountId?: string;
  investmentAccountType?: InvestmentAccountType;
  investmentBrokerage?: InvestmentBrokerage;
  manageHoldings?: boolean;
  yearlyContribution?: number;
  yearlyContributionChanges?: Record<string, number>;
  employerIncomeSourceId?: string;
  employerMatchRatePercent?: number;
  employerMatchCapPercent?: number;
  employerMatchStartDate?: string;
  employerMatchAmount?: number;
  employerMatchPercent?: number;
  employerName?: string;
  columns: AccountColumn[];
  monthlyRecords: MonthlyRecord[];
  createdAt: string;
  updatedAt: string;
};

export type AccountDraft = {
  name: string;
  type: AccountType;
  startingBalance: string;
  minimumAmount?: string;
  startDate: string;
  yieldRate: string;
  assignedIncomeSourceIds: string[];
  savingsAccountId: string;
  investmentAccountType: InvestmentAccountType;
  investmentBrokerage: InvestmentBrokerage;
  manageHoldings: boolean;
  yearlyContribution: string;
  yearlyContributionChanges?: Record<string, number>;
  employerIncomeSourceId: string;
  employerMatchRatePercent: string;
  employerMatchCapPercent: string;
  employerMatchStartDate: string;
  employerMatchAmount: string;
  employerMatchPercent: string;
  employerName?: string;
  columns: AccountColumn[];
  monthlyRecords: MonthlyRecord[];
};

export const projectionMonthsList = [
  'Jan-26',
  'Feb-26',
  'Mar-26',
  'Apr-26',
  'May-26',
  'Jun-26',
  'Jul-26',
  'Aug-26',
  'Sep-26',
  'Oct-26',
  'Nov-26',
  'Dec-26',
];

export const defaultMonthlyRecords = (): MonthlyRecord[] =>
  projectionMonthsList.map((month) => ({
    month,
    credit: 0,
    additionalIncome: 0,
    outflows: {},
    invest: 0,
    savings: 0,
  }));

export const emptyAccountDraft = (): AccountDraft => ({
  name: '',
  type: 'Checking',
  startingBalance: '',
  minimumAmount: '',
  startDate: '2026-01-01',
  yieldRate: '',
  assignedIncomeSourceIds: [],
  savingsAccountId: '',
  investmentAccountType: 'Taxable',
  investmentBrokerage: 'Fidelity',
  manageHoldings: true,
  yearlyContribution: '',
  employerIncomeSourceId: '',
  employerMatchRatePercent: '100',
  employerMatchCapPercent: '3',
  employerMatchStartDate: '',
  employerMatchAmount: '',
  employerMatchPercent: '0',
  employerName: '',
  columns: [],
  monthlyRecords: defaultMonthlyRecords(),
});

export const toAccountDraft = (account: Account): AccountDraft => ({
  name: account.name,
  type: account.type,
  startingBalance: String(account.startingBalance),
  minimumAmount: account.minimumAmount ? String(account.minimumAmount) : '',
  startDate: account.startDate ?? '2026-01-01',
  yieldRate: account.yieldRate !== undefined ? String(account.yieldRate) : '',
  assignedIncomeSourceIds: [...(account.assignedIncomeSourceIds || [])],
  savingsAccountId: account.savingsAccountId || '',
  investmentAccountType: account.investmentAccountType || 'Taxable',
  investmentBrokerage: account.investmentBrokerage || 'Fidelity',
  manageHoldings:
    account.type === 'Investment'
      ? account.manageHoldings ?? account.investmentAccountType !== '401k'
      : false,
  yearlyContribution:
    account.yearlyContribution !== undefined ? String(account.yearlyContribution) : '',
  yearlyContributionChanges: account.yearlyContributionChanges && { ...account.yearlyContributionChanges },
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
    account.employerMatchAmount !== undefined ? String(account.employerMatchAmount) : '',
  employerMatchPercent:
    account.employerMatchPercent !== undefined ? String(account.employerMatchPercent) : '0',
  employerName: account.employerName || '',
  columns: (account.columns || []).map((c) => ({ ...c })),
  monthlyRecords: account.monthlyRecords.map((r) => ({
    ...r,
    outflows: { ...r.outflows },
  })),
});
