import type { AccountColumn, MonthlyRecord } from './account';
import { type ProjectionMonth, recordMonthCode } from './projectionPeriod';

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
