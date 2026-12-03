from __future__ import annotations

from calendar import monthrange
from dataclasses import dataclass
from datetime import date
from typing import Literal, get_args

from app.domain.exceptions import ValidationError

from .income_period import IncomePeriod

PayCadence = Literal["Weekly", "Bi-weekly", "Semi-monthly", "Monthly"]


@dataclass(slots=True)
class PayOverride:
    scheduled_date: str
    date: str | None = None
    amount: float | None = None


@dataclass(slots=True)
class PaySchedule:
    start_date: str
    overrides: list[PayOverride]

    def validate(self, cadence: str, periods: list[IncomePeriod]) -> None:
        if cadence not in get_args(PayCadence):
            raise ValidationError("Select a supported pay frequency for this schedule.")

        start = date.fromisoformat(self.start_date)
        bounds = _income_period_bounds(periods)
        for override in self.overrides:
            scheduled = date.fromisoformat(override.scheduled_date)
            if not _is_pay_date(start, scheduled, cadence):
                raise ValidationError(f"{override.scheduled_date} is not a scheduled pay date.")
            if override.date is not None:
                if bounds is None:
                    raise ValidationError("Add a valid income period before changing a pay date.")
                first_day, last_day = bounds
                pay_date = date.fromisoformat(override.date)
                if pay_date < first_day or (last_day is not None and pay_date > last_day):
                    raise ValidationError(f"{override.date} is outside the income source date range.")


def _income_period_bounds(periods: list[IncomePeriod]) -> tuple[date, date | None] | None:
    ranges: list[tuple[date, date | None]] = []
    for period in periods:
        try:
            start = date.fromisoformat(period.start_date)
            end = date.fromisoformat(period.end_date) if period.end_date else None
        except ValueError:
            continue
        if start.isoformat() != period.start_date or (
            end is not None and (end.isoformat() != period.end_date or end < start)
        ):
            continue
        ranges.append((start, end))

    if not ranges:
        return None
    start = min(start for start, _ in ranges)
    ends = [end for _, end in ranges if end is not None]
    return start, max(ends) if len(ends) == len(ranges) else None


def _is_pay_date(start: date, scheduled: date, cadence: str) -> bool:
    if scheduled < start:
        return False
    if cadence == "Weekly":
        return (scheduled - start).days % 7 == 0
    if cadence == "Bi-weekly":
        return (scheduled - start).days % 14 == 0

    month_end = monthrange(scheduled.year, scheduled.month)[1]
    if scheduled.day == min(start.day, month_end):
        return True
    if cadence == "Semi-monthly":
        other_day = start.day + 15 if start.day <= 15 else start.day - 15
        return scheduled.day == min(other_day, month_end)
    return False


@dataclass(slots=True)
class IncomeSource:
    id: str
    name: str
    type: str
    cadence: str
    periods: list[IncomePeriod]
    status: str
    created_at: str
    updated_at: str
    pay_schedule: PaySchedule | None = None
