from __future__ import annotations

import json
from datetime import date
from decimal import Decimal
from math import isfinite
from typing import Annotated, Any, Literal

from pydantic import (
    AfterValidator,
    BaseModel,
    ConfigDict,
    Field,
    FiniteFloat,
    SerializerFunctionWrapHandler,
    ValidatorFunctionWrapHandler,
    field_validator,
    model_serializer,
    model_validator,
)
from pydantic.alias_generators import to_camel

from app.domain.models.account import (
    normalize_minimum_amount,
    normalize_yearly_contribution_changes,
    supports_yearly_contribution_changes,
)
from app.domain.models.income_source import PayCadence


class CamelModel(BaseModel):
    model_config = ConfigDict(
        alias_generator=to_camel,
        populate_by_name=True,
    )


class UserResponse(CamelModel):
    id: str
    email: str
    display_name: str = Field(serialization_alias="displayName")
    picture_url: str | None = Field(default=None, serialization_alias="pictureUrl")


class AuthVerifyRequest(CamelModel):
    id_token: str = Field(alias="idToken", serialization_alias="idToken")


class AuthSessionResponse(CamelModel):
    user: UserResponse


class IncomePeriodPayload(CamelModel):
    id: str
    start_date: str = Field(serialization_alias="startDate")
    yearly_gross_amount: int = Field(serialization_alias="yearlyGrossAmount")
    net_percentage: float = Field(serialization_alias="netPercentage")
    end_date: str | None = Field(default=None, serialization_alias="endDate")


def _validate_pay_date(value: str) -> str:
    date.fromisoformat(value)
    return value


PayScheduleDate = Annotated[
    str,
    Field(pattern=r"^[0-9]{4}-[0-9]{2}-[0-9]{2}$"),
    AfterValidator(_validate_pay_date),
]


class PayOverridePayload(CamelModel):
    scheduled_date: PayScheduleDate
    date: PayScheduleDate | None = None
    amount: FiniteFloat | None = Field(default=None, ge=0, strict=True)

    @field_validator("amount", mode="wrap")
    @classmethod
    def validate_amount(cls, value: object, handler: ValidatorFunctionWrapHandler) -> float | None:
        # FastAPI echoes invalid input in the response, which must remain valid JSON.
        if isinstance(value, float) and not isfinite(value):
            value = str(value)
        amount = handler(value)
        if amount is not None and Decimal(str(amount)).as_tuple().exponent < -2:
            raise ValueError("Pay amounts must be entered to the nearest cent.")
        return amount

    @model_validator(mode="after")
    def validate_override(self) -> PayOverridePayload:
        if self.date is None and self.amount is None:
            raise ValueError("A pay override needs a date or an amount.")
        return self

    @model_serializer(mode="wrap")
    def serialize_override(self, handler: SerializerFunctionWrapHandler):
        return {key: value for key, value in handler(self).items() if value is not None}


class PaySchedulePayload(CamelModel):
    start_date: PayScheduleDate
    overrides: list[PayOverridePayload] = Field(default_factory=list)

    @field_validator("overrides")
    @classmethod
    def validate_unique_pay_dates(cls, overrides: list[PayOverridePayload]) -> list[PayOverridePayload]:
        if len({item.scheduled_date for item in overrides}) != len(overrides):
            raise ValueError("Only one override is allowed per scheduled pay date.")
        return overrides


class IncomeSourcePayload(CamelModel):
    id: str
    name: str
    type: str
    cadence: str
    periods: list[IncomePeriodPayload]
    status: str
    created_at: str = Field(serialization_alias="createdAt")
    updated_at: str = Field(serialization_alias="updatedAt")
    pay_schedule: PaySchedulePayload | None = None


class IncomeSourceUpsertRequest(CamelModel):
    name: str
    periods: list[IncomePeriodPayload]
    status: str
    cadence: PayCadence | None = None
    pay_schedule: PaySchedulePayload | None = None


class IncomeSourceStatusRequest(CamelModel):
    status: str


class BudgetSubCategoryPayload(CamelModel):
    id: str
    category_id: str = Field(serialization_alias="categoryId")
    name: str
    monthly_amount_usd: int = Field(serialization_alias="monthlyAmountUsd")
    created_at: str = Field(serialization_alias="createdAt")
    updated_at: str = Field(serialization_alias="updatedAt")


