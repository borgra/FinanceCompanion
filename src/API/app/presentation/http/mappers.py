from __future__ import annotations

from dataclasses import asdict
from datetime import date

from app.domain.models import (
    Account,
    AccountColumn,
    BudgetCategory,
    BudgetSubCategory,
    CorporateAction,
    Holding,
    HoldingAccountPosition,
    IncomePeriod,
    IncomeSource,
    MonthlyRecord,
    PayOverride,
    PaySchedule,
    SecurityMetadata,
    SecurityPayoutDetails,
    User,
)
from app.domain.models.account import supports_yearly_contribution_changes
from app.presentation.http.schemas import (
    AccountColumnPayload,
    CorporateActionPayload,
    AccountPayload,
    AccountUpsertRequest,
    BudgetCategoryPayload,
    BudgetSubCategoryPayload,
    HoldingAccountPositionPayload,
    HoldingCreateRequest,
    HoldingPayload,
    IncomePeriodPayload,
    IncomeSourcePayload,
    IncomeSourceUpsertRequest,
    MonthlyRecordPayload,
    PaySchedulePayload,
    SecurityMetadataPayload,
    SecurityPayoutDetailsPayload,
    SecurityDetailsRefreshResultPayload,
    UserResponse,
)
from app.domain.models.security_metadata import normalize_security_metadata
from app.application.dividend_payouts import normalize_distribution_metadata


def to_user_response(user: User) -> UserResponse:
    return UserResponse(
        id=user.id,
        email=user.email,
        display_name=user.display_name,
        picture_url=user.picture_url,
    )

def to_income_period(payload: IncomePeriodPayload) -> IncomePeriod:
    return IncomePeriod(
        id=payload.id,
        start_date=payload.start_date,
        end_date=payload.end_date,
        yearly_gross_amount=payload.yearly_gross_amount,
        net_percentage=payload.net_percentage,
    )


def to_income_source(
    source_id: str,
    payload: IncomeSourceUpsertRequest,
    created_at: str,
    updated_at: str,
    existing: IncomeSource | None = None,
) -> IncomeSource:
    pay_schedule = existing.pay_schedule if existing and "pay_schedule" not in payload.model_fields_set else None
    if payload.pay_schedule is not None:
        pay_schedule = PaySchedule(
            start_date=payload.pay_schedule.start_date,
            overrides=[
                PayOverride(scheduled_date=item.scheduled_date, date=item.date, amount=item.amount)
                for item in payload.pay_schedule.overrides
            ],
        )
    return IncomeSource(
        id=source_id,
        name=payload.name,
        type=existing.type if existing else "Salary",
        cadence=payload.cadence or (existing.cadence if existing else "Bi-weekly"),
        periods=[to_income_period(period) for period in payload.periods],
        status=payload.status,
        created_at=created_at,
        updated_at=updated_at,
        pay_schedule=pay_schedule,
    )


def to_income_source_payload(source: IncomeSource) -> IncomeSourcePayload:
    return IncomeSourcePayload(
        id=source.id,
        name=source.name,
        type=source.type,
        cadence=source.cadence,
        periods=[
            IncomePeriodPayload(
                id=period.id,
                start_date=period.start_date,
                end_date=period.end_date,
                yearly_gross_amount=period.yearly_gross_amount,
                net_percentage=period.net_percentage,
            )
            for period in source.periods
        ],
        status=source.status,
        created_at=source.created_at,
        updated_at=source.updated_at,
        pay_schedule=PaySchedulePayload(**asdict(source.pay_schedule)) if source.pay_schedule else None,
    )


def to_budget_sub_category_payload(item: BudgetSubCategory) -> BudgetSubCategoryPayload:
    return BudgetSubCategoryPayload(
        id=item.id,
        category_id=item.category_id,
        name=item.name,
        monthly_amount_usd=item.monthly_amount_usd,
        created_at=item.created_at,
        updated_at=item.updated_at,
    )


def to_budget_category_payload(item: BudgetCategory) -> BudgetCategoryPayload:
    return BudgetCategoryPayload(
        id=item.id,
        name=item.name,
        color_hex=item.color_hex,
        icon=item.icon,
        is_essential=item.is_essential,
        created_at=item.created_at,
        updated_at=item.updated_at,
        sub_categories=[to_budget_sub_category_payload(sub) for sub in item.sub_categories],
    )


