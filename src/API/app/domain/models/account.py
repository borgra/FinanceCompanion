from __future__ import annotations

from dataclasses import dataclass, field
from decimal import Decimal
import re

from .account_column import AccountColumn
from .monthly_record import MonthlyRecord


def normalize_minimum_amount(value: object) -> Decimal | None:
    """Validate money without rounding invalid input or persisting float artifacts."""
    if value is None:
        return None
    if isinstance(value, str):
        value = value.strip()
        if not value:
            return None
        if re.fullmatch(r"[0-9]+(?:\.[0-9]{1,2})?", value) is None:
            raise ValueError("Account minimum must be a USD amount with at most two decimal places.")
    elif isinstance(value, bool) or not isinstance(value, (int, float, Decimal)):
        raise ValueError("Account minimum must be a USD amount.")
    amount = Decimal(str(value))
    if not amount.is_finite() or amount < 0 or amount > Decimal("999999999.99"):
        raise ValueError("Account minimum must be between 0 and 999999999.99.")
    if amount.as_tuple().exponent < -2:
        raise ValueError("Account minimum must have at most two decimal places.")
    return amount.quantize(Decimal("0.01")) if amount else None


def supports_yearly_contribution_changes(account_type: str, investment_account_type: str | None) -> bool:
    return account_type == "Investment" and investment_account_type in {"HSA", "401k"}


def normalize_yearly_contribution_changes(value: object) -> dict[str, float]:
    if not isinstance(value, dict):
        raise ValueError("Annual contribution changes must be an object keyed by year.")

    changes: dict[str, float] = {}
    for year, raw_amount in value.items():
        if not isinstance(year, str) or re.fullmatch(r"[1-9][0-9]{3}", year) is None:
            raise ValueError("Each effective year must be a four-digit year from 1000 through 9999.")
        if isinstance(raw_amount, bool) or not isinstance(raw_amount, (int, float, Decimal)):
            raise ValueError("Each annual contribution must be a numeric USD amount.")
        amount = Decimal(str(raw_amount))
        if not amount.is_finite() or amount < 0 or amount > Decimal("999999999.99"):
            raise ValueError("Each annual contribution must be between 0 and 999999999.99.")
        if amount != amount.quantize(Decimal("0.01")):
            raise ValueError("Each annual contribution must have at most two decimal places.")
        changes[year] = float(amount)
    return changes


@dataclass(slots=True)
class Account:
    id: str
    name: str
    type: str
    starting_balance: float
    start_date: str
    yield_rate: float
    assigned_income_source_ids: list[str]
    columns: list[AccountColumn]
    monthly_records: list[MonthlyRecord]
    created_at: str
    updated_at: str
    savings_account_id: str | None = None
    investment_account_type: str | None = None
    investment_brokerage: str | None = None
    manage_holdings: bool = False
    yearly_contribution: float | None = None
    employer_income_source_id: str | None = None
    employer_match_rate_percent: float | None = None
    employer_match_cap_percent: float | None = None
    employer_match_start_date: str | None = None
    employer_match_amount: float | None = None
    employer_match_percent: float | None = None
    employer_name: str | None = None
    minimum_amount: Decimal | None = None
    yearly_contribution_changes: dict[str, float] = field(default_factory=dict)

    def __post_init__(self) -> None:
        self.minimum_amount = normalize_minimum_amount(self.minimum_amount)
        self.yearly_contribution_changes = normalize_yearly_contribution_changes(self.yearly_contribution_changes)