class BudgetCategoryPayload(CamelModel):
    id: str
    name: str
    color_hex: str = Field(serialization_alias="colorHex")
    icon: str = "category"
    is_essential: bool = Field(default=True, serialization_alias="isEssential")
    created_at: str = Field(serialization_alias="createdAt")
    updated_at: str = Field(serialization_alias="updatedAt")
    sub_categories: list[BudgetSubCategoryPayload] = Field(serialization_alias="subCategories")


class BudgetCategoryCreateRequest(CamelModel):
    name: str
    color_hex: str = Field(serialization_alias="colorHex")
    icon: str = "category"
    is_essential: bool = Field(default=True, serialization_alias="isEssential")


class BudgetCategoryUpdateRequest(CamelModel):
    name: str
    color_hex: str = Field(serialization_alias="colorHex")
    icon: str = "category"
    is_essential: bool = Field(default=True, serialization_alias="isEssential")


class BudgetSubCategoryDraftRequest(CamelModel):
    id: str | None = None
    name: str
    monthly_amount_usd: int = Field(serialization_alias="monthlyAmountUsd")


class BudgetCategoryDraftRequest(BudgetCategoryUpdateRequest):
    sub_categories: list[BudgetSubCategoryDraftRequest] = Field(serialization_alias="subCategories")

class BudgetSubCategoryCreateRequest(CamelModel):
    category_id: str = Field(serialization_alias="categoryId")
    name: str
    monthly_amount_usd: int = Field(serialization_alias="monthlyAmountUsd")


class BudgetSubCategoryUpdateRequest(CamelModel):
    name: str
    monthly_amount_usd: int = Field(serialization_alias="monthlyAmountUsd")


class AccountColumnPayload(CamelModel):
    id: str
    name: str
    icon: str | None = None
    is_deleted: bool | None = Field(default=None, serialization_alias="isDeleted")
    hidden_from_month: str | None = Field(
        default=None,
        pattern=r"^[0-9]{4}-(?:0[1-9]|1[0-2])$",
        serialization_alias="hiddenFromMonth",
    )

    @field_validator("hidden_from_month")
    @classmethod
    def validate_hidden_from_month(cls, value: str | None) -> str | None:
        if value is not None and value.startswith("0000"):
            raise ValueError("The hide month must have a year from 0001 through 9999.")
        return value


class MonthlyRecordPayload(CamelModel):
    month: str
    credit: float
    additional_income: float = Field(default=0, serialization_alias="additionalIncome")
    outflows: dict[str, float]
    invest: float
    savings: float



class AccountPayload(CamelModel):
    id: str
    name: str
    type: str
    starting_balance: float = Field(serialization_alias="startingBalance")
    minimum_amount: float | None = Field(default=None, serialization_alias="minimumAmount")
    start_date: str = Field(serialization_alias="startDate")
    yield_rate: float = Field(serialization_alias="yieldRate")
    assigned_income_source_ids: list[str] = Field(default_factory=list, serialization_alias="assignedIncomeSourceIds")
    savings_account_id: str | None = Field(default=None, serialization_alias="savingsAccountId")
    investment_account_type: str | None = Field(default=None, serialization_alias="investmentAccountType")
    investment_brokerage: str | None = Field(default=None, serialization_alias="investmentBrokerage")
    manage_holdings: bool = Field(default=False, serialization_alias="manageHoldings")
    yearly_contribution: float | None = Field(default=None, serialization_alias="yearlyContribution")
    yearly_contribution_changes: dict[str, float] = Field(default_factory=dict, serialization_alias="yearlyContributionChanges")
    employer_income_source_id: str | None = Field(default=None, serialization_alias="employerIncomeSourceId")
    employer_match_rate_percent: float | None = Field(default=None, serialization_alias="employerMatchRatePercent")
    employer_match_cap_percent: float | None = Field(default=None, serialization_alias="employerMatchCapPercent")
    employer_match_start_date: str | None = Field(default=None, serialization_alias="employerMatchStartDate")
    employer_match_amount: float | None = Field(default=None, serialization_alias="employerMatchAmount")
    employer_match_percent: float | None = Field(default=None, serialization_alias="employerMatchPercent")
    employer_name: str | None = Field(default=None, serialization_alias="employerName")
    columns: list[AccountColumnPayload]
    monthly_records: list[MonthlyRecordPayload] = Field(serialization_alias="monthlyRecords")
    created_at: str = Field(serialization_alias="createdAt")
    updated_at: str = Field(serialization_alias="updatedAt")