def to_account_column(item: AccountColumnPayload, existing: AccountColumn | None = None) -> AccountColumn:
    return AccountColumn(
        id=item.id,
        name=item.name,
        icon=item.icon,
        is_deleted=item.is_deleted,
        hidden_from_month=(
            existing.hidden_from_month
            if existing is not None and "hidden_from_month" not in item.model_fields_set
            else item.hidden_from_month
        ),
    )


def to_monthly_record(item: MonthlyRecordPayload) -> MonthlyRecord:
    return MonthlyRecord(
        month=item.month,
        credit=item.credit,
        additional_income=item.additional_income,
        outflows=item.outflows,
        invest=item.invest,
        savings=item.savings,
    )


def to_account(account_id: str, payload: AccountUpsertRequest, created_at: str, updated_at: str, existing: Account | None = None) -> Account:
    existing_columns = {column.id: column for column in existing.columns} if existing is not None else {}
    contribution_changes = payload.yearly_contribution_changes
    if (
        existing is not None
        and "yearly_contribution_changes" not in payload.model_fields_set
        and supports_yearly_contribution_changes(payload.type, payload.investment_account_type)
    ):
        contribution_changes = existing.yearly_contribution_changes

    return Account(
        id=account_id,
        name=payload.name,
        type=payload.type,
        starting_balance=payload.starting_balance,
        minimum_amount=(
            existing.minimum_amount
            if existing is not None and "minimum_amount" not in payload.model_fields_set
            else payload.minimum_amount
        ),
        start_date=payload.start_date,
        yield_rate=payload.yield_rate,
        assigned_income_source_ids=payload.assigned_income_source_ids,
        columns=[to_account_column(item, existing_columns.get(item.id)) for item in payload.columns],
        monthly_records=[to_monthly_record(item) for item in payload.monthly_records],
        created_at=created_at,
        updated_at=updated_at,
        savings_account_id=payload.savings_account_id,
        investment_account_type=payload.investment_account_type,
        investment_brokerage=(
            None if payload.investment_account_type == "Pension" else payload.investment_brokerage
        ),
        manage_holdings=(
            False if payload.investment_account_type == "Pension" else payload.manage_holdings
        ),
        yearly_contribution=payload.yearly_contribution,
        yearly_contribution_changes=contribution_changes,
        employer_income_source_id=payload.employer_income_source_id,
        employer_match_rate_percent=payload.employer_match_rate_percent,
        employer_match_cap_percent=payload.employer_match_cap_percent,
        employer_match_start_date=payload.employer_match_start_date,
        employer_match_amount=payload.employer_match_amount,
        employer_match_percent=payload.employer_match_percent,
        employer_name=payload.employer_name,
    )


def to_account_payload(item: Account) -> AccountPayload:
    return AccountPayload(
        id=item.id,
        name=item.name,
        type=item.type,
        starting_balance=item.starting_balance,
        minimum_amount=item.minimum_amount,
        start_date=item.start_date,
        yield_rate=item.yield_rate,
        assigned_income_source_ids=item.assigned_income_source_ids,
        savings_account_id=item.savings_account_id,
        investment_account_type=item.investment_account_type,
        investment_brokerage=item.investment_brokerage,
        manage_holdings=item.manage_holdings,
        yearly_contribution=item.yearly_contribution,
        yearly_contribution_changes=item.yearly_contribution_changes,
        employer_income_source_id=item.employer_income_source_id,
        employer_match_rate_percent=item.employer_match_rate_percent,
        employer_match_cap_percent=item.employer_match_cap_percent,
        employer_match_start_date=item.employer_match_start_date,
        employer_match_amount=item.employer_match_amount,
        employer_match_percent=item.employer_match_percent,
        employer_name=item.employer_name,
        columns=[
            AccountColumnPayload(
                id=column.id,
                name=column.name,
                icon=column.icon,
                is_deleted=column.is_deleted,
                hidden_from_month=column.hidden_from_month,
            )
            for column in item.columns
        ],
        monthly_records=[
            MonthlyRecordPayload(
                month=record.month,
                credit=record.credit,
                additional_income=record.additional_income,
                outflows=record.outflows,
                invest=record.invest,
                savings=record.savings,
            )
            for record in item.monthly_records
        ],
        created_at=item.created_at,
        updated_at=item.updated_at,
    )


