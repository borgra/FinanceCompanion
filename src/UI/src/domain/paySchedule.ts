import { sumMoney } from './accountMinimum';
import type { IncomeCadence, IncomePeriod, IncomeSource } from './incomeSource';

export type Paycheck = {
  scheduledDate: string;
  date: string;
  amount: number;
};

const daysInMilliseconds = 86_400_000;
const paymentsPerYear: Record<IncomeCadence, number> = {
  Weekly: 52,
  'Bi-weekly': 26,
  'Semi-monthly': 24,
  Monthly: 12,
};

const dateCode = (date: Date): string => date.toISOString().slice(0, 10);

function parseDate(value: string): Date | undefined {
  if (!/^(?!0000)\d{4}-\d{2}-\d{2}$/.test(value)) return undefined;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && dateCode(date) === value ? date : undefined;
}

export const isPayCalendarDate = (value: string): boolean => parseDate(value) !== undefined;

export type IncomeDateBounds = Pick<IncomePeriod, 'startDate' | 'endDate'>;

const isIncomeDateRange = ({ startDate, endDate }: IncomeDateBounds): boolean =>
  isPayCalendarDate(startDate) && (!endDate || (isPayCalendarDate(endDate) && startDate <= endDate));

export function getIncomeDateBounds(periods: IncomeDateBounds[]): IncomeDateBounds | undefined {
  let earliestStart: string | undefined;
  let latestEnd: string | undefined;
  let hasOpenEnd = false;
  for (const { startDate, endDate } of periods.filter(isIncomeDateRange)) {
    if (!earliestStart || startDate < earliestStart) earliestStart = startDate;
    if (!endDate) hasOpenEnd = true;
    else if (!latestEnd || endDate > latestEnd) latestEnd = endDate;
  }
  return earliestStart ? { startDate: earliestStart, endDate: hasOpenEnd ? undefined : latestEnd } : undefined;
}

export const isWithinIncomeDateBounds = (date: string, bounds: IncomeDateBounds): boolean =>
  date >= bounds.startDate && (!bounds.endDate || date <= bounds.endDate);

const monthIndex = (date: Date): number => date.getUTCFullYear() * 12 + date.getUTCMonth();

function monthlyDates(month: number, anchorDay: number, cadence: IncomeCadence): string[] {
  const year = Math.floor(month / 12);
  const monthNumber = month % 12;
  const end = new Date(0);
  end.setUTCFullYear(year, monthNumber + 1, 0);
  const days = cadence === 'Semi-monthly'
    ? [anchorDay, anchorDay <= 15 ? anchorDay + 15 : anchorDay - 15]
    : [anchorDay];
  const prefix = dateCode(end).slice(0, 8);
  return days.map((day) => `${prefix}${String(Math.min(day, end.getUTCDate())).padStart(2, '0')}`);
}

function recurrenceDates(start: Date, cadence: IncomeCadence, from: Date, through: Date): string[] {
  const first = Math.max(start.getTime(), from.getTime());
  if (first > through.getTime()) return [];
  const dates: string[] = [];

  if (cadence === 'Weekly' || cadence === 'Bi-weekly') {
    const interval = daysInMilliseconds * (cadence === 'Weekly' ? 7 : 14);
    const offset = Math.ceil((first - start.getTime()) / interval);
    for (let time = start.getTime() + offset * interval; time <= through.getTime(); time += interval) {
      dates.push(dateCode(new Date(time)));
    }
    return dates;
  }

  const fromCode = dateCode(new Date(first));
  const throughCode = dateCode(through);
  for (let month = monthIndex(new Date(first)); month <= monthIndex(through); month += 1) {
    dates.push(...monthlyDates(month, start.getUTCDate(), cadence)
      .filter((date) => date >= fromCode && date <= throughCode));
  }
  return dates;
}

export function isPayScheduleDate(startDate: string, cadence: IncomeCadence, scheduledDate: string): boolean {
  const start = parseDate(startDate);
  const date = parseDate(scheduledDate);
  return Boolean(start && date && recurrenceDates(start, cadence, date, date).length);
}

export function getPaychecks(
  source: Pick<IncomeSource, 'paySchedule' | 'cadence' | 'periods'>,
  rangeStart: string,
  rangeEnd: string,
): Paycheck[] {
  const { paySchedule, cadence, periods } = source;
  if (!paySchedule || cadence === 'Annual') return [];
  const bounds = getIncomeDateBounds(periods);
  if (!bounds || !isPayCalendarDate(rangeStart) || !isPayCalendarDate(rangeEnd)) return [];
  const firstDate = rangeStart < bounds.startDate ? bounds.startDate : rangeStart;
  const lastDate = bounds.endDate && rangeEnd > bounds.endDate ? bounds.endDate : rangeEnd;
  const start = parseDate(paySchedule.startDate);
  const from = parseDate(firstDate);
  const through = parseDate(lastDate);
  if (!start || !from || !through || from > through) return [];

  const overrides = new Map(paySchedule.overrides.map((item) => [item.scheduledDate, item]));
  const scheduledDates = new Set(recurrenceDates(start, cadence, from, through));
  // A moved paycheck can post in this range even when its original occurrence is outside it.
  for (const { scheduledDate, date } of overrides.values()) {
    if (date && date >= firstDate && date <= lastDate &&
        isPayScheduleDate(paySchedule.startDate, cadence, scheduledDate)) {
      scheduledDates.add(scheduledDate);
    }
  }

  const validPeriods = periods.filter(isIncomeDateRange);
  const paychecks: Paycheck[] = [];
  for (const scheduledDate of scheduledDates) {
    const override = overrides.get(scheduledDate);
    // Keep the original posting date when a saved date edit falls outside the current source dates.
    const date = override?.date && isWithinIncomeDateBounds(override.date, bounds) ? override.date : scheduledDate;
    if (date < firstDate || date > lastDate) continue;
    const period = validPeriods.find(({ startDate, endDate }) =>
      startDate <= scheduledDate && (!endDate || scheduledDate <= endDate));
    if (!period) continue;
    const estimatedNetPay = period.yearlyGrossAmount * (period.netPercentage / 100) / paymentsPerYear[cadence];
    paychecks.push({
      scheduledDate,
      date,
      amount: override?.amount ?? sumMoney(estimatedNetPay),
    });
  }
  return paychecks.sort((left, right) =>
    left.date.localeCompare(right.date) || left.scheduledDate.localeCompare(right.scheduledDate));
}