class AccountUpsertRequest(CamelModel):
    name: str
    type: str
    starting_balance: float = Field(serialization_alias="startingBalance")
    minimum_amount: Decimal | None = Field(default=None, serialization_alias="minimumAmount")
    start_date: str = Field(serialization_alias="startDate")
    yield_rate: float = Field(serialization_alias="yieldRate")
    assigned_income_source_ids: list[str] = Field(default_factory=list, serialization_alias="assignedIncomeSourceIds")
    savings_account_id: str | None = Field(default=None, serialization_alias="savingsAccountId")
    investment_account_type: str | None = Field(default=None, serialization_alias="investmentAccountType")
    investment_brokerage: str | None = Field(default=None, serialization_alias="investmentBrokerage")
    manage_holdings: bool = Field(default=False, serialization_alias="manageHoldings")
    yearly_contribution: float | None = Field(default=None, serialization_alias="yearlyContribution")
    yearly_contribution_changes: dict[str, float] = Field(default_factory=dict, serialization_alias="yearlyContributionChanges")
    employer_income_source_id: str | None = Field(default=None, serialization_alias="employerIncomeSourceId")
    employer_match_rate_percent: float | None = Field(default=None, serialization_alias="employerMatchRatePercent")
    employer_match_cap_percent: float | None = Field(default=None, serialization_alias="employerMatchCapPercent")
    employer_match_start_date: str | None = Field(default=None, serialization_alias="employerMatchStartDate")
    employer_match_amount: float | None = Field(default=None, serialization_alias="employerMatchAmount")
    employer_match_percent: float | None = Field(default=None, serialization_alias="employerMatchPercent")
    employer_name: str | None = Field(default=None, serialization_alias="employerName")
    columns: list[AccountColumnPayload] = Field(default_factory=list)
    monthly_records: list[MonthlyRecordPayload] = Field(default_factory=list, serialization_alias="monthlyRecords")

    @field_validator("minimum_amount", mode="before")
    @classmethod
    def validate_minimum_amount(cls, value: object) -> Decimal | None:
        return normalize_minimum_amount(value)

    @field_validator("yearly_contribution_changes", mode="before")
    @classmethod
    def validate_contribution_changes(cls, value: object) -> dict[str, float]:
        return normalize_yearly_contribution_changes(value)

    @model_validator(mode="after")
    def validate_contribution_change_account_type(self) -> AccountUpsertRequest:
        if self.yearly_contribution_changes and not supports_yearly_contribution_changes(self.type, self.investment_account_type):
            raise ValueError("Annual contribution changes are available for HSA and 401(k) accounts.")
        return self


class AccountBatchItemRequest(AccountUpsertRequest):
    id: str


class AccountBatchRequest(CamelModel):
    accounts: list[AccountBatchItemRequest] = Field(max_length=100)
class SecurityPayoutDetailsPayload(CamelModel):
    ex_dividend_date: str = Field(serialization_alias="exDividendDate")
    amount: float
    declaration_date: str | None = Field(default=None, serialization_alias="declarationDate")
    record_date: str | None = Field(default=None, serialization_alias="recordDate")
    payment_date: str | None = Field(default=None, serialization_alias="paymentDate")
    source: str | None = None
    source_url: str | None = Field(default=None, serialization_alias="sourceUrl")
    status: Literal["completed", "announced", "projected", "superseded"] = "completed"
    mode: str = "source"
    event_id: str | None = None
    security_id: str | None = None
    currency: str | None = None
    distribution_type: Literal["income", "capital_gain", "return_of_capital", "other"] = "income"
    is_regular: bool = True
    regularity_basis: str | None = None
    amount_per_share: str | None = None
    raw_amount: str | None = None
    share_basis: str | None = None
    applied_action_ids: list[str] = Field(default_factory=list)
    evidence_ref: str | None = None
    source_authority: str | None = None
    forecast_method: str | None = None
    forecast_range: dict[str, str] | None = None
    forecast_input_event_ids: list[str] = Field(default_factory=list)
    forecast_as_of: str | None = None
    supersedes_event_id: str | None = None
    excluded_from_totals: bool = False

    @model_validator(mode="after")
    def validate_payout_fields(self) -> "SecurityPayoutDetailsPayload":
        import math
        if not math.isfinite(self.amount) or self.amount < 0 or self.amount > 1_000_000_000:
            raise ValueError("Payout amount must be finite and non-negative.")
        for field_name in ("ex_dividend_date", "declaration_date", "record_date", "payment_date", "forecast_as_of"):
            value = getattr(self, field_name)
            if value is not None:
                date.fromisoformat(value)
        return self


