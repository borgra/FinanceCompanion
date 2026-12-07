from __future__ import annotations

import json
import base64
import gzip
import io
from collections.abc import Callable
from copy import deepcopy
from dataclasses import asdict, fields, replace
from datetime import UTC, datetime

from azure.core import MatchConditions
from azure.core.exceptions import HttpResponseError, ResourceNotFoundError
from azure.data.tables import TableClient, UpdateMode

from app.application.dividend_payouts import merge_dividend_payouts, normalize_distribution_metadata
from app.domain.exceptions import HoldingConflictError, NotFoundError, ValidationError as DomainValidationError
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
    ContributionPlan,
    ExpenseChange,
    RetirementPlan,
    SocialSecurityPlan,
    SecurityMetadata,
    SecurityPayoutDetails,
    User,
)
from app.domain.models.security_metadata import normalize_security_metadata


def now_iso() -> str:
    return datetime.now(tz=UTC).isoformat().replace("+00:00", "Z")


def _optional_float(value) -> float | None:
    return float(value) if value is not None else None


def _nested_or_legacy(data: dict, nested: dict, nested_key: str, legacy_key: str):
    return nested.get(nested_key) if nested_key in nested else data.get(legacy_key)


# --- Conversion Helpers ---

def _user_from_entity(entity: dict) -> User:
    return User(
        id=entity.get("entityId") or entity.get("id") or entity.get("PartitionKey"),
        email=entity["email"],
        display_name=entity["displayName"],
        identity_subject=entity.get("identitySubject"),
        identity_object_id=entity.get("identityObjectId"),
        identity_tenant_id=entity.get("identityTenantId"),
        picture_url=entity.get("pictureUrl"),
    )


def _user_to_entity(user: User) -> dict:
    return {
        "PartitionKey": user.id,
        "RowKey": "profile",
        "entityId": user.id,
        "email": user.email,
        "displayName": user.display_name,
        "identitySubject": user.identity_subject,
        "identityObjectId": user.identity_object_id,
        "identityTenantId": user.identity_tenant_id,
        "pictureUrl": user.picture_url,
    }


def _income_source_from_entity(entity: dict) -> IncomeSource:
    periods_data = json.loads(entity.get("periodsJson", "[]"))
    schedule = json.loads(entity.get("payScheduleJson") or "null")
    periods = [
        IncomePeriod(
            id=p["id"],
            start_date=p["start_date"],
            yearly_gross_amount=p["yearly_gross_amount"],
            net_percentage=p["net_percentage"],
            end_date=p.get("end_date"),
        )
        for p in periods_data
    ]
    return IncomeSource(
        id=entity.get("entityId") or entity.get("id") or entity["RowKey"].split(":", 1)[1],
        name=entity["name"],
        type=entity["type"],
        cadence=entity["cadence"],
        periods=periods,
        status=entity["status"],
        created_at=entity["createdAt"],
        updated_at=entity["updatedAt"],
        pay_schedule=PaySchedule(
            start_date=schedule["start_date"],
            overrides=[PayOverride(**item) for item in schedule.get("overrides", [])],
        ) if schedule is not None else None,
    )


def _income_source_to_entity(user_id: str, source: IncomeSource) -> dict:
    return {
        "PartitionKey": user_id,
        "RowKey": f"income_source:{source.id}",
        "entityId": source.id,
        "name": source.name,
        "type": source.type,
        "cadence": source.cadence,
        "status": source.status,
        "createdAt": source.created_at,
        "updatedAt": source.updated_at,
        "periodsJson": json.dumps([asdict(p) for p in source.periods]),
        "payScheduleJson": json.dumps(asdict(source.pay_schedule) if source.pay_schedule is not None else None),
    }


def _budget_category_from_entity(entity: dict) -> BudgetCategory:
    sub_data = json.loads(entity.get("subCategoriesJson", "[]"))
    sub_categories = [
        BudgetSubCategory(
            id=s["id"],
            category_id=s["category_id"],
            name=s["name"],
            monthly_amount_usd=s["monthly_amount_usd"],
            created_at=s["created_at"],
            updated_at=s["updated_at"],
        )
        for s in sub_data
    ]
    return BudgetCategory(
        id=entity.get("entityId") or entity.get("id") or entity["RowKey"].split(":", 1)[1],
        name=entity["name"],
        color_hex=entity["colorHex"],
        created_at=entity["createdAt"],
        updated_at=entity["updatedAt"],
        icon=entity.get("icon", "category"),
        is_essential=bool(entity.get("isEssential", True)),
        sub_categories=sub_categories,
    )


