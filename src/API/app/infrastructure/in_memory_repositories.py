from __future__ import annotations

from collections.abc import Callable
from copy import deepcopy
from dataclasses import fields, replace
from datetime import UTC, datetime
from threading import Lock

from app.application.dividend_payouts import merge_dividend_payouts, normalize_distribution_metadata
from app.domain.exceptions import NotFoundError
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
    NetWorth,
    PayOverride,
    PaySchedule,
    RetirementPlan,
    SecurityMetadata,
    SecurityPayoutDetails,
    User,
)
from app.domain.models.security_metadata import normalize_security_metadata
from app.infrastructure.seed_data import clone_seed_data


def now_iso() -> str:
    return datetime.now(tz=UTC).isoformat().replace("+00:00", "Z")


def _optional_float(value) -> float | None:
    return float(value) if value is not None else None


def _income_period_from_dict(data: dict) -> IncomePeriod:
    return IncomePeriod(
        id=data["id"],
        start_date=data["startDate"],
        end_date=data.get("endDate"),
        yearly_gross_amount=int(data["yearlyGrossAmount"]),
        net_percentage=float(data["netPercentage"]),
    )


def _income_source_from_dict(data: dict) -> IncomeSource:
    schedule = data.get("paySchedule")
    return IncomeSource(
        id=data["id"],
        name=data["name"],
        type=data["type"],
        cadence=data["cadence"],
        periods=[_income_period_from_dict(item) for item in data["periods"]],
        status=data["status"],
        created_at=data["createdAt"],
        updated_at=data["updatedAt"],
        pay_schedule=PaySchedule(
            start_date=schedule["startDate"],
            overrides=[
                PayOverride(scheduled_date=item["scheduledDate"], date=item.get("date"), amount=item.get("amount"))
                for item in schedule.get("overrides", [])
            ],
        ) if schedule is not None else None,
    )


def _budget_sub_category_from_dict(data: dict) -> BudgetSubCategory:
    return BudgetSubCategory(
        id=data["id"],
        category_id=data["categoryId"],
        name=data["name"],
        monthly_amount_usd=int(data["monthlyAmountUsd"]),
        created_at=data["createdAt"],
        updated_at=data["updatedAt"],
    )


def _budget_category_from_dict(data: dict) -> BudgetCategory:
    return BudgetCategory(
        id=data["id"],
        name=data["name"],
        color_hex=data["colorHex"],
        created_at=data["createdAt"],
        updated_at=data["updatedAt"],
        icon=data.get("icon", "category"),
        is_essential=bool(data.get("isEssential", True)),
        sub_categories=[_budget_sub_category_from_dict(item) for item in data.get("subCategories", [])],
    )


def _account_column_from_dict(data: dict) -> AccountColumn:
    return AccountColumn(
        id=data["id"],
        name=data["name"],
        icon=data.get("icon"),
        is_deleted=data.get("isDeleted"),
        hidden_from_month=data.get("hiddenFromMonth"),
    )


def _monthly_record_from_dict(data: dict) -> MonthlyRecord:
    return MonthlyRecord(
        month=data["month"],
        credit=float(data['credit']),
        additional_income=float(data.get('additionalIncome', 0)),
        outflows={key: float(value) for key, value in data["outflows"].items()},
        invest=float(data["invest"]),
        savings=float(data["savings"]),
    )


def _account_from_dict(data: dict) -> Account:
    return Account(
        id=data["id"],
        name=data["name"],
        type=data["type"],
        starting_balance=float(data["startingBalance"]),
        minimum_amount=data.get("minimumAmount"),
        start_date=data["startDate"],
        yield_rate=float(data["yieldRate"]),
        assigned_income_source_ids=list(data.get("assignedIncomeSourceIds", [])),
        columns=[_account_column_from_dict(item) for item in data["columns"]],
        monthly_records=[_monthly_record_from_dict(item) for item in data["monthlyRecords"]],
        created_at=data["createdAt"],
        updated_at=data["updatedAt"],
        savings_account_id=data.get("savingsAccountId"),
        investment_account_type=data.get("investmentAccountType"),
        investment_brokerage=data.get("investmentBrokerage"),
        manage_holdings=bool(data.get("manageHoldings", False)),
        yearly_contribution=data.get("yearlyContribution"),
        yearly_contribution_changes=data.get("yearlyContributionChanges", {}),
        employer_income_source_id=data.get("employerIncomeSourceId"),
        employer_match_rate_percent=data.get("employerMatchRatePercent"),
        employer_match_cap_percent=data.get("employerMatchCapPercent"),
        employer_match_start_date=data.get("employerMatchStartDate"),
        employer_match_amount=data.get("employerMatchAmount"),
        employer_match_percent=data.get("employerMatchPercent"),
        employer_name=data.get("employerName"),
    )