def to_security_payout_details(payload: SecurityPayoutDetailsPayload) -> SecurityPayoutDetails:
    return SecurityPayoutDetails(**payload.model_dump())


def to_security_payout_details_payload(item: SecurityPayoutDetails) -> SecurityPayoutDetailsPayload:
    return SecurityPayoutDetailsPayload(**asdict(item))


def to_corporate_action(payload: CorporateActionPayload) -> CorporateAction:
    return CorporateAction(
        id=payload.id,
        effective_date=payload.effective_date.isoformat(),
        type=payload.type,
        old_shares=payload.old_shares,
        new_shares=payload.new_shares,
    )


def to_corporate_action_payload(item: CorporateAction) -> CorporateActionPayload:
    return CorporateActionPayload(
        id=item.id,
        effective_date=date.fromisoformat(item.effective_date),
        type=item.type,
        old_shares=item.old_shares,
        new_shares=item.new_shares,
    )

def to_security_metadata(payload: SecurityMetadataPayload) -> SecurityMetadata:
    return normalize_distribution_metadata(normalize_security_metadata(SecurityMetadata(
        symbol=payload.symbol.strip().upper(),
        name=payload.name,
        exchange=payload.exchange,
        asset_type=payload.asset_type,
        currency=payload.currency,
        price=payload.price,
        sector=payload.sector,
        industry=payload.industry,
        pe_ratio=payload.pe_ratio,
        thirty_day_yield=payload.thirty_day_yield,
        fifty_two_week_low=payload.fifty_two_week_low,
        fifty_two_week_high=payload.fifty_two_week_high,
        dividend_previous_year=payload.dividend_previous_year,
        dividend_current_year=payload.dividend_current_year,
        dividend_growth_rate=payload.dividend_growth_rate,
        estimated_future_payout=payload.estimated_future_payout,
        dividend_status=payload.dividend_status,
        dividend_research_retrieved_at=payload.dividend_research_retrieved_at,
        dividend_research_provider=payload.dividend_research_provider,
        dividend_research_source_url=payload.dividend_research_source_url,
        dividend_research_authoritative=payload.dividend_research_authoritative,
        dividend_research_schema_version=payload.dividend_research_schema_version,
        dividend_research_adjustment_basis=payload.dividend_research_adjustment_basis,
        dividend_research_warnings=payload.dividend_research_warnings,
        dividend_research_as_of=payload.dividend_research_as_of,
        dividend_research_status=payload.dividend_research_status,
        dividend_research_history_start=payload.dividend_research_history_start,
        dividend_research_forecast_end=payload.dividend_research_forecast_end,
        dividend_research_snapshot_id=payload.dividend_research_snapshot_id,
        dividend_research_cache_key=payload.dividend_research_cache_key,
        dividend_research_snapshot=payload.dividend_research_snapshot,
        payout_audit_details=[to_security_payout_details(payout) for payout in payload.payout_audit_details],
        sma20=payload.sma20,
        sma50=payload.sma50,
        sma200=payload.sma200,
        details_updated_at=payload.details_updated_at,
        details_status=payload.details_status,
        price_as_of=payload.price_as_of,
        price_source_url=payload.price_source_url,
        price_basis=payload.price_basis,
        payout_details=[
            to_security_payout_details(item)
            for item in payload.payout_details
        ],
        source_payout_details=[
            to_security_payout_details(item)
            for item in payload.source_payout_details
        ],
        manual_payout_details=[
            to_security_payout_details(item)
            for item in payload.manual_payout_details
        ],
        corporate_actions=[
            to_corporate_action(item)
            for item in payload.corporate_actions
        ],
    )))


