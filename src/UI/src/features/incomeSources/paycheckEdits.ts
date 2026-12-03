import { salaryIncomeCadence, type IncomeSourceDraft } from '../../domain/incomeSource';
import { getIncomeDateBounds, getPaychecks, isPayCalendarDate, isWithinIncomeDateBounds } from '../../domain/paySchedule';

export type PaycheckEditField = 'date' | 'amount';
export type PaycheckEdit = Partial<Record<PaycheckEditField, string>>;
export type PaycheckEdits = Map<string, PaycheckEdit>;
export type PaycheckEditIssue = {
  scheduledDate: string;
  displayedDate: string;
  field?: PaycheckEditField;
  message: string;
};

export function salaryPeriods(periods: IncomeSourceDraft['periods']) {
  return periods.map((period) => ({
    ...period,
    endDate: period.endDate || undefined,
    yearlyGrossAmount: Number(period.yearlyGrossAmount),
    netPercentage: Number(period.netPercentage),
  })).filter(({ yearlyGrossAmount, netPercentage }) =>
    Number.isFinite(yearlyGrossAmount) && yearlyGrossAmount > 0 && netPercentage > 0 && netPercentage <= 100);
}

export function draftWithPaycheckEdits(
  draft: IncomeSourceDraft,
  edits: PaycheckEdits,
): { draft: IncomeSourceDraft } | { issue: PaycheckEditIssue } {
  const { paySchedule, cadence = salaryIncomeCadence } = draft;
  if (!paySchedule || !edits.size) return { draft };

  const bounds = getIncomeDateBounds(draft.periods);
  const overrides = new Map(paySchedule.overrides.map((override) => [override.scheduledDate, override]));
  const baseSchedule = { cadence, paySchedule: { ...paySchedule, overrides: [] }, periods: salaryPeriods(draft.periods) };
  for (const [scheduledDate, { date, amount }] of edits) {
    const existing = overrides.get(scheduledDate);
    const displayedDate = existing?.date && bounds && isWithinIncomeDateBounds(existing.date, bounds)
      ? existing.date
      : scheduledDate;
    const issue = { scheduledDate, displayedDate };
    const [original] = getPaychecks(baseSchedule, scheduledDate, scheduledDate);
    if (!original) {
      return { issue: { ...issue, message: 'This payday no longer falls within the current schedule. Restore the schedule or discard this edit.' } };
    }

    if (date !== undefined && !isPayCalendarDate(date)) {
      return { issue: { ...issue, field: 'date', message: 'Enter a valid pay date.' } };
    }
    if (date !== undefined && bounds && !isWithinIncomeDateBounds(date, bounds)) {
      const message = bounds.endDate
        ? `Enter a pay date from ${bounds.startDate} through ${bounds.endDate}.`
        : `Enter a pay date on or after ${bounds.startDate}.`;
      return { issue: { ...issue, field: 'date', message } };
    }

    const netPay = Number(amount);
    if (amount !== undefined && (!/^(?:\d+(?:\.\d{0,2})?|\.\d{1,2})$/.test(amount) || !Number.isFinite(netPay))) {
      return { issue: { ...issue, field: 'amount', message: 'Enter a nonnegative amount with up to two decimal places.' } };
    }

    const adjustedDate = date === undefined ? existing?.date : date === scheduledDate ? undefined : date;
    const adjustedAmount = amount === undefined ? existing?.amount : netPay === original.amount ? undefined : netPay;
    if (adjustedDate === undefined && adjustedAmount === undefined) {
      overrides.delete(scheduledDate);
    } else {
      overrides.set(scheduledDate, { scheduledDate, date: adjustedDate, amount: adjustedAmount });
    }
  }
  return { draft: { ...draft, paySchedule: { ...paySchedule, overrides: [...overrides.values()] } } };
}