def _budget_category_to_entity(user_id: str, category: BudgetCategory) -> dict:
    return {
        "PartitionKey": user_id,
        "RowKey": f"budget_category:{category.id}",
        "entityId": category.id,
        "name": category.name,
        "colorHex": category.color_hex,
        "icon": category.icon,
        "isEssential": category.is_essential,
        "createdAt": category.created_at,
        "updatedAt": category.updated_at,
        "subCategoriesJson": json.dumps([asdict(s) for s in category.sub_categories]),
    }


def _account_from_entity(entity: dict) -> Account:
    cols_data = json.loads(entity.get("columnsJson", "[]"))
    columns = [
        AccountColumn(
            id=c["id"],
            name=c["name"],
            icon=c.get("icon"),
            is_deleted=c.get("is_deleted"),
            hidden_from_month=c.get("hidden_from_month"),
        )
        for c in cols_data
    ]
    records_data = json.loads(entity.get("monthlyRecordsJson", "[]"))
    monthly_records = [
        MonthlyRecord(
            month=r["month"],
            credit=float(r['credit']),
            additional_income=float(r.get('additional_income', r.get('additionalIncome', 0))),
            outflows={k: float(v) for k, v in r["outflows"].items()},
            invest=float(r["invest"]),
            savings=float(r["savings"]),
        )
        for r in records_data
    ]
    return Account(
        id=entity.get("entityId") or entity.get("id") or entity["RowKey"].split(":", 1)[1],
        name=entity["name"],
        type=entity["type"],
        starting_balance=float(entity["startingBalance"]),
        minimum_amount=entity.get("minimumAmount"),
        start_date=entity["startDate"],
        yield_rate=float(entity["yieldRate"]),
        assigned_income_source_ids=json.loads(entity.get("assignedIncomeSourceIdsJson", "[]")),
        columns=columns,
        monthly_records=monthly_records,
        created_at=entity["createdAt"],
        updated_at=entity["updatedAt"],
        savings_account_id=entity.get("savingsAccountId"),
        investment_account_type=entity.get("investmentAccountType"),
        investment_brokerage=entity.get("investmentBrokerage"),
        manage_holdings=bool(entity.get("manageHoldings", False)),
        yearly_contribution=(
            float(entity["yearlyContribution"])
            if entity.get("yearlyContribution") is not None
            else None
        ),
        yearly_contribution_changes=json.loads(entity.get("yearlyContributionChangesJson", "{}")),
        employer_income_source_id=entity.get("employerIncomeSourceId"),
        employer_match_rate_percent=(
            float(entity["employerMatchRatePercent"])
            if entity.get("employerMatchRatePercent") is not None
            else None
        ),
        employer_match_cap_percent=(
            float(entity["employerMatchCapPercent"])
            if entity.get("employerMatchCapPercent") is not None
            else None
        ),
        employer_match_start_date=entity.get("employerMatchStartDate"),
        employer_match_amount=(
            float(entity["employerMatchAmount"])
            if entity.get("employerMatchAmount") is not None
            else None
        ),
        employer_match_percent=(
            float(entity["employerMatchPercent"])
            if entity.get("employerMatchPercent") is not None
            else None
        ),
        employer_name=entity.get("employerName"),
    )


def _account_to_entity(user_id: str, account: Account) -> dict:
    return {
        "PartitionKey": user_id,
        "RowKey": f"account:{account.id}",
        "entityId": account.id,
        "name": account.name,
        "type": account.type,
        "startingBalance": account.starting_balance,
        "minimumAmount": str(account.minimum_amount) if account.minimum_amount is not None else None,
        "startDate": account.start_date,
        "yieldRate": account.yield_rate,
        "assignedIncomeSourceIdsJson": json.dumps(account.assigned_income_source_ids),
        "createdAt": account.created_at,
        "updatedAt": account.updated_at,
        "columnsJson": json.dumps([asdict(c) for c in account.columns]),
        "monthlyRecordsJson": json.dumps([asdict(r) for r in account.monthly_records]),
        "savingsAccountId": account.savings_account_id,
        "investmentAccountType": account.investment_account_type,
        "investmentBrokerage": account.investment_brokerage,
        "manageHoldings": account.manage_holdings,
        "yearlyContribution": account.yearly_contribution,
        "yearlyContributionChangesJson": json.dumps(account.yearly_contribution_changes),
        "employerIncomeSourceId": account.employer_income_source_id,
        "employerMatchRatePercent": account.employer_match_rate_percent,
        "employerMatchCapPercent": account.employer_match_cap_percent,
        "employerMatchStartDate": account.employer_match_start_date,
        "employerMatchAmount": account.employer_match_amount,
        "employerMatchPercent": account.employer_match_percent,
        "employerName": account.employer_name,
    }


