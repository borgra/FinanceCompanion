export type IncomeSourceType = 'Salary';

export const incomeCadences = ['Weekly', 'Bi-weekly', 'Semi-monthly', 'Monthly'] as const;
export type IncomeCadence = typeof incomeCadences[number];

export type PaycheckOverride = {
  scheduledDate: string;
  date?: string;
  amount?: number;
};

export type PaySchedule = {
  startDate: string;
  overrides: PaycheckOverride[];
};

export type IncomeSourceStatus = 'Active' | 'Inactive';

export type IncomePeriod = {
  id: string;
  startDate: string;
  endDate?: string;
  yearlyGrossAmount: number;
  netPercentage: number;
};

export type IncomePeriodDraft = {
  id: string;
  startDate: string;
  endDate: string;
  yearlyGrossAmount: string;
  netPercentage: string;
};

export type IncomeSource = {
  id: string;
  name: string;
  type: IncomeSourceType;
  cadence: IncomeCadence | 'Annual';
  periods: IncomePeriod[];
  paySchedule?: PaySchedule | null;
  status: IncomeSourceStatus;
  createdAt: string;
  updatedAt: string;
};

export type IncomeSourceDraft = {
  name: string;
  periods: IncomePeriodDraft[];
  cadence?: IncomeCadence;
  paySchedule?: PaySchedule;
  status: IncomeSourceStatus;
};

export type IncomeSourceFilter = 'All' | IncomeSourceStatus;

export const salaryIncomeType: IncomeSourceType = 'Salary';

export const salaryIncomeCadence: IncomeCadence = 'Bi-weekly';

export const emptyIncomePeriodDraft = (): IncomePeriodDraft => ({
  id: crypto.randomUUID(),
  startDate: '',
  endDate: '',
  yearlyGrossAmount: '',
  netPercentage: '',
});

export const emptyIncomeSourceDraft = (): IncomeSourceDraft => ({
  name: '',
  periods: [emptyIncomePeriodDraft()],
  status: 'Active',
});

export const toIncomeSourceDraft = (
  source: IncomeSource,
): IncomeSourceDraft => ({
  name: source.name,
  cadence: incomeCadences.find((cadence) => cadence === source.cadence),
  paySchedule: source.paySchedule ? copyPaySchedule(source.paySchedule) : undefined,
  periods: source.periods.map((period) => ({
    id: period.id,
    startDate: period.startDate,
    endDate: period.endDate ?? '',
    yearlyGrossAmount: String(period.yearlyGrossAmount),
    netPercentage: String(period.netPercentage),
  })),
  status: source.status,
});

export const copyPaySchedule = (schedule: PaySchedule): PaySchedule => ({
  startDate: schedule.startDate,
  overrides: schedule.overrides.map(({ scheduledDate, date, amount }) => ({
    scheduledDate,
    ...(date != null ? { date } : {}),
    ...(amount != null ? { amount } : {}),
  })),
});