def _security_metadata_from_dict(data: dict) -> SecurityMetadata:
    source_payout_details = [
        _security_payout_details_from_dict(item)
        for item in data.get("sourcePayoutDetails", data.get("payoutDetails", []))
    ]
    manual_payout_details = [
        _security_payout_details_from_dict(item)
        for item in data.get("manualPayoutDetails", [])
    ]
    return normalize_distribution_metadata(normalize_security_metadata(SecurityMetadata(
        symbol=data["symbol"],
        name=data["name"],
        exchange=data["exchange"],
        asset_type=data["assetType"],
        currency=data["currency"],
        price=_optional_float(data.get("price")),
        sector=data.get("sector"),
        industry=data.get("industry"),
        pe_ratio=_optional_float(data.get("peRatio")),
        thirty_day_yield=_optional_float(data.get("thirtyDayYield")),
        fifty_two_week_low=_optional_float(data.get("fiftyTwoWeekLow")),
        fifty_two_week_high=_optional_float(data.get("fiftyTwoWeekHigh")),
        dividend_previous_year=_optional_float(data.get("dividendPreviousYear")),
        dividend_current_year=_optional_float(data.get("dividendCurrentYear")),
        dividend_growth_rate=_optional_float(data.get("dividendGrowthRate")),
        estimated_future_payout=_optional_float(data.get("estimatedFuturePayout")),
        dividend_status=data.get("dividendStatus"),
        dividend_research_retrieved_at=data.get("dividendResearchRetrievedAt"),
        dividend_research_provider=data.get("dividendResearchProvider"),
        dividend_research_source_url=data.get("dividendResearchSourceUrl"),
        dividend_research_authoritative=data.get("dividendResearchAuthoritative"),
        dividend_research_schema_version=data.get("dividendResearchSchemaVersion"),
        dividend_research_adjustment_basis=data.get("dividendResearchAdjustmentBasis"),
        dividend_research_warnings=list(data.get("dividendResearchWarnings", [])),
        dividend_research_as_of=data.get("dividendResearchAsOf"),
        dividend_research_status=data.get("dividendResearchStatus"),
        dividend_research_history_start=data.get("dividendResearchHistoryStart"),
        dividend_research_forecast_end=data.get("dividendResearchForecastEnd"),
        dividend_research_snapshot_id=data.get("dividendResearchSnapshotId"),
        dividend_research_cache_key=data.get("dividendResearchCacheKey"),
        dividend_research_snapshot=data.get("dividendResearchSnapshot") or {},
        payout_audit_details=[_security_payout_details_from_dict(item) for item in data.get("payoutAuditDetails", [])],
        sma20=_optional_float(data.get("sma20")),
        sma50=_optional_float(data.get("sma50")),
        sma200=_optional_float(data.get("sma200")),
        details_updated_at=data.get("detailsUpdatedAt"),
        details_status=data.get("detailsStatus"),
        price_as_of=data.get("priceAsOf"),
        price_source_url=data.get("priceSourceUrl"),
        price_basis=data.get("priceBasis"),
        payout_details=merge_dividend_payouts(source_payout_details, manual_payout_details),
        source_payout_details=source_payout_details,
        manual_payout_details=manual_payout_details,
        corporate_actions=[
            CorporateAction(id=item["id"], effective_date=item["effectiveDate"], type=item["type"], old_shares=float(item["oldShares"]), new_shares=float(item["newShares"]))
            for item in data.get("corporateActions", [])
        ],
    )))