class CorporateActionFields(CamelModel):
    """Validated inputs used to normalize payouts onto a current share basis."""

    effective_date: date = Field(serialization_alias="effectiveDate")
    type: Literal["stock_split", "reverse_stock_split"]
    old_shares: FiniteFloat = Field(gt=0, le=1_000_000_000, serialization_alias="oldShares")
    new_shares: FiniteFloat = Field(gt=0, le=1_000_000_000, serialization_alias="newShares")

    @model_validator(mode="after")
    def validate_action(self) -> "CorporateActionFields":
        if self.old_shares == self.new_shares:
            raise ValueError("Corporate action share ratios cannot be 1:1.")
        if self.type == "stock_split" and self.new_shares <= self.old_shares:
            raise ValueError("A stock split must increase the share count.")
        if self.type == "reverse_stock_split" and self.new_shares >= self.old_shares:
            raise ValueError("A reverse stock split must decrease the share count.")
        return self


class CorporateActionPayload(CorporateActionFields):
    id: str = Field(min_length=1, max_length=100, pattern=r"^[A-Za-z0-9._:-]+$")

class SecurityMetadataPayload(CamelModel):
    symbol: str
    name: str
    exchange: str
    asset_type: str = Field(serialization_alias="assetType")
    currency: str
    price: float | None = Field(default=None, gt=0)
    sector: str | None = None
    industry: str | None = None
    pe_ratio: float | None = Field(default=None, serialization_alias="peRatio")
    thirty_day_yield: float | None = Field(default=None, serialization_alias="thirtyDayYield")
    fifty_two_week_low: float | None = Field(default=None, serialization_alias="fiftyTwoWeekLow")
    fifty_two_week_high: float | None = Field(default=None, serialization_alias="fiftyTwoWeekHigh")
    dividend_previous_year: float | None = Field(default=None, serialization_alias="dividendPreviousYear")
    dividend_current_year: float | None = Field(default=None, serialization_alias="dividendCurrentYear")
    dividend_growth_rate: float | None = Field(default=None, serialization_alias="dividendGrowthRate")
    estimated_future_payout: float | None = Field(default=None, serialization_alias="estimatedFuturePayout")
    dividend_status: str | None = Field(default=None, serialization_alias="dividendStatus")
    sma20: float | None = None
    sma50: float | None = None
    sma200: float | None = None
    details_updated_at: str | None = Field(default=None, serialization_alias="detailsUpdatedAt")
    details_status: str | None = Field(default=None, serialization_alias="detailsStatus")
    price_as_of: str | None = Field(default=None, serialization_alias="priceAsOf")
    price_source_url: str | None = Field(default=None, serialization_alias="priceSourceUrl")
    price_basis: str | None = Field(default=None, serialization_alias="priceBasis")
    payout_details: list[SecurityPayoutDetailsPayload] = Field(
        default_factory=list,
        serialization_alias="payoutDetails",
    )
    source_payout_details: list[SecurityPayoutDetailsPayload] = Field(
        default_factory=list,
        serialization_alias="sourcePayoutDetails",
    )
    manual_payout_details: list[SecurityPayoutDetailsPayload] = Field(
        default_factory=list,
        serialization_alias="manualPayoutDetails",
    )
    dividend_research_retrieved_at: str | None = Field(default=None, serialization_alias="dividendResearchRetrievedAt")
    dividend_research_provider: str | None = Field(default=None, serialization_alias="dividendResearchProvider")
    dividend_research_source_url: str | None = Field(default=None, serialization_alias="dividendResearchSourceUrl")
    dividend_research_authoritative: bool | None = Field(default=None, serialization_alias="dividendResearchAuthoritative")
    dividend_research_schema_version: int | None = Field(default=None, serialization_alias="dividendResearchSchemaVersion")
    dividend_research_adjustment_basis: str | None = Field(default=None, serialization_alias="dividendResearchAdjustmentBasis")
    dividend_research_warnings: list[str] = Field(default_factory=list, serialization_alias="dividendResearchWarnings")
    dividend_research_as_of: str | None = None
    dividend_research_status: Literal["fresh", "partial", "unavailable", "unsupported"] | None = None
    dividend_research_history_start: str | None = None
    dividend_research_forecast_end: str | None = None
    dividend_research_snapshot_id: str | None = None
    dividend_research_cache_key: str | None = None
    dividend_research_snapshot: dict = Field(default_factory=dict)
    payout_audit_details: list[SecurityPayoutDetailsPayload] = Field(default_factory=list)
    corporate_actions: list[CorporateActionPayload] = Field(
        default_factory=list,
        max_length=500,
        serialization_alias="corporateActions",
    )

    @field_validator("corporate_actions")
    @classmethod
    def corporate_actions_must_be_unique(
        cls,
        actions: list[CorporateActionPayload],
    ) -> list[CorporateActionPayload]:
        identities = {
            (action.effective_date, action.type, action.old_shares, action.new_shares)
            for action in actions
        }
        if len(identities) != len(actions):
            raise ValueError("Corporate actions must be unique per security.")
        return actions


