import type { Account } from './account';
import { monthDistance, projectionMonth, recordMonthCode, type ProjectionMonth } from './projectionPeriod';

export function getPensionProjectionRows(account: Account, months: ProjectionMonth[]) {
  const startMonth = account.startDate?.slice(0, 7) || '2026-01';
  const monthlyGrowthRate = (Number(account.yieldRate) || 0) / 100 / 12;
  const contributions = new Map(
    account.monthlyRecords.map((record) => [recordMonthCode(record.month), Number(record.invest) || 0]),
  );
  let balance = Number(account.startingBalance) || 0;
  const project = (dateCode: string) => {
    const startingAmount = balance;
    const growthAmount = startingAmount * monthlyGrowthRate;
    const contribution = contributions.get(dateCode) ?? 0;
    balance = startingAmount + growthAmount + contribution;
    return { startingAmount, growthAmount, contribution, total: balance };
  };

  // Earlier growth and one-time contributions are part of the first visible balance.
  const priorMonthCount = months.length ? monthDistance(startMonth, months[0].dateCode) : 0;
  for (let offset = 0; offset < priorMonthCount; offset += 1) {
    project(projectionMonth(startMonth, offset).dateCode);
  }
  return months.map((month) => {
    const values = month.dateCode < startMonth
      ? { startingAmount: 0, growthAmount: 0, contribution: 0, total: 0 }
      : project(month.dateCode);
    return { ...month, ...values };
  });
}
