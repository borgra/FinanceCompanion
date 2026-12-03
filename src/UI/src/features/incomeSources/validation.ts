import { salaryIncomeCadence, type IncomeSource, type IncomeSourceDraft } from '../../domain/incomeSource';
import { getIncomeDateBounds, isPayCalendarDate, isPayScheduleDate, isWithinIncomeDateBounds } from '../../domain/paySchedule';

export type IncomeSourceFormErrors = Partial<
  Record<'name' | 'periods' | 'payScheduleStartDate' | 'payScheduleOverrides', string>
>;

export type IncomePeriodFormErrors = Partial<
  Record<'startDate' | 'endDate' | 'yearlyGrossAmount' | 'netPercentage', string>
>;

export type IncomeSourceValidationResult = {
  sourceErrors: IncomeSourceFormErrors;
  periodErrors: IncomePeriodFormErrors[];
};

export function incompatiblePaycheckOverrides({ cadence = salaryIncomeCadence, paySchedule }: IncomeSourceDraft) {
  if (!paySchedule || !isPayCalendarDate(paySchedule.startDate)) return [];
  return paySchedule.overrides.filter(({ scheduledDate }) => !isPayScheduleDate(paySchedule.startDate, cadence, scheduledDate));
}

export function outOfBoundsPaycheckOverrides(
  { periods, paySchedule }: IncomeSourceDraft,
  bounds = getIncomeDateBounds(periods),
) {
  if (!paySchedule || !bounds) return [];
  return paySchedule.overrides.filter(({ date }) => date && !isWithinIncomeDateBounds(date, bounds));
}

export function validateIncomeSourceDraft(
  draft: IncomeSourceDraft,
): IncomeSourceValidationResult {
  const sourceErrors: IncomeSourceFormErrors = {};
  const periodErrors = draft.periods.map<IncomePeriodFormErrors>(() => ({}));

  if (draft.name.trim().length === 0) {
    sourceErrors.name = 'Enter a source name.';
  }

  if (draft.periods.length === 0) {
    sourceErrors.periods = 'Add at least one income period.';
  }

  if (draft.paySchedule && !isPayCalendarDate(draft.paySchedule.startDate)) {
    sourceErrors.payScheduleStartDate = 'Enter the first payday.';
  }

  if (incompatiblePaycheckOverrides(draft).length || outOfBoundsPaycheckOverrides(draft).length) {
    sourceErrors.payScheduleOverrides = 'Resolve the incompatible paycheck edits.';
  }

  draft.periods.forEach((period, index) => {
    if (!period.startDate) {
      periodErrors[index].startDate = 'Enter a start date.';
    }

    if (period.endDate && period.startDate && period.endDate < period.startDate) {
      periodErrors[index].endDate = 'End date must be after start date.';
    }

    const yearlyGrossAmount = Number(period.yearlyGrossAmount);
    if (!Number.isFinite(yearlyGrossAmount) || yearlyGrossAmount <= 0) {
      periodErrors[index].yearlyGrossAmount =
        'Enter a positive yearly gross amount.';
    }

    const netPercentage = Number(period.netPercentage);
    if (
      !Number.isFinite(netPercentage) ||
      netPercentage <= 0 ||
      netPercentage > 100
    ) {
      periodErrors[index].netPercentage =
        'Enter a net percentage greater than 0 and up to 100.';
    }
  });

  draft.periods.forEach((period, index) => {
    if (!period.startDate) {
      return;
    }

    draft.periods.forEach((comparison, comparisonIndex) => {
      if (comparisonIndex <= index || !comparison.startDate) {
        return;
      }

      if (periodsOverlap(period, comparison)) {
        periodErrors[index].endDate =
          periodErrors[index].endDate ??
          'Periods cannot overlap for the same source.';
        periodErrors[comparisonIndex].startDate =
          periodErrors[comparisonIndex].startDate ??
          'Periods cannot overlap for the same source.';
      }
    });
  });

  return { sourceErrors, periodErrors };
}

export function hasValidationErrors(result: IncomeSourceValidationResult) {
  return (
    Object.keys(result.sourceErrors).length > 0 ||
    result.periodErrors.some((errors) => Object.keys(errors).length > 0)
  );
}

export function hasDuplicateNameWarning(
  draft: IncomeSourceDraft,
  sources: IncomeSource[],
  editingId?: string,
) {
  const normalizedName = draft.name.trim().toLocaleLowerCase();
  if (normalizedName.length === 0) {
    return false;
  }

  return sources.some(
    (source) =>
      source.id !== editingId &&
      source.name.trim().toLocaleLowerCase() === normalizedName,
  );
}

type PeriodRange = {
  startDate: string;
  endDate: string;
};

const maxOpenEndDate = '9999-12-31';

function periodsOverlap(left: PeriodRange, right: PeriodRange) {
  const leftEnd = left.endDate || maxOpenEndDate;
  const rightEnd = right.endDate || maxOpenEndDate;
  return left.startDate <= rightEnd && right.startDate <= leftEnd;
}
