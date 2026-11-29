import type { ProjectionPeriod } from '../domain/projectionPeriod';

type Props = {
  period: ProjectionPeriod;
  onToggle: () => void;
  onCalendarYearChange?: (year: number) => void;
};

export function ProjectionPeriodControls({ period, onToggle, onCalendarYearChange }: Props) {
  const { calendarYear, mode } = period;
  return (
    <div className="projection-period-controls">
      {mode === 'calendar' && onCalendarYearChange ? (
        <div className="projection-year-navigation" role="group" aria-label="Calendar year">
          <button
            className="secondary-action"
            type="button"
            aria-label="Previous year"
            disabled={calendarYear <= 1}
            onClick={() => onCalendarYearChange(calendarYear - 1)}
          >
            <span className="material-symbols-outlined" aria-hidden="true">chevron_left</span>
          </button>
          <span>{calendarYear}</span>
          <button
            className="secondary-action"
            type="button"
            aria-label="Next year"
            disabled={calendarYear >= 9999}
            onClick={() => onCalendarYearChange(calendarYear + 1)}
          >
            <span className="material-symbols-outlined" aria-hidden="true">chevron_right</span>
          </button>
        </div>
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
