import { useId, useLayoutEffect, useRef, useState } from 'react';
import { FinanceCellInput, FinanceTable, FinanceTableHeaderCell } from '../../components/FinanceTable';
import { CalendarYearNavigation } from '../../components/ProjectionPeriodControls';
import {
  incomeCadences,
  salaryIncomeCadence,
  type IncomeSourceDraft,
  type PaySchedule,
} from '../../domain/incomeSource';
import {
  getIncomeDateBounds, getPaychecks, isPayCalendarDate,
  type IncomeDateBounds, type Paycheck,
} from '../../domain/paySchedule';
import {
  salaryPeriods, type PaycheckEdit, type PaycheckEditField, type PaycheckEditIssue, type PaycheckEdits,
} from './paycheckEdits';
import { incompatiblePaycheckOverrides, outOfBoundsPaycheckOverrides, type IncomeSourceFormErrors } from './validation';

type PayScheduleEditorProps = {
  draft: IncomeSourceDraft;
  errors: IncomeSourceFormErrors;
  edits: PaycheckEdits;
  issue?: PaycheckEditIssue;
  isSaving: boolean;
  onChange: (draft: IncomeSourceDraft) => void;
  onEditsChange: (edits: PaycheckEdits, changedDate?: string) => void;
};

const currency = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
const yearOfDate = (date: string) => Number(date.slice(0, 4));
const inputId = (id: string, date: string, field: PaycheckEditField) => `${id}-${date}-${field}`;

