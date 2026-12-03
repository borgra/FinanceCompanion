import { describe, expect, it } from 'vitest';
import type { IncomeCadence, IncomePeriod, PaycheckOverride } from './incomeSource';
import { getPaychecks, isPayCalendarDate, isPayScheduleDate } from './paySchedule';

const salary: IncomePeriod = {
  id: 'salary',
  startDate: '2024-01-01',
  yearlyGrossAmount: 62_400,
  netPercentage: 75,
};

function source(cadence: IncomeCadence, startDate: string, overrides: PaycheckOverride[] = []) {
  return { cadence, periods: [salary], paySchedule: { startDate, overrides } };
}

describe('pay schedule', () => {
  it('anchors weekly and biweekly dates across the daylight saving change', () => {
    const dates = (cadence: IncomeCadence) =>
      getPaychecks(source(cadence, '2026-02-27'), '2026-03-01', '2026-03-31')
        .map(({ date }) => date);
    expect(dates('Weekly')).toEqual(['2026-03-06', '2026-03-13', '2026-03-20', '2026-03-27']);
    expect(dates('Bi-weekly')).toEqual(['2026-03-13', '2026-03-27']);
  });

  it('clamps monthly dates to month-end and recovers the original day', () => {
    const paychecks = getPaychecks(source('Monthly', '2024-01-31'), '2024-01-01', '2024-03-31');
    expect(paychecks.map(({ date }) => date)).toEqual(['2024-01-31', '2024-02-29', '2024-03-31']);
    expect(paychecks.map(({ amount }) => amount)).toEqual([3900, 3900, 3900]);
    expect(isPayCalendarDate('2026-02-29')).toBe(false);
    expect(isPayScheduleDate('2024-01-31', 'Monthly', '2024-03-29')).toBe(false);
  });

  it('starts semi-monthly pay on the selected date and pairs it with a second day', () => {
    const paychecks = getPaychecks(source('Semi-monthly', '2026-01-31'), '2026-01-01', '2026-03-31');
    expect(paychecks.map(({ date }) => date)).toEqual([
      '2026-01-31', '2026-02-16', '2026-02-28', '2026-03-16', '2026-03-31',
    ]);
    expect(paychecks[0].amount).toBe(1950);
  });

  it('uses the original date for salary and retains separate paychecks posted on the same day', () => {
    const schedule = source('Bi-weekly', '2026-01-02', [
      { scheduledDate: '2026-01-30', date: '2026-02-13' },
      { scheduledDate: '2026-02-13', amount: 0 },
    ]);
    schedule.periods = [
      { ...salary, endDate: '2026-01-31' },
      { ...salary, id: 'raise', startDate: '2026-02-13', yearlyGrossAmount: 104_000 },
    ];
    expect(getPaychecks(schedule, '2026-01-30', '2026-02-12')).toEqual([]);
    expect(getPaychecks(schedule, '2026-02-13', '2026-02-13')).toEqual([
      { scheduledDate: '2026-01-30', date: '2026-02-13', amount: 1800 },
      { scheduledDate: '2026-02-13', date: '2026-02-13', amount: 0 },
    ]);
    expect(getPaychecks(schedule, '2026-02-27', '2026-02-27')[0].amount).toBe(3000);
  });

  it('stops at the source dates and falls back to the original date for older out-of-range edits', () => {
    const schedule = source('Monthly', '2026-01-01', [
      { scheduledDate: '2026-02-01', date: '2026-01-31', amount: 1200 },
      { scheduledDate: '2026-04-01', date: '2026-05-01' },
    ]);
    schedule.periods = [
      { ...salary, startDate: '2026-02-01', endDate: '2026-02-28' },
      { ...salary, id: 'new-period', startDate: '2026-04-01', endDate: '2026-04-30', netPercentage: 100 },
    ];

    expect(getPaychecks(schedule, '2026-01-01', '2026-05-31')).toEqual([
      { scheduledDate: '2026-02-01', date: '2026-02-01', amount: 1200 },
      { scheduledDate: '2026-04-01', date: '2026-04-01', amount: 5200 },
    ]);
    expect(getPaychecks(schedule, '2026-01-01', '2026-01-31')).toEqual([]);
    expect(getPaychecks(schedule, '2026-05-01', '2026-05-31')).toEqual([]);
  });
});