def to_security_metadata_payload(item: SecurityMetadata) -> SecurityMetadataPayload:
    return SecurityMetadataPayload(
        symbol=item.symbol,
        name=item.name,
        exchange=item.exchange,
        asset_type=item.asset_type,
        currency=item.currency,
        price=item.price,
        sector=item.sector,
        industry=item.industry,
        pe_ratio=item.pe_ratio,
        thirty_day_yield=item.thirty_day_yield,
        fifty_two_week_low=item.fifty_two_week_low,
        fifty_two_week_high=item.fifty_two_week_high,
        dividend_previous_year=item.dividend_previous_year,
        dividend_current_year=item.dividend_current_year,
        dividend_growth_rate=item.dividend_growth_rate,
        estimated_future_payout=item.estimated_future_payout,
        dividend_status=item.dividend_status,
        dividend_research_retrieved_at=item.dividend_research_retrieved_at,
        dividend_research_provider=item.dividend_research_provider,
        dividend_research_source_url=item.dividend_research_source_url,
        dividend_research_authoritative=item.dividend_research_authoritative,
        dividend_research_schema_version=item.dividend_research_schema_version,
        dividend_research_adjustment_basis=item.dividend_research_adjustment_basis,
        dividend_research_warnings=item.dividend_research_warnings,
        dividend_research_as_of=item.dividend_research_as_of,
        dividend_research_status=item.dividend_research_status,
        dividend_research_history_start=item.dividend_research_history_start,
        dividend_research_forecast_end=item.dividend_research_forecast_end,
        dividend_research_snapshot_id=item.dividend_research_snapshot_id,
        dividend_research_cache_key=item.dividend_research_cache_key,
        dividend_research_snapshot=item.dividend_research_snapshot,
        payout_audit_details=[to_security_payout_details_payload(payout) for payout in item.payout_audit_details],
        sma20=item.sma20,
        sma50=item.sma50,
        sma200=item.sma200,
        details_updated_at=item.details_updated_at,
        details_status=item.details_status,
        price_as_of=item.price_as_of,
        price_source_url=item.price_source_url,
        price_basis=item.price_basis,
        payout_details=[
            to_security_payout_details_payload(payout)
            for payout in item.payout_details
        ],
        source_payout_details=[
            to_security_payout_details_payload(payout)
            for payout in item.source_payout_details
        ],
        manual_payout_details=[
            to_security_payout_details_payload(payout)
            for payout in item.manual_payout_details
        ],
        corporate_actions=[
            to_corporate_action_payload(action)
            for action in item.corporate_actions
        ],
    )


def to_holding_account_position(item: HoldingAccountPositionPayload) -> HoldingAccountPosition:
    return HoldingAccountPosition(
        account_id=item.account_id,
        quantity=item.quantity,
        cost_basis=item.cost_basis,
    )


def to_holding_account_position_payload(item: HoldingAccountPosition) -> HoldingAccountPositionPayload:
    return HoldingAccountPositionPayload(
        account_id=item.account_id,
        quantity=item.quantity,
        cost_basis=item.cost_basis,
    )


def to_holding(
    holding_id: str,
    payload: HoldingCreateRequest,
    created_at: str,
    updated_at: str,
    existing_manage_dividends: bool = True,
) -> Holding:
    return Holding(
        id=holding_id,
        security=to_security_metadata(payload.security),
        account_positions=[
            to_holding_account_position(item)
            for item in payload.account_positions
        ],
        created_at=created_at,
        updated_at=updated_at,
        manage_dividends=payload.manage_dividends if "manage_dividends" in payload.model_fields_set else existing_manage_dividends,
    )


def to_holding_payload(item: Holding) -> HoldingPayload:
    return HoldingPayload(
        id=item.id,
        manage_dividends=item.manage_dividends,
        security=to_security_metadata_payload(item.security),
        account_positions=[
            to_holding_account_position_payload(position)
            for position in item.account_positions
        ],
        created_at=item.created_at,
        updated_at=item.updated_at,
    )


def to_security_details_refresh_result_payload(
    holdings: list[Holding],
    failed_symbols: list[str],
) -> SecurityDetailsRefreshResultPayload:
    return SecurityDetailsRefreshResultPayload(
        holdings=[to_holding_payload(item) for item in holdings],
        failed_symbols=failed_symbols,
    )