export function PayScheduleEditor({ draft, errors, edits, issue, isSaving, onChange, onEditsChange }: PayScheduleEditorProps) {
  const id = useId();
  const [selectedYear, setSelectedYear] = useState<number>();
  const [yearInput, setYearInput] = useState<string>();
  const focusId = useRef<string>();
  const lastIssue = useRef<PaycheckEditIssue>();
  const { paySchedule } = draft;
  const cadence = draft.cadence ?? salaryIncomeCadence;
  const startDate = paySchedule?.startDate ?? '';
  const isStartDateValid = isPayCalendarDate(startDate);
  const startDateError = isStartDateValid ? undefined : errors.payScheduleStartDate;
  const bounds = getIncomeDateBounds(draft.periods);
  const minYear = bounds ? yearOfDate(bounds.startDate) : 1;
  const maxYear = bounds?.endDate ? yearOfDate(bounds.endDate) : 9999;
  const defaultYear = Math.max(new Date().getFullYear(), isStartDateValid ? yearOfDate(startDate) : 0);
  const calendarYear = Math.max(minYear, Math.min(maxYear, selectedYear ?? defaultYear));
  const year = String(calendarYear).padStart(4, '0');
  const canBrowseYears = isStartDateValid && Boolean(bounds);
  const yearError = yearInput === undefined ? undefined
    : !/^\d{4}$/.test(yearInput) || Number(yearInput) === 0 ? 'Enter a four-digit year.'
    : bounds?.endDate ? `Enter a year from ${minYear} through ${maxYear}.` : `Enter ${minYear} or a later year.`;
  const incompatibleOverrides = incompatiblePaycheckOverrides(draft);
  const outOfBoundsOverrides = outOfBoundsPaycheckOverrides(draft, bounds);
  const periods = salaryPeriods(draft.periods);
  const paychecks = canBrowseYears
    ? getPaychecks({ cadence, paySchedule, periods }, `${year}-01-01`, `${year}-12-31`)
    : [];
  const adjustedDates = new Set(paySchedule?.overrides.map(({ scheduledDate }) => scheduledDate));
  const yearId = `${id}-year`;
  const issueId = `${id}-paycheck-issue`;

  useLayoutEffect(() => {
    if (issue && lastIssue.current !== issue) {
      lastIssue.current = issue;
      if (issue.field) {
        reviewIssue(issue);
        return;
      }
      document.getElementById(issueId)?.focus();
    }
    if (!focusId.current) return;
    (document.getElementById(focusId.current) ?? document.getElementById(issueId) ?? document.getElementById(yearId))?.focus();
    focusId.current = undefined;
  });

  function setSchedule(schedule: PaySchedule | undefined) {
    onChange({ ...draft, paySchedule: schedule });
  }

  function showYear(nextYear?: number) {
    setSelectedYear(nextYear);
    setYearInput(undefined);
  }

  function changeYearInput(value: string) {
    const nextYear = Number(value);
    if (/^\d{4}$/.test(value) && nextYear >= minYear && nextYear <= maxYear) {
      showYear(nextYear);
    } else {
      setYearInput(value);
    }
  }

  function updateEdit(scheduledDate: string, edit?: PaycheckEdit) {
    const nextEdits = new Map(edits);
    if (edit && (edit.date !== undefined || edit.amount !== undefined)) nextEdits.set(scheduledDate, edit);
    else nextEdits.delete(scheduledDate);
    onEditsChange(nextEdits, scheduledDate);
  }

  function resetEdit(paycheck: Paycheck) {
    if (!paySchedule) return;
    const { scheduledDate } = paycheck;
    focusId.current = inputId(id, scheduledDate, 'date');
    if (adjustedDates.has(scheduledDate)) {
      showYear(yearOfDate(scheduledDate));
      setSchedule({
        ...paySchedule,
        overrides: paySchedule.overrides.filter((override) => override.scheduledDate !== scheduledDate),
      });
    }
    updateEdit(scheduledDate);
  }

  function reviewIssue({ scheduledDate, displayedDate, field }: PaycheckEditIssue) {
    if (!field) return;
    const targetId = inputId(id, scheduledDate, field);
    const target = document.getElementById(targetId);
    if (target) {
      target.focus();
    } else {
      focusId.current = targetId;
      showYear(yearOfDate(displayedDate));
    }
  }

  return (
    <section className="period-section pay-schedule full-width" aria-labelledby={`${id}-heading`}>
      <h2 id={`${id}-heading`}>Pay schedule</h2>
      {!paySchedule ? (
        <div>
          <button
            className="secondary-action"
            disabled={isSaving}
            id={`${id}-setup`}
            type="button"
            onClick={() => {
              focusId.current = `${id}-first-payday`;
              setSchedule({ startDate: '', overrides: [] });
            }}
          >
            Set up pay schedule
          </button>
        </div>
      ) : (
        <>
          <p className="status-copy">Assign this source under Credited Income in your bank account settings to include scheduled net pay in its projection.</p>
          <div className="pay-schedule-controls">
            <label className="field">
              <span id={`${id}-first-payday-label`}>First payday</span>
              <input
                aria-describedby={startDateError ? `${id}-first-payday-error` : undefined}
                aria-invalid={Boolean(startDateError)}
                aria-labelledby={`${id}-first-payday-label`}
                disabled={isSaving}
                id={`${id}-first-payday`}
                min="0001-01-01"
                max="9999-12-31"
                required
                type="date"
                value={startDate}
                onChange={(event) => {
                  const firstPayday = event.target.value;
                  showYear(isPayCalendarDate(firstPayday) ? yearOfDate(firstPayday) : undefined);
                  setSchedule({ ...paySchedule, startDate: firstPayday });
                }}
              />
              {startDateError ? <span className="field-error" id={`${id}-first-payday-error`} role="alert">{startDateError}</span> : null}
            </label>
            <label className="field">
              <span id={`${id}-frequency-label`}>Pay frequency</span>
              <select
                aria-labelledby={`${id}-frequency-label`}
                disabled={isSaving}
                value={cadence}
                onChange={(event) => {
                  const frequency = incomeCadences.find((choice) => choice === event.target.value);
                  if (frequency) onChange({ ...draft, cadence: frequency });
                }}
              >
                {incomeCadences.map((frequency) => <option key={frequency}>{frequency}</option>)}
              </select>
            </label>
            <div className="pay-schedule-year">
              <label htmlFor={yearId}>Schedule year</label>
              <CalendarYearNavigation
                disabled={!canBrowseYears || isSaving}
                minYear={minYear}
                maxYear={maxYear}
                year={calendarYear}
                onYearChange={showYear}
              >
                <div className="field pay-schedule-year-input">
                  <input
                    aria-describedby={yearError ? `${id}-year-error` : undefined}
                    aria-invalid={Boolean(yearError)}
                    disabled={!canBrowseYears || isSaving}
                    id={yearId}
                    inputMode="numeric"
                    type="text"
                    value={yearInput ?? year}
                    onChange={(event) => changeYearInput(event.target.value)}
                    onBlur={() => setYearInput(undefined)}
                  />
                </div>
              </CalendarYearNavigation>
              {yearError ? <span className="field-error" id={`${id}-year-error`}>{yearError}</span> : null}
            </div>
          </div>
          {incompatibleOverrides.length > 0 ? (
            <div className="alert error-alert">
              <span role="alert">The first payday or frequency no longer matches {incompatibleOverrides.length === 1 ? 'one edited payday' : `${incompatibleOverrides.length} edited paydays`}. Restore the schedule settings or reset those edits.</span>
              <button
                className="link-button link-button-danger"
                disabled={isSaving}
                type="button"
                onClick={() => {
                  focusId.current = `${id}-first-payday`;
                  setSchedule({
                    ...paySchedule,
                    overrides: paySchedule.overrides.filter((override) => !incompatibleOverrides.includes(override)),
                  });
                }}
              >
                Reset incompatible edits
              </button>
            </div>
          ) : null}
          {outOfBoundsOverrides.length > 0 ? (
            <div className="alert error-alert">
              <span role="alert">Some edited pay dates fall outside the income source’s dates. Change the income periods or reset those dates.</span>
              <button
                className="link-button link-button-danger"
                disabled={isSaving}
                type="button"
                onClick={() => {
                  focusId.current = yearId;
                  setSchedule({
                    ...paySchedule,
                    overrides: paySchedule.overrides.flatMap((override) => {
                      if (!outOfBoundsOverrides.includes(override)) return [override];
                      const { scheduledDate, amount } = override;
                      return amount === undefined ? [] : [{ scheduledDate, amount }];
                    }),
                  });
                }}
              >
                Reset out-of-range dates
              </button>
            </div>
          ) : null}
          {issue ? (
            <div className="alert error-alert" id={issueId} tabIndex={-1}>
              <span role="alert">{issue.scheduledDate} paycheck. {issue.message}</span>
              <button
                className="link-button link-button-danger"
                type="button"
                onClick={() => issue.field ? reviewIssue(issue) : updateEdit(issue.scheduledDate)}
              >
                {issue.field ? 'Review paycheck' : 'Discard this paycheck edit'}
              </button>
            </div>
          ) : null}
          <div className={paychecks.length ? 'pay-schedule-preview' : undefined}>
            <div role="status">
              {canBrowseYears && !paychecks.length ? (
                <p className="status-copy">No paydays fall within an income period in {year}.</p>
              ) : null}
              {paychecks.length > 0 ? (
                <p className="pay-schedule-total" id={`${id}-total`}>
                  {paychecks.length} {paychecks.length === 1 ? 'paycheck' : 'paychecks'} in {year} · {currency.format(paychecks.reduce((total, paycheck) => total + paycheck.amount, 0))} net pay
                </p>
              ) : null}
            </div>
            {paychecks.length > 0 ? (
              <FinanceTable
                aria-label={`Pay schedule for ${year}`}
                className="paycheck-table"
                variant="plain"
                wrapperClassName="paycheck-table-scroll"
              >
                <thead>
                  <tr>
                    <FinanceTableHeaderCell scope="col">Scheduled date</FinanceTableHeaderCell>
                    <FinanceTableHeaderCell scope="col">Pay date</FinanceTableHeaderCell>
                    <FinanceTableHeaderCell scope="col">Net pay ($)</FinanceTableHeaderCell>
                  </tr>
                </thead>
                <tbody>
                  {paychecks.map((paycheck) => (
                    <PaycheckRow
                      key={paycheck.scheduledDate}
                      paycheck={paycheck}
                      edit={edits.get(paycheck.scheduledDate)}
                      issue={issue?.scheduledDate === paycheck.scheduledDate ? issue : undefined}
                      canReset={adjustedDates.has(paycheck.scheduledDate) || edits.has(paycheck.scheduledDate)}
                      bounds={bounds}
                      disabled={isSaving}
                      id={id}
                      onChangeEdit={(edit) => updateEdit(paycheck.scheduledDate, edit)}
                      onReset={() => resetEdit(paycheck)}
                    />
                  ))}
                </tbody>
              </FinanceTable>
            ) : null}
          </div>
          <div>
            <button
              className="link-button link-button-danger"
              disabled={isSaving}
              type="button"
              onClick={() => {
                focusId.current = `${id}-setup`;
                showYear();
                onEditsChange(new Map());
                setSchedule(undefined);
              }}
            >
              Remove pay schedule
            </button>
          </div>
        </>
      )}
    </section>
  );
}

