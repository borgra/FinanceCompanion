import type { MonthlyRecord } from './account';

const monthNames = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export type ProjectionMonth = {
  name: string;
  dateCode: string;
};

const monthIndex = (dateCode: string): number =>
  Number(dateCode.slice(0, 4)) * 12 + Number(dateCode.slice(5, 7)) - 1;

export const monthDistance = (from: string, to: string): number =>
  monthIndex(to) - monthIndex(from);

export function projectionMonth(dateCode: string, offset = 0): ProjectionMonth {
  const index = monthIndex(dateCode) + offset;
  const year = Math.floor(index / 12);
  const month = index % 12;
  const fullYear = String(year).padStart(4, '0');
  return {
    dateCode: `${fullYear}-${String(month + 1).padStart(2, '0')}`,
    name: `${monthNames[month]}-${year >= 2000 && year <= 2099 ? fullYear.slice(2) : fullYear}`,
  };
}

export function recordMonthCode(month: string): string | undefined {
  const match = /^([A-Za-z]{3})-(\d{2}|\d{4})$/.exec(month);
  if (!match) return undefined;
  const index = monthNames.indexOf(match[1]);
  if (index === -1) return undefined;
  const year = match[2].length === 2 ? `20${match[2]}` : match[2];
  return `${year}-${String(index + 1).padStart(2, '0')}`;
}

export const calendarStart = (year: number): string => `${String(year).padStart(4, '0')}-01`;

export const yearOf = (dateCode: string): number => Number(dateCode.slice(0, 4));

export const projectionMonthsFrom = (start: string, count = 12): ProjectionMonth[] =>
  Array.from({ length: count }, (_, index) => projectionMonth(start, index));

export const formatProjectionMonth = ({ name, dateCode }: ProjectionMonth): string =>
  `${name.slice(0, 3)} ${dateCode.slice(0, 4)}`;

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