def _security_payout_details_from_dict(data: dict) -> SecurityPayoutDetails:
    values = {}
    for item in fields(SecurityPayoutDetails):
        key = item.name.split("_")[0] + "".join(part.title() for part in item.name.split("_")[1:])
        if key in data:
            values[item.name] = data[key]
    values["amount"] = float(data["amount"])
    return SecurityPayoutDetails(**values)


def _holding_account_position_from_dict(data: dict) -> HoldingAccountPosition:
    return HoldingAccountPosition(
        account_id=data["accountId"],
        quantity=float(data["quantity"]),
        cost_basis=float(data["costBasis"]) if data.get("costBasis") is not None else None,
    )


def _holding_from_dict(data: dict) -> Holding:
    return Holding(
        id=data["id"],
        manage_dividends=data.get("manageDividends", True),
        security=_security_metadata_from_dict(data["security"]),
        account_positions=[
            _holding_account_position_from_dict(item)
            for item in data.get("accountPositions", [])
        ],
        created_at=data["createdAt"],
        updated_at=data["updatedAt"],
    )


class InMemoryDataStore:
    def __init__(self, allowed_email: str | None = None) -> None:
        data = clone_seed_data(allowed_email=allowed_email)
        self.users = {
            item["id"]: User(
                id=item["id"],
                email=item["email"],
                display_name=item["displayName"],
                identity_subject=item.get("identitySubject"),
                identity_object_id=item.get("identityObjectId"),
                identity_tenant_id=item.get("identityTenantId"),
                picture_url=item.get("pictureUrl"),
            )
            for item in data["users"]
        }
        self.income_sources = {
            user_id: [_income_source_from_dict(item) for item in items]
            for user_id, items in data["income_sources"].items()
        }
        self.budget_categories = {
            user_id: [_budget_category_from_dict(item) for item in items]
            for user_id, items in data["budget_categories"].items()
        }
        self.accounts = {
            user_id: [_account_from_dict(item) for item in items]
            for user_id, items in data["accounts"].items()
        }
        self.holdings = {
            user_id: [_holding_from_dict(item) for item in items]
            for user_id, items in data["holdings"].items()
        }
        self.net_worth = {
            user_id: NetWorth(
                beginning_net_worth=_optional_float(item.get("beginningNetWorth")),
                monthly_account_values=deepcopy(item.get("monthlyAccountValues", item.get("investmentSnapshots", {}))),
                updated_at=item["updatedAt"],
                track_mortgage_in_net_worth=bool(item.get("trackMortgageInNetWorth", False)),
                mortgage_schedule=deepcopy(item.get("mortgageSchedule")),
                net_worth_goal=int(item.get("netWorthGoal", 0) or 0),
            )
            for user_id, item in data["net_worth"].items()
        }
        self.retirement_plans: dict[str, RetirementPlan] = {}


class InMemoryUserRepository:
    def __init__(self, store: InMemoryDataStore) -> None:
        self._store = store

    def get_by_email(self, email: str) -> User | None:
        return next((deepcopy(user) for user in self._store.users.values() if user.email.casefold() == email.casefold()), None)

    def get_by_id(self, user_id: str) -> User | None:
        user = self._store.users.get(user_id)
        return deepcopy(user) if user else None

    def update_identity_profile(
        self,
        user_id: str,
        *,
        subject: str,
        object_id: str,
        tenant_id: str,
        picture_url: str | None,
    ) -> User:
        user = self._store.users.get(user_id)
        if user is None:
            raise NotFoundError("User not found.")
        user.identity_subject = subject
        user.identity_object_id = object_id
        user.identity_tenant_id = tenant_id
        user.picture_url = picture_url
        return deepcopy(user)