class HoldingAccountPositionPayload(CamelModel):
    account_id: str = Field(serialization_alias="accountId")
    quantity: float
    cost_basis: float | None = Field(default=None, serialization_alias="costBasis")


class HoldingPayload(CamelModel):
    id: str
    manage_dividends: bool = Field(default=True, serialization_alias="manageDividends")
    security: SecurityMetadataPayload
    account_positions: list[HoldingAccountPositionPayload] = Field(serialization_alias="accountPositions")
    created_at: str = Field(serialization_alias="createdAt")
    updated_at: str = Field(serialization_alias="updatedAt")


class SecurityMetadataWritePayload(SecurityMetadataPayload):
    symbol: str = Field(min_length=1, max_length=24, pattern=r"^\s*[A-Za-z0-9][A-Za-z0-9.\-]{0,23}\s*$")
    name: str = Field(min_length=1, max_length=250)
    exchange: str = Field(min_length=1, max_length=64)
    asset_type: str = Field(min_length=1, max_length=64, serialization_alias="assetType")
    currency: str = Field(min_length=1, max_length=16)
    price_as_of: str | None = Field(default=None, max_length=10, serialization_alias="priceAsOf", json_schema_extra={"readOnly": True})
    price_source_url: str | None = Field(default=None, max_length=2048, serialization_alias="priceSourceUrl", json_schema_extra={"readOnly": True})
    price_basis: Literal["latest_close", "delayed_quote"] | None = Field(default=None, serialization_alias="priceBasis", json_schema_extra={"readOnly": True})
    payout_details: list[SecurityPayoutDetailsPayload] = Field(default_factory=list, max_length=1000, serialization_alias="payoutDetails")
    source_payout_details: list[SecurityPayoutDetailsPayload] = Field(default_factory=list, max_length=1000, serialization_alias="sourcePayoutDetails")
    manual_payout_details: list[SecurityPayoutDetailsPayload] = Field(default_factory=list, max_length=1000, serialization_alias="manualPayoutDetails")
    payout_audit_details: list[SecurityPayoutDetailsPayload] = Field(default_factory=list, max_length=1000)
    dividend_research_warnings: list[str] = Field(default_factory=list, max_length=100, serialization_alias="dividendResearchWarnings")

    @model_validator(mode="before")
    @classmethod
    def ignore_client_quote_provenance(cls, value):
        # Older clients send the entire GET response back. Ignore their assertions
        # instead of treating those values as provider-verified facts or freshness.
        if isinstance(value, dict):
            value = dict(value)
            for key in ("price_as_of", "priceAsOf", "price_source_url", "priceSourceUrl",
                        "price_basis", "priceBasis", "details_status", "detailsStatus",
                        "details_updated_at", "detailsUpdatedAt"):
                value.pop(key, None)
        return value

    @model_validator(mode="after")
    def validate_snapshot_size(self) -> "SecurityMetadataWritePayload":
        if self.dividend_research_snapshot and len(json.dumps(self.dividend_research_snapshot)) > 500_000:
            raise ValueError("dividendResearchSnapshot exceeds the maximum allowed size.")
        return self
    dividend_growth_rate: float | None = Field(
        default=None,
        ge=-1,
        serialization_alias="dividendGrowthRate",
    )


class HoldingCreateRequest(CamelModel):
    manage_dividends: bool = Field(default=True, serialization_alias="manageDividends")
    security: SecurityMetadataWritePayload
    account_positions: list[HoldingAccountPositionPayload] = Field(serialization_alias="accountPositions")


class HoldingBatchItemRequest(HoldingCreateRequest):
    id: str


