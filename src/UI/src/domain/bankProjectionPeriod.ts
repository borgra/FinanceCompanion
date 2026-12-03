import type { AccountColumn, MonthlyRecord } from './account';
import { sumMoney } from './accountMinimum';
import type { IncomeSource } from './incomeSource';
import { getPaychecks, type Paycheck } from './paySchedule';
import { type ProjectionMonth, recordMonthCode } from './projectionPeriod';

export type ScheduledIncomeTransaction = Paycheck & {
  sourceId: string;
  sourceName: string;
};

export function scheduledIncomeForMonth(
  sources: IncomeSource[],
  monthCode: string,
  openingDate?: string,
) {
  const monthStart = `${monthCode}-01`;
  const monthEndDate = new Date(`${monthStart}T00:00:00Z`);
  monthEndDate.setUTCMonth(monthEndDate.getUTCMonth() + 1, 0);
  const monthEnd = monthEndDate.toISOString().slice(0, 10);
  const from = openingDate && openingDate > monthStart ? openingDate : monthStart;
  const transactions: ScheduledIncomeTransaction[] = sources.flatMap((source) =>
    getPaychecks(source, from, monthEnd).map((paycheck) => ({
      ...paycheck,
      sourceId: source.id,
      sourceName: source.name,
    })),
  );
  transactions.sort((left, right) => left.date.localeCompare(right.date));
  return { transactions, total: sumMoney(...transactions.map(({ amount }) => amount)) };
}

export function activeAssignedIncomeSources(sources: IncomeSource[], assignedIds: string[]): IncomeSource[] {
  const assigned = new Set(assignedIds);
  return sources.filter((source) => source.status === 'Active' && assigned.has(source.id));
}

export function isLedgerColumnActive(column: AccountColumn, month: string): boolean {
  return !column.hiddenFromMonth || month < column.hiddenFromMonth;
}

export function isValidLedgerHideMonth(month: string): boolean {
  return /^(?!0000)\d{4}-(0[1-9]|1[0-2])$/.test(month);
}

export const emptyProjectionRecord = (month: ProjectionMonth): MonthlyRecord => ({
  month: month.name,
  credit: 0,
  additionalIncome: 0,
  outflows: {},
  invest: 0,
  savings: 0,
});

export function updateProjectionRecords(
  records: MonthlyRecord[],
  months: ProjectionMonth[],
  update: (record: MonthlyRecord, dateCode: string) => MonthlyRecord,
): MonthlyRecord[] {
  const updatedByMonth = new Map<string, MonthlyRecord>();
  const otherRecords: MonthlyRecord[] = [];
  for (const record of records) {
    const code = recordMonthCode(record.month);
    if (code) updatedByMonth.set(code, record);
    else otherRecords.push(record);
  }
  for (const month of months) {
    const record = updatedByMonth.get(month.dateCode) ?? emptyProjectionRecord(month);
    updatedByMonth.set(month.dateCode, update(record, month.dateCode));
  }
  return [
    ...Array.from(updatedByMonth).sort(([first], [second]) => first.localeCompare(second)).map(([, record]) => record),
    ...otherRecords,
  ];
}