class InMemoryIncomeSourceRepository:
    def __init__(self, store: InMemoryDataStore) -> None:
        self._store = store

    def list_for_user(self, user_id: str) -> list[IncomeSource]:
        return deepcopy(self._store.income_sources.get(user_id, []))

    def create_for_user(self, user_id: str, source: IncomeSource) -> IncomeSource:
        items = self._store.income_sources.setdefault(user_id, [])
        items.append(deepcopy(source))
        return deepcopy(source)

    def update_for_user(self, user_id: str, source_id: str, source: IncomeSource) -> IncomeSource:
        items = self._store.income_sources.setdefault(user_id, [])
        for index, item in enumerate(items):
            if item.id == source_id:
                items[index] = deepcopy(source)
                return deepcopy(source)
        raise NotFoundError("Income source not found.")

    def set_status_for_user(self, user_id: str, source_id: str, status: str) -> IncomeSource:
        items = self._store.income_sources.setdefault(user_id, [])
        for item in items:
            if item.id == source_id:
                item.status = status
                item.updated_at = now_iso()
                return deepcopy(item)
        raise NotFoundError("Income source not found.")


class InMemoryBudgetRepository:
    def __init__(self, store: InMemoryDataStore) -> None:
        self._store = store

    def list_categories_for_user(self, user_id: str) -> list[BudgetCategory]:
        return deepcopy(self._store.budget_categories.get(user_id, []))

    def create_category_for_user(self, user_id: str, category: BudgetCategory) -> BudgetCategory:
        items = self._store.budget_categories.setdefault(user_id, [])
        items.append(deepcopy(category))
        return deepcopy(category)

    def update_category_for_user(self, user_id: str, category_id: str, name: str, color_hex: str, icon: str, is_essential: bool) -> BudgetCategory:
        for item in self._store.budget_categories.setdefault(user_id, []):
            if item.id == category_id:
                item.name = name
                item.color_hex = color_hex
                item.icon = icon
                item.is_essential = is_essential
                item.updated_at = now_iso()
                return deepcopy(item)
        raise NotFoundError("Budget category not found.")

    def replace_category_for_user(self, user_id: str, category: BudgetCategory) -> BudgetCategory:
        items = self._store.budget_categories.setdefault(user_id, [])
        for index, item in enumerate(items):
            if item.id == category.id:
                items[index] = deepcopy(category)
                return deepcopy(category)
        raise NotFoundError("Budget category not found.")
    def delete_category_for_user(self, user_id: str, category_id: str) -> None:
        categories = self._store.budget_categories.setdefault(user_id, [])
        self._store.budget_categories[user_id] = [item for item in categories if item.id != category_id]

    def create_sub_category_for_user(self, user_id: str, sub_category: BudgetSubCategory) -> BudgetSubCategory:
        for category in self._store.budget_categories.setdefault(user_id, []):
            if category.id == sub_category.category_id:
                category.sub_categories.append(deepcopy(sub_category))
                return deepcopy(sub_category)
        raise NotFoundError("Budget category not found.")

    def update_sub_category_for_user(self, user_id: str, sub_category_id: str, name: str, monthly_amount_usd: int) -> BudgetSubCategory:
        for category in self._store.budget_categories.setdefault(user_id, []):
            for sub_category in category.sub_categories:
                if sub_category.id == sub_category_id:
                    sub_category.name = name
                    sub_category.monthly_amount_usd = monthly_amount_usd
                    sub_category.updated_at = now_iso()
                    return deepcopy(sub_category)
        raise NotFoundError("Budget sub-category not found.")

    def delete_sub_category_for_user(self, user_id: str, sub_category_id: str) -> None:
        for category in self._store.budget_categories.setdefault(user_id, []):
            category.sub_categories = [
                item for item in category.sub_categories if item.id != sub_category_id
            ]


class InMemoryAccountRepository:
    def __init__(self, store: InMemoryDataStore) -> None:
        self._store = store

    def list_for_user(self, user_id: str) -> list[Account]:
        return deepcopy(self._store.accounts.get(user_id, []))

    def create_for_user(self, user_id: str, account: Account) -> Account:
        items = self._store.accounts.setdefault(user_id, [])
        items.append(deepcopy(account))
        return deepcopy(account)

    def update_for_user(self, user_id: str, account_id: str, account: Account) -> Account:
        items = self._store.accounts.setdefault(user_id, [])
        for index, item in enumerate(items):
            if item.id == account_id:
                items[index] = deepcopy(account)
                return deepcopy(account)
        raise NotFoundError("Account not found.")

    def update_batch_for_user(self, user_id: str, accounts: list[Account]) -> list[Account]:
        items = self._store.accounts.setdefault(user_id, [])
        existing_ids = {item.id for item in items}
        if any(account.id not in existing_ids for account in accounts):
            raise NotFoundError("Account not found.")
        updates = {account.id: deepcopy(account) for account in accounts}
        self._store.accounts[user_id] = [updates.get(item.id, deepcopy(item)) for item in items]
        return deepcopy(accounts)
    def delete_for_user(self, user_id: str, account_id: str) -> None:
        items = self._store.accounts.setdefault(user_id, [])
        self._store.accounts[user_id] = [item for item in items if item.id != account_id]