class HoldingBatchRequest(CamelModel):
    holdings: list[HoldingBatchItemRequest] = Field(max_length=100)

class HoldingImportRow(CamelModel):
    symbol: str = Field(min_length=1, max_length=20, pattern=r"^[A-Za-z0-9.-]+$")
    name: str = Field(min_length=1, max_length=200)
    price: float = Field(gt=0, le=1_000_000)
    account_positions: list[HoldingAccountPositionPayload] = Field(default_factory=list, serialization_alias="accountPositions")
    dividend_growth_rate: FiniteFloat | None = Field(default=None, ge=-1, serialization_alias="dividendGrowthRate")




class HoldingImportRequest(CamelModel):
    rows: list[HoldingImportRow] = Field(min_length=1, max_length=500)


class HoldingImportResponse(CamelModel):
    holdings: list[HoldingPayload]
    unmatched_symbols: list[str] = Field(default_factory=list, serialization_alias="unmatchedSymbols")

class ManualPayoutImportRow(CamelModel):
    symbol: str = Field(min_length=1, max_length=20, pattern=r"^[A-Za-z0-9.-]+$")
    payout: SecurityPayoutDetailsPayload


class ManualPayoutImportRequest(CamelModel):
    rows: list[ManualPayoutImportRow] = Field(min_length=1, max_length=500)

class SecurityDetailsRefreshResultPayload(CamelModel):
    holdings: list[HoldingPayload]
    failed_symbols: list[str] = Field(default_factory=list, serialization_alias="failedSymbols")


class HoldingManualPayoutsRequest(CamelModel):
    manual_payout_details: list[SecurityPayoutDetailsPayload] = Field(
        serialization_alias="manualPayoutDetails",
    )




class NetWorthPayload(BaseModel):
    model_config = ConfigDict(populate_by_name=True)

    beginning_net_worth: float | None = Field(alias="beginningNetWorth")
    monthly_account_values: dict[str, dict[str, float]] = Field(default_factory=dict, alias="monthlyAccountValues")
    track_mortgage_in_net_worth: bool = Field(default=False, alias="trackMortgageInNetWorth")
    mortgage_schedule: dict[str, Any] | None = Field(default=None, alias="mortgageSchedule")
    net_worth_goal: int = Field(default=0, ge=0, alias="netWorthGoal")
    updated_at: str = Field(alias="updatedAt")


class NetWorthConfigurationPutRequest(BaseModel):
    model_config = ConfigDict(populate_by_name=True)
    track_mortgage_in_net_worth: bool | None = Field(default=None, alias="trackMortgageInNetWorth")
    net_worth_goal: int | None = Field(default=None, ge=0, alias="netWorthGoal")

    @model_validator(mode="after")
    def requires_configuration_value(self) -> "NetWorthConfigurationPutRequest":
        if not self.model_fields_set:
            raise ValueError("Supply trackMortgageInNetWorth or netWorthGoal.")
        return self


class MortgageSchedulePutRequest(BaseModel):
    model_config = ConfigDict(populate_by_name=True)
    house_value: float = Field(alias="houseValue", ge=0, allow_inf_nan=False)
    starting_outstanding_mortgage: float = Field(alias="startingOutstandingMortgage", ge=0, allow_inf_nan=False)
    annual_interest_rate: float = Field(alias="annualInterestRate", ge=0, allow_inf_nan=False)
    monthly_principal_payment: float = Field(alias="monthlyPrincipalPayment", ge=0, allow_inf_nan=False)
    monthly_additional_principal_payment: float = Field(alias="monthlyAdditionalPrincipalPayment", ge=0, allow_inf_nan=False)
    schedule_start_month: str = Field(alias="scheduleStartMonth", pattern=r"^\d{4}-(0[1-9]|1[0-2])$")
    principal_overrides: dict[str, float] = Field(default_factory=dict, alias="principalOverrides")
    extra_principal_overrides: dict[str, float] = Field(default_factory=dict, alias="extraPrincipalOverrides")


class NetWorthPutRequest(BaseModel):
    model_config = ConfigDict(populate_by_name=True)

    beginning_net_worth: float = Field(alias="beginningNetWorth", allow_inf_nan=False)


class MonthlyAccountValuesPutRequest(BaseModel):
    model_config = ConfigDict(populate_by_name=True)

    monthly_account_values: dict[str, dict[str, FiniteFloat]] = Field(alias="monthlyAccountValues")
