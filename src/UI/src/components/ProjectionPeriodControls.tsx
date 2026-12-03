import type { ReactNode } from 'react';
import type { ProjectionPeriod } from '../domain/projectionPeriod';

type Props = {
  period: ProjectionPeriod;
  onToggle: () => void;
  onCalendarYearChange?: (year: number) => void;
};

type CalendarYearNavigationProps = {
  year: number;
  onYearChange: (year: number) => void;
  minYear?: number;
  maxYear?: number;
  disabled?: boolean;
  children?: ReactNode;
};

export function CalendarYearNavigation({
  year, onYearChange, minYear = 1, maxYear = 9999, disabled, children,
}: CalendarYearNavigationProps) {
  return (
    <div className="projection-year-navigation" role="group" aria-label="Calendar year">
      <button
        className="secondary-action"
        type="button"
        aria-label="Previous year"
        disabled={disabled || year <= minYear}
        onClick={() => onYearChange(year - 1)}
      >
        <span className="material-symbols-outlined" aria-hidden="true">chevron_left</span>
      </button>
      {children ?? <span>{year}</span>}
      <button
        className="secondary-action"
        type="button"
        aria-label="Next year"
        disabled={disabled || year >= maxYear}
        onClick={() => onYearChange(year + 1)}
      >
        <span className="material-symbols-outlined" aria-hidden="true">chevron_right</span>
      </button>
    </div>
  );
}

export function ProjectionPeriodControls({ period, onToggle, onCalendarYearChange }: Props) {
  const { calendarYear, mode } = period;
  return (
    <div className="projection-period-controls">
      {mode === 'calendar' && onCalendarYearChange ? (
        <CalendarYearNavigation year={calendarYear} onYearChange={onCalendarYearChange} />
      ) : null}
      <button
        className="projection-period-switch"
        type="button"
        role="switch"
        aria-label="Rolling year"
        aria-checked={mode === 'rolling'}
        onClick={onToggle}
      >
        <span aria-hidden="true">Calendar</span>
        <span className="projection-period-switch-track" aria-hidden="true" />
        <span aria-hidden="true">Rolling</span>
      </button>
    </div>
  );
}