type PaycheckRowProps = {
  paycheck: Paycheck;
  edit?: PaycheckEdit;
  issue?: PaycheckEditIssue;
  canReset: boolean;
  bounds?: IncomeDateBounds;
  disabled: boolean;
  id: string;
  onChangeEdit: (edit: PaycheckEdit) => void;
  onReset: () => void;
};

function PaycheckRow({ paycheck, edit, issue, canReset, bounds, disabled, id, onChangeEdit, onReset }: PaycheckRowProps) {
  const { scheduledDate, date } = paycheck;
  const amount = paycheck.amount.toFixed(2);
  const dateId = inputId(id, scheduledDate, 'date');
  const amountId = inputId(id, scheduledDate, 'amount');
  const dateError = issue?.field === 'date' ? issue.message : undefined;
  const amountError = issue?.field === 'amount' ? issue.message : undefined;

  return (
    <tr>
      <th scope="row">
        <time dateTime={scheduledDate}>{scheduledDate}</time>
        {canReset ? (
          <button
            aria-label={`Reset ${scheduledDate} paycheck to schedule`}
            className="link-button paycheck-reset"
            disabled={disabled}
            type="button"
            onClick={onReset}
          >
            Reset
          </button>
        ) : null}
      </th>
      <td>
        <input
          aria-describedby={dateError ? `${dateId}-error` : undefined}
          aria-invalid={Boolean(dateError)}
          aria-label={`Pay date for ${scheduledDate} paycheck`}
          className="excel-cell-input"
          disabled={disabled}
          id={dateId}
          min={bounds?.startDate ?? '0001-01-01'}
          max={bounds?.endDate ?? '9999-12-31'}
          type="date"
          value={edit?.date ?? date}
          onChange={(event) => onChangeEdit({
            ...edit, date: event.target.value === date ? undefined : event.target.value,
          })}
        />
        {dateError ? <span className="field-error" id={`${dateId}-error`}>{dateError}</span> : null}
      </td>
      <td>
        <FinanceCellInput
          aria-describedby={amountError ? `${amountId}-error` : undefined}
          aria-invalid={Boolean(amountError)}
          aria-label={`Net pay amount for ${scheduledDate} paycheck`}
          disabled={disabled}
          id={amountId}
          inputMode="decimal"
          type="text"
          value={edit?.amount ?? amount}
          onChange={(event) => onChangeEdit({
            ...edit, amount: event.target.value === amount ? undefined : event.target.value,
          })}
        />
        {amountError ? <span className="field-error" id={`${amountId}-error`}>{amountError}</span> : null}
      </td>
    </tr>
  );
}