class InMemoryNetWorthRepository:
    def __init__(self, store: InMemoryDataStore) -> None:
        self._store = store

    def get_for_user(self, user_id: str) -> NetWorth | None:
        value = self._store.net_worth.get(user_id)
        return deepcopy(value) if value else None

    def put_for_user(self, user_id: str, net_worth: NetWorth) -> NetWorth:
        self._store.net_worth[user_id] = deepcopy(net_worth)
        return deepcopy(net_worth)

class InMemoryRetirementPlanRepository:
    def __init__(self, store: InMemoryDataStore) -> None:
        self._store = store

    def get_for_user(self, user_id: str) -> RetirementPlan | None:
        value = self._store.retirement_plans.get(user_id)
        return deepcopy(value) if value else None

    def put_for_user(self, user_id: str, plan: RetirementPlan) -> RetirementPlan:
        self._store.retirement_plans[user_id] = deepcopy(plan)
        return deepcopy(plan)



class InMemoryHoldingRepository:
    def __init__(self, store: InMemoryDataStore) -> None:
        self._store = store
        self._lock = Lock()

    def list_for_user(self, user_id: str) -> list[Holding]:
        with self._lock:
            return deepcopy(self._store.holdings.get(user_id, []))

    def create_for_user(self, user_id: str, holding: Holding) -> Holding:
        with self._lock:
            holding = deepcopy(holding)
            holding.security = normalize_security_metadata(holding.security)
            items = self._store.holdings.setdefault(user_id, [])
            items.append(holding)
            return deepcopy(holding)

    def update_for_user(self, user_id: str, holding_id: str, holding: Holding) -> Holding:
        with self._lock:
            holding = deepcopy(holding)
            holding.security = normalize_security_metadata(holding.security)
            items = self._store.holdings.setdefault(user_id, [])
            for index, item in enumerate(items):
                if item.id == holding_id:
                    items[index] = holding
                    return deepcopy(holding)
            raise NotFoundError("Holding not found.")

    def update_batch_for_user(self, user_id: str, holdings: list[Holding]) -> list[Holding]:
        with self._lock:
            holdings = [
                replace(holding, security=normalize_security_metadata(holding.security))
                for holding in holdings
            ]
            items = self._store.holdings.setdefault(user_id, [])
            existing_ids = {item.id for item in items}
            if any(holding.id not in existing_ids for holding in holdings):
                raise NotFoundError("Holding not found.")
            updates = {holding.id: deepcopy(holding) for holding in holdings}
            next_items = [updates.get(item.id, deepcopy(item)) for item in items]
            self._store.holdings[user_id] = next_items
            return deepcopy(holdings)

    def merge_for_user(self, user_id: str, merge: Callable[[list[Holding]], list[Holding]]) -> list[Holding]:
        with self._lock:
            holdings = self._store.holdings.get(user_id, [])
            merged = merge(deepcopy(holdings))
            by_id = {holding.id: holding for holding in holdings}
            for holding in merged:
                by_id[holding.id] = deepcopy(holding)
            self._store.holdings[user_id] = list(by_id.values())
            return merged

    def delete_for_user(self, user_id: str, holding_id: str) -> None:
        with self._lock:
            items = self._store.holdings.setdefault(user_id, [])
            if not any(item.id == holding_id for item in items):
                raise NotFoundError("Holding not found.")
            self._store.holdings[user_id] = [item for item in items if item.id != holding_id]