def _security_metadata_from_dict(data: dict) -> SecurityMetadata:
    dividends = data.get("dividends") or {}
    source_payouts_data = (
        dividends.get("sourcePayouts")
        or dividends.get("payouts")
        or data.get("payoutDetails", [])
    )
    manual_payouts_data = dividends.get("manualPayouts") or data.get("manualPayoutDetails", [])
    corporate_actions_data = dividends.get("corporateActions") or data.get("corporateActions", [])
    source_payout_details = [
        replace(_security_payout_details_from_dict(item), mode="source")
        for item in source_payouts_data
    ]
    manual_payout_details = [
        replace(_security_payout_details_from_dict(item), mode="manual")
        for item in manual_payouts_data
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
        dividend_previous_year=_optional_float(_nested_or_legacy(
            data,
            dividends,
            "previousYear",
            "dividendPreviousYear",
        )),
        dividend_current_year=_optional_float(_nested_or_legacy(
            data,
            dividends,
            "currentYear",
            "dividendCurrentYear",
        )),
        dividend_growth_rate=_optional_float(_nested_or_legacy(
            data,
            dividends,
            "growthRate",
            "dividendGrowthRate",
        )),
        estimated_future_payout=_optional_float(
            _nested_or_legacy(
                data,
                dividends,
                "estimatedFuturePayout",
                "estimatedFuturePayout",
            )
        ),
        dividend_status=dividends.get("status") or data.get("dividendStatus"),
        dividend_research_retrieved_at=dividends.get("retrievedAt"),
        dividend_research_provider=dividends.get("provider"),
        dividend_research_source_url=dividends.get("sourceUrl"),
        dividend_research_authoritative=dividends.get("authoritative"),
        dividend_research_schema_version=dividends.get("schemaVersion"),
        dividend_research_adjustment_basis=dividends.get("adjustmentBasis"),
        dividend_research_warnings=list(dividends.get("warnings", [])),
        dividend_research_as_of=dividends.get("asOf"),
        dividend_research_status=dividends.get("researchStatus"),
        dividend_research_history_start=dividends.get("historyStart"),
        dividend_research_forecast_end=dividends.get("forecastEnd"),
        dividend_research_snapshot_id=dividends.get("snapshotId"),
        dividend_research_cache_key=dividends.get("cacheKey"),
        dividend_research_snapshot=dividends.get("snapshot") or {},
        payout_audit_details=[_security_payout_details_from_dict(item) for item in dividends.get("auditPayouts", [])],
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
            for item in corporate_actions_data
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


def _security_payout_details_to_dict(payout: SecurityPayoutDetails) -> dict:
    data = {"exDividendDate": payout.ex_dividend_date, "amount": payout.amount,
            "declarationDate": payout.declaration_date, "recordDate": payout.record_date,
            "paymentDate": payout.payment_date, "source": payout.source, "mode": payout.mode}
    defaults = {"status": "completed", "distribution_type": "income", "is_regular": True, "excluded_from_totals": False}
    for key, value in asdict(payout).items():
        camel = key.split("_")[0] + "".join(part.title() for part in key.split("_")[1:])
        # Keep legacy storage compact while round-tripping all new provenance.
        if camel not in data and value is not None and value != [] and (key not in defaults or value != defaults[key]):
            data[camel] = value
    return data


def _security_metadata_to_dict(security: SecurityMetadata) -> dict:
    return {
        "symbol": security.symbol,
        "name": security.name,
        "exchange": security.exchange,
        "assetType": security.asset_type,
        "currency": security.currency,
        "price": security.price,
        "sector": security.sector,
        "industry": security.industry,
        "peRatio": security.pe_ratio,
        "thirtyDayYield": security.thirty_day_yield,
        "fiftyTwoWeekLow": security.fifty_two_week_low,
        "fiftyTwoWeekHigh": security.fifty_two_week_high,
        "dividends": _security_dividends_to_dict(security) or {},
        "sma20": security.sma20,
        "sma50": security.sma50,
        "sma200": security.sma200,
        "detailsUpdatedAt": security.details_updated_at,
        "detailsStatus": security.details_status,
        "priceAsOf": security.price_as_of,
        "priceSourceUrl": security.price_source_url,
        "priceBasis": security.price_basis,
    }


def _security_dividends_to_dict(security: SecurityMetadata) -> dict | None:
    source_payouts = [
        _security_payout_details_to_dict(payout)
        for payout in (security.source_payout_details or security.payout_details)
    ]
    manual_payouts = [
        _security_payout_details_to_dict(payout)
        for payout in security.manual_payout_details
    ]
    corporate_actions = [
        {
            "id": action.id,
            "effectiveDate": action.effective_date,
            "type": action.type,
            "oldShares": action.old_shares,
            "newShares": action.new_shares,
        }
        for action in security.corporate_actions
    ]
    status = security.dividend_status
    if not status and not source_payouts and not manual_payouts and not corporate_actions and all(
        value is None
        for value in [
            security.dividend_previous_year,
            security.dividend_current_year,
            security.dividend_growth_rate,
            security.estimated_future_payout,
            security.dividend_research_retrieved_at,
            security.dividend_research_provider,
            security.dividend_research_source_url,
            security.dividend_research_schema_version,
            security.dividend_research_adjustment_basis,
        ]
    ) and security.dividend_research_authoritative is None and not security.dividend_research_warnings:
        return None

    data: dict = {
        "status": status or "recent",
        "sourcePayouts": source_payouts,
        "manualPayouts": manual_payouts,
        "corporateActions": corporate_actions,
    }
    research_values = {
        "retrievedAt": security.dividend_research_retrieved_at,
        "provider": security.dividend_research_provider,
        "sourceUrl": security.dividend_research_source_url,
        "authoritative": security.dividend_research_authoritative,
        "schemaVersion": security.dividend_research_schema_version,
        "adjustmentBasis": security.dividend_research_adjustment_basis,
        "asOf": security.dividend_research_as_of,
        "researchStatus": security.dividend_research_status,
        "historyStart": security.dividend_research_history_start,
        "forecastEnd": security.dividend_research_forecast_end,
        "snapshotId": security.dividend_research_snapshot_id,
        "cacheKey": security.dividend_research_cache_key,
        "snapshot": security.dividend_research_snapshot,
        "auditPayouts": [_security_payout_details_to_dict(item) for item in security.payout_audit_details],
    }
    data.update({key: value for key, value in research_values.items() if value is not None and value != {} and value != []})
    if security.dividend_research_warnings:
        data["warnings"] = security.dividend_research_warnings
    optional_values = {
        "previousYear": security.dividend_previous_year,
        "currentYear": security.dividend_current_year,
        "growthRate": security.dividend_growth_rate,
        "estimatedFuturePayout": security.estimated_future_payout,
    }
    data.update({
        key: value
        for key, value in optional_values.items()
        if value is not None
    })
    return data


def _security_details_to_dict(security: SecurityMetadata) -> dict:
    return {
        "price": security.price,
        "sector": security.sector,
        "industry": security.industry,
        "peRatio": security.pe_ratio,
        "thirtyDayYield": security.thirty_day_yield,
        "fiftyTwoWeekLow": security.fifty_two_week_low,
        "fiftyTwoWeekHigh": security.fifty_two_week_high,
        "sma20": security.sma20,
        "sma50": security.sma50,
        "sma200": security.sma200,
        "detailsUpdatedAt": security.details_updated_at,
        "detailsStatus": security.details_status,
        "priceAsOf": security.price_as_of,
        "priceSourceUrl": security.price_source_url,
        "priceBasis": security.price_basis,
    }


def _security_metadata_from_entity(entity: dict) -> SecurityMetadata:
    if entity.get("securityJson"):
        return _security_metadata_from_dict(json.loads(entity["securityJson"]))

    security_details = json.loads(entity.get("securityDetails", "{}"))
    dividends = _read_dividends_properties(entity)
    data = {
        "symbol": entity["securitySymbol"],
        "name": entity["securityName"],
        "exchange": entity["securityExchange"],
        "assetType": entity["securityAssetType"],
        "currency": entity["securityCurrency"],
        **security_details,
    }
    if dividends:
        data["dividends"] = dividends
    return _security_metadata_from_dict(data)


def _holding_account_position_from_dict(data: dict) -> HoldingAccountPosition:
    return HoldingAccountPosition(
        account_id=data["accountId"],
        quantity=float(data["quantity"]),
        cost_basis=float(data["costBasis"]) if data.get("costBasis") is not None else None,
    )


def _holding_account_position_to_dict(position: HoldingAccountPosition) -> dict:
    return {
        "accountId": position.account_id,
        "quantity": position.quantity,
        "costBasis": position.cost_basis,
    }


def _holding_from_entity(entity: dict) -> Holding:
    positions_data = json.loads(entity.get("accountPositionsJson", "[]"))
    return Holding(
        id=entity.get("entityId") or entity.get("id") or entity["RowKey"].split(":", 1)[1],
        security=_security_metadata_from_entity(entity),
        manage_dividends=entity.get("manageDividends", True),
        account_positions=[
            _holding_account_position_from_dict(item)
            for item in positions_data
        ],
        created_at=entity["createdAt"],
        updated_at=entity["updatedAt"],
    )


def _write_dividends_properties(dividends: dict | None) -> dict:
    """Keep legacy JSON for small rows; bounded compressed columns support research/audit."""
    raw = json.dumps(dividends)
    if len(raw.encode("utf-8")) > 8_000_000:
        raise DomainValidationError("Distribution history exceeds the storage read/write limit.")
    if len(raw.encode("utf-16-le")) <= 32_000:
        return {"dividendsJson": raw}
    encoded = base64.b64encode(gzip.compress(raw.encode("utf-8"), mtime=0)).decode("ascii")
    chunks = [encoded[index:index + 16_000] for index in range(0, len(encoded), 16_000)]
    if len(chunks) > 50:
        raise DomainValidationError("Distribution history exceeds holding storage capacity; archive it in a dedicated distribution repository before saving.")
    properties = {"dividendsJsonEncoding": "gzip-base64-v1", "dividendsJsonPartCount": len(chunks)}
    for index, chunk in enumerate(chunks):
        properties["dividendsJson" if index == 0 else f"dividendsJsonPart{index}"] = chunk
    return properties


def _read_dividends_properties(entity: dict) -> dict | None:
    if entity.get("dividendsJsonEncoding") != "gzip-base64-v1":
        return json.loads(entity.get("dividendsJson", "{}"))
    count = entity.get("dividendsJsonPartCount", 0)
    if not isinstance(count, int) or not 1 <= count <= 50:
        raise DomainValidationError("Stored distribution history has invalid encoding metadata.")
    encoded = "".join(entity["dividendsJson" if index == 0 else f"dividendsJsonPart{index}"] for index in range(count))
    with gzip.GzipFile(fileobj=io.BytesIO(base64.b64decode(encoded, validate=True))) as stream:
        raw = stream.read(8_000_001)
    if len(raw) > 8_000_000:
        raise DomainValidationError("Stored distribution history exceeds the read limit.")
    return json.loads(raw)


def _holding_to_entity(user_id: str, holding: Holding) -> dict:
    holding = replace(holding, security=normalize_security_metadata(holding.security))
    entity = {
        "PartitionKey": user_id,
        "RowKey": f"holding:{holding.id}",
        "entityId": holding.id,
        "manageDividends": holding.manage_dividends,
        "securitySymbol": holding.security.symbol,
        "securityName": holding.security.name,
        "securityExchange": holding.security.exchange,
        "securityAssetType": holding.security.asset_type,
        "securityCurrency": holding.security.currency,
        "createdAt": holding.created_at,
        "updatedAt": holding.updated_at,
        "securityDetails": json.dumps(_security_details_to_dict(holding.security)),
        "accountPositionsJson": json.dumps([
            _holding_account_position_to_dict(item)
            for item in holding.account_positions
        ]),
    }
    entity.update(_write_dividends_properties(_security_dividends_to_dict(holding.security)))
    if len(entity) > 250 or sum(len(str(value).encode("utf-16-le")) + len(key.encode("utf-16-le")) for key, value in entity.items()) > 900_000:
        raise DomainValidationError("Holding distribution history exceeds the storage entity limit.")
    return entity


# --- Repository Implementations ---

class CosmosUserRepository:
    def __init__(self, client: TableClient) -> None:
        self._client = client

    def get_by_email(self, email: str) -> User | None:
        try:
            mapping = self._client.get_entity("users_by_email", email.casefold())
            user_id = mapping["userId"]
            entity = self._client.get_entity(user_id, "profile")
            return _user_from_entity(entity)
        except ResourceNotFoundError:
            return None

    def get_by_id(self, user_id: str) -> User | None:
        try:
            entity = self._client.get_entity(user_id, "profile")
            return _user_from_entity(entity)
        except ResourceNotFoundError:
            return None

    def update_identity_profile(
        self,
        user_id: str,
        *,
        subject: str,
        object_id: str,
        tenant_id: str,
        picture_url: str | None,
    ) -> User:
        try:
            entity = self._client.get_entity(user_id, "profile")
        except ResourceNotFoundError as exc:
            raise NotFoundError("User profile not found.") from exc

        entity["identitySubject"] = subject
        entity["identityObjectId"] = object_id
        entity["identityTenantId"] = tenant_id
        entity["pictureUrl"] = picture_url
        self._client.upsert_entity(entity)
        return _user_from_entity(entity)


class CosmosIncomeSourceRepository:
    def __init__(self, client: TableClient) -> None:
        self._client = client

    def list_for_user(self, user_id: str) -> list[IncomeSource]:
        entities = self._client.query_entities(f"PartitionKey eq '{user_id}'")
        return [
            _income_source_from_entity(e)
            for e in entities
            if e["RowKey"].startswith("income_source:")
        ]

    def create_for_user(self, user_id: str, source: IncomeSource) -> IncomeSource:
        entity = _income_source_to_entity(user_id, source)
        self._client.create_entity(entity)
        return deepcopy(source)

    def update_for_user(self, user_id: str, source_id: str, source: IncomeSource) -> IncomeSource:
        try:
            self._client.get_entity(user_id, f"income_source:{source_id}")
        except ResourceNotFoundError as exc:
            raise NotFoundError("Income source not found.") from exc

        entity = _income_source_to_entity(user_id, source)
        self._client.upsert_entity(entity)
        return deepcopy(source)

    def set_status_for_user(self, user_id: str, source_id: str, status: str) -> IncomeSource:
        row_key = f"income_source:{source_id}"
        try:
            self._client.update_entity({
                "PartitionKey": user_id,
                "RowKey": row_key,
                "status": status,
                "updatedAt": now_iso(),
            }, mode=UpdateMode.MERGE)
            entity = self._client.get_entity(user_id, row_key)
        except ResourceNotFoundError as exc:
            raise NotFoundError("Income source not found.") from exc
        return _income_source_from_entity(entity)


class CosmosBudgetRepository:
    def __init__(self, client: TableClient) -> None:
        self._client = client

    def list_categories_for_user(self, user_id: str) -> list[BudgetCategory]:
        entities = self._client.query_entities(f"PartitionKey eq '{user_id}'")
        return [
            _budget_category_from_entity(e)
            for e in entities
            if e["RowKey"].startswith("budget_category:")
        ]

    def create_category_for_user(self, user_id: str, category: BudgetCategory) -> BudgetCategory:
        entity = _budget_category_to_entity(user_id, category)
        self._client.create_entity(entity)
        return deepcopy(category)

    def update_category_for_user(self, user_id: str, category_id: str, name: str, color_hex: str, icon: str, is_essential: bool) -> BudgetCategory:
        try:
            entity = self._client.get_entity(user_id, f"budget_category:{category_id}")
        except ResourceNotFoundError as exc:
            raise NotFoundError("Budget category not found.") from exc

        category = _budget_category_from_entity(entity)
        category.name = name
        category.color_hex = color_hex
        category.icon = icon
        category.is_essential = is_essential
        category.updated_at = now_iso()

        updated_entity = _budget_category_to_entity(user_id, category)
        self._client.upsert_entity(updated_entity)
        return category

    def replace_category_for_user(self, user_id: str, category: BudgetCategory) -> BudgetCategory:
        try:
            self._client.get_entity(user_id, f"budget_category:{category.id}")
        except ResourceNotFoundError as exc:
            raise NotFoundError("Budget category not found.") from exc
        self._client.upsert_entity(_budget_category_to_entity(user_id, category))
        return deepcopy(category)
    def delete_category_for_user(self, user_id: str, category_id: str) -> None:
        try:
            self._client.delete_entity(user_id, f"budget_category:{category_id}")
        except ResourceNotFoundError as exc:
            raise NotFoundError("Budget category not found.") from exc

    def create_sub_category_for_user(self, user_id: str, sub_category: BudgetSubCategory) -> BudgetSubCategory:
        try:
            entity = self._client.get_entity(user_id, f"budget_category:{sub_category.category_id}")
        except ResourceNotFoundError as exc:
            raise NotFoundError("Budget category not found.") from exc

        category = _budget_category_from_entity(entity)
        category.sub_categories.append(deepcopy(sub_category))
        
        updated_entity = _budget_category_to_entity(user_id, category)
        self._client.upsert_entity(updated_entity)
        return deepcopy(sub_category)

    def update_sub_category_for_user(
        self,
        user_id: str,
        sub_category_id: str,
        name: str,
        monthly_amount_usd: int,
    ) -> BudgetSubCategory:
        categories = self.list_categories_for_user(user_id)
        target_cat = None
        target_sub = None
        
        for cat in categories:
            for sub in cat.sub_categories:
                if sub.id == sub_category_id:
                    target_cat = cat
                    target_sub = sub
                    break
            if target_cat:
                break
                
        if not target_cat or not target_sub:
            raise NotFoundError("Budget sub-category not found.")

        target_sub.name = name
        target_sub.monthly_amount_usd = monthly_amount_usd
        target_sub.updated_at = now_iso()

        updated_entity = _budget_category_to_entity(user_id, target_cat)
        self._client.upsert_entity(updated_entity)
        return deepcopy(target_sub)

    def delete_sub_category_for_user(self, user_id: str, sub_category_id: str) -> None:
        categories = self.list_categories_for_user(user_id)
        target_cat = None
        
        for cat in categories:
            if any(sub.id == sub_category_id for sub in cat.sub_categories):
                target_cat = cat
                break
                
        if not target_cat:
            raise NotFoundError("Budget sub-category not found.")

        target_cat.sub_categories = [s for s in target_cat.sub_categories if s.id != sub_category_id]
        updated_entity = _budget_category_to_entity(user_id, target_cat)
        self._client.upsert_entity(updated_entity)


class CosmosAccountRepository:
    def __init__(self, client: TableClient) -> None:
        self._client = client

    def list_for_user(self, user_id: str) -> list[Account]:
        entities = self._client.query_entities(f"PartitionKey eq '{user_id}'")
        return [
            _account_from_entity(e)
            for e in entities
            if e["RowKey"].startswith("account:")
        ]

    def create_for_user(self, user_id: str, account: Account) -> Account:
        entity = _account_to_entity(user_id, account)
        self._client.create_entity(entity)
        return deepcopy(account)

    def update_for_user(self, user_id: str, account_id: str, account: Account) -> Account:
        try:
            self._client.get_entity(user_id, f"account:{account_id}")
        except ResourceNotFoundError as exc:
            raise NotFoundError("Account not found.") from exc

        entity = _account_to_entity(user_id, account)
        # Table merge ignores null properties; replacement is required to clear a minimum.
        self._client.upsert_entity(entity, mode=UpdateMode.REPLACE)
        return deepcopy(account)

    def update_batch_for_user(self, user_id: str, accounts: list[Account]) -> list[Account]:
        if len(accounts) > 100:
            raise ValueError("A maximum of 100 accounts can be saved at once.")
        existing_ids = {item.id for item in self.list_for_user(user_id)}
        if any(account.id not in existing_ids for account in accounts):
            raise NotFoundError("Account not found.")
        if accounts:
            self._client.submit_transaction([
                ("upsert", _account_to_entity(user_id, account), {"mode": UpdateMode.REPLACE})
                for account in accounts
            ])
        return deepcopy(accounts)
    def delete_for_user(self, user_id: str, account_id: str) -> None:
        try:
            self._client.delete_entity(user_id, f"account:{account_id}")
        except ResourceNotFoundError as exc:
            raise NotFoundError("Account not found.") from exc


class CosmosNetWorthRepository:
    def __init__(self, client: TableClient) -> None:
        self._client = client

    def get_for_user(self, user_id: str) -> NetWorth | None:
        try:
            entity = self._client.get_entity(user_id, "net_worth")
        except ResourceNotFoundError:
            return None
        return NetWorth(
            beginning_net_worth=(float(entity["beginningNetWorth"]) if entity.get("beginningNetWorth") is not None else None),
            monthly_account_values=json.loads(entity.get("monthlyAccountValuesJson") or entity.get("investmentSnapshotsJson", "{}")),
            updated_at=entity["updatedAt"],
            track_mortgage_in_net_worth=bool(entity.get("trackMortgageInNetWorth", False)),
            mortgage_schedule=json.loads(entity["mortgageScheduleJson"]) if entity.get("mortgageScheduleJson") else None,
            net_worth_goal=int(entity.get("netWorthGoal", 0) or 0),
        )

    def put_for_user(self, user_id: str, net_worth: NetWorth) -> NetWorth:
        self._client.upsert_entity({
            "PartitionKey": user_id,
            "RowKey": "net_worth",
            "beginningNetWorth": net_worth.beginning_net_worth,
            "monthlyAccountValuesJson": json.dumps(net_worth.monthly_account_values),
            "trackMortgageInNetWorth": net_worth.track_mortgage_in_net_worth,
            "mortgageScheduleJson": json.dumps(net_worth.mortgage_schedule) if net_worth.mortgage_schedule is not None else None,
            "netWorthGoal": net_worth.net_worth_goal,
            "updatedAt": net_worth.updated_at,
        }, mode=UpdateMode.REPLACE)
        return deepcopy(net_worth)


class CosmosRetirementPlanRepository:
    def __init__(self, client: TableClient) -> None:
        self._client = client

    def get_for_user(self, user_id: str) -> RetirementPlan | None:
        try:
            entity = self._client.get_entity(user_id, "retirement_plan")
        except ResourceNotFoundError:
            return None
        data = json.loads(entity["planJson"])
        return RetirementPlan(
            id=data["id"],
            name=data["name"],
            current_age=data["current_age"],
            retirement_age=data["retirement_age"],
            longevity_age=data["longevity_age"],
            annual_roi_percent=data["annual_roi_percent"],
            withdrawal_rate_percent=data["withdrawal_rate_percent"],
            annual_retirement_expense=data["annual_retirement_expense"],
            withdrawal_mode=data["withdrawal_mode"],
            taxable_contribution=ContributionPlan(**data["taxable_contribution"]),
            retirement_contribution=ContributionPlan(**data["retirement_contribution"]),
            expense_changes=[ExpenseChange(**item) for item in data["expense_changes"]],
            social_security=SocialSecurityPlan(**data["social_security"]),
            include_hsa_in_retirement=data["include_hsa_in_retirement"],
            updated_at=data["updated_at"],
        )

    def put_for_user(self, user_id: str, plan: RetirementPlan) -> RetirementPlan:
        self._client.upsert_entity({
            "PartitionKey": user_id,
            "RowKey": "retirement_plan",
            "planJson": json.dumps(asdict(plan)),
            "updatedAt": plan.updated_at,
        })
        return deepcopy(plan)


class CosmosHoldingRepository:
    def __init__(self, client: TableClient) -> None:
        self._client = client

    def list_for_user(self, user_id: str) -> list[Holding]:
        entities = self._client.query_entities(f"PartitionKey eq '{user_id}'")
        return [
            _holding_from_entity(e)
            for e in entities
            if e["RowKey"].startswith("holding:")
        ]

    def create_for_user(self, user_id: str, holding: Holding) -> Holding:
        holding = replace(holding, security=normalize_security_metadata(holding.security))
        entity = _holding_to_entity(user_id, holding)
        self._client.create_entity(entity)
        return deepcopy(holding)

    def update_for_user(self, user_id: str, holding_id: str, holding: Holding) -> Holding:
        try:
            self._client.get_entity(user_id, f"holding:{holding_id}")
        except ResourceNotFoundError as exc:
            raise NotFoundError("Holding not found.") from exc
        holding = replace(holding, security=normalize_security_metadata(holding.security))
        entity = _holding_to_entity(user_id, holding)
        self._client.upsert_entity(entity, mode=UpdateMode.REPLACE)
        return deepcopy(holding)

    def update_batch_for_user(self, user_id: str, holdings: list[Holding]) -> list[Holding]:
        holdings = [
            replace(holding, security=normalize_security_metadata(holding.security))
            for holding in holdings
        ]
        if len(holdings) > 100:
            raise ValueError("A maximum of 100 holdings can be saved at once.")
        existing_ids = {item.id for item in self.list_for_user(user_id)}
        if any(holding.id not in existing_ids for holding in holdings):
            raise NotFoundError("Holding not found.")
        if holdings:
            entities = [_holding_to_entity(user_id, holding) for holding in holdings]
            if sum(len(json.dumps(entity).encode("utf-8")) for entity in entities) > 3_500_000:
                raise DomainValidationError("Holding batch exceeds the distribution storage transaction limit.")
            self._client.submit_transaction([("upsert", entity, {"mode": UpdateMode.REPLACE}) for entity in entities])
        return deepcopy(holdings)

    def merge_for_user(self, user_id: str, merge: Callable[[list[Holding]], list[Holding]]) -> list[Holding]:
        for _ in range(3):
            original: dict[str, Holding] = {}
            etags: dict[str, str] = {}
            for entity in self._client.query_entities(f"PartitionKey eq '{user_id}'"):
                if entity["RowKey"].startswith("holding:"):
                    holding = _holding_from_entity(entity)
                    original[holding.id] = holding
                    etags[holding.id] = entity.metadata["etag"]

            merged = merge(list(original.values()))
            batches: list[list[tuple]] = []
            operations: list[tuple] = []
            batch_bytes = 0
            for holding in merged:
                if holding == original.get(holding.id):
                    continue
                entity = _holding_to_entity(user_id, holding)
                size = len(json.dumps(entity).encode("utf-8"))
                if operations and (len(operations) == 100 or batch_bytes + size > 3_500_000):
                    batches.append(operations)
                    operations = []
                    batch_bytes = 0
                if holding.id in etags:
                    operations.append(("update", entity, {
                        "mode": UpdateMode.REPLACE,
                        "etag": etags[holding.id],
                        "match_condition": MatchConditions.IfNotModified,
                    }))
                else:
                    operations.append(("create", entity))
                batch_bytes += size
            if operations:
                batches.append(operations)

            try:
                for batch in batches:
                    self._client.submit_transaction(batch)
            except HttpResponseError as exc:
                if exc.status_code not in (404, 409, 412):
                    raise
                continue
            return merged
        raise HoldingConflictError("Holdings changed during the save. Try again.")

    def delete_for_user(self, user_id: str, holding_id: str) -> None:
        try:
            self._client.delete_entity(user_id, f"holding:{holding_id}")
        except ResourceNotFoundError as exc:
            raise NotFoundError("Holding not found.") from exc
