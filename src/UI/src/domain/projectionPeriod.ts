const monthNames = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export type ProjectionMonth = {
  name: string;
  dateCode: string;
};

export type ProjectionMode = 'calendar' | 'rolling';

export type ProjectionPeriod = {
  mode: ProjectionMode;
  calendarYear: number;
  currentMonthCode: string;
  months: ProjectionMonth[];
  label: string;
};

export const localMonthCode = (date = new Date()): string =>
  `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;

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

export function createProjectionPeriod(
  currentMonthCode: string,
  calendarYear = yearOf(currentMonthCode),
  mode: ProjectionMode = 'calendar',
): ProjectionPeriod {
  const start = mode === 'rolling' ? projectionMonth(currentMonthCode, -6).dateCode : calendarStart(calendarYear);
  const months = projectionMonthsFrom(start);
  const label = mode === 'rolling'
    ? `Rolling year · ${formatProjectionMonth(months[0])}–${formatProjectionMonth(months[months.length - 1])}`
    : `Calendar year ${calendarYear}`;
  return { mode, calendarYear, currentMonthCode, months, label };
}
