from dataclasses import replace
from uuid import NAMESPACE_URL, uuid5

from app.application.dividend_payouts import merge_dividend_payouts
from app.domain.exceptions import NotFoundError, ValidationError
from app.domain.models import Holding, HoldingAccountPosition, SecurityMetadata, SecurityPayoutDetails
from app.domain.models.security_metadata import is_cash_security, normalize_security_metadata
from app.domain.protocols import HoldingRepository
from app.infrastructure.in_memory_repositories import now_iso


def _security_from_client(incoming: SecurityMetadata, current: SecurityMetadata | None = None) -> SecurityMetadata:
    """Only the research refresh path may assert a quote's origin and freshness."""
    incoming = normalize_security_metadata(incoming)
    same_quote = current is not None and incoming.price == current.price and all(
        getattr(incoming, field).strip().casefold() == getattr(current, field).strip().casefold()
        for field in ("symbol", "exchange", "asset_type", "currency")
    )
    return replace(
        incoming,
        price_as_of=current.price_as_of if same_quote else None,
        price_source_url=current.price_source_url if same_quote else None,
        price_basis=current.price_basis if same_quote else None,
        details_updated_at=current.details_updated_at if same_quote else None,
        details_status=current.details_status if same_quote else ("manual" if incoming.price is not None else None),
    )


def _holding_id_for_symbol(symbol: str) -> str:
    return f"holding-{uuid5(NAMESPACE_URL, f'finance-companion:holding:{symbol.casefold()}').hex}"


class ListHoldings:
    def __init__(self, repository: HoldingRepository) -> None:
        self._repository = repository

    def execute(self, user_id: str) -> list[Holding]:
        return self._repository.list_for_user(user_id)


class CreateHolding:
    def __init__(self, repository: HoldingRepository) -> None:
        self._repository = repository

    def execute(self, user_id: str, holding: Holding) -> Holding:
        holding = replace(holding, security=_security_from_client(holding.security))

        def merge(holdings: list[Holding]) -> list[Holding]:
            existing = next(
                (item for item in holdings if item.security.symbol.casefold() == holding.security.symbol.casefold()),
                None,
            )
            if existing is None:
                return [replace(holding, id=_holding_id_for_symbol(holding.security.symbol))]

            account_ids = {position.account_id for position in existing.account_positions}
            missing_positions = [position for position in holding.account_positions if position.account_id not in account_ids]
            return [replace(
                existing,
                account_positions=[*existing.account_positions, *missing_positions],
                updated_at=now_iso(),
            )]

        return self._repository.merge_for_user(user_id, merge)[0]


class UpdateHolding:
    def __init__(self, repository: HoldingRepository) -> None:
        self._repository = repository

    def execute(self, user_id: str, holding_id: str, holding: Holding) -> Holding:
        existing = next((item for item in self._repository.list_for_user(user_id) if item.id == holding_id), None)
        if existing is None:
            raise NotFoundError("Holding not found.")
        holding = replace(holding, security=_security_from_client(holding.security, existing.security))
        return self._repository.update_for_user(user_id, holding_id, holding)


class UpdateHoldingsBatch:
    def __init__(self, repository: HoldingRepository) -> None:
        self._repository = repository

    def execute(self, user_id: str, holdings: list[Holding]) -> list[Holding]:
        if len(holdings) > 100:
            raise ValueError("A maximum of 100 holdings can be saved at once.")
        existing = {item.id: item for item in self._repository.list_for_user(user_id)}
        requested_ids = [item.id for item in holdings]
        if len(requested_ids) != len(set(requested_ids)):
            raise ValueError("Each holding may appear only once.")
        if any(item_id not in existing for item_id in requested_ids):
            raise NotFoundError("Holding not found.")
        holdings = [
            replace(holding, security=_security_from_client(holding.security, existing[holding.id].security))
            for holding in holdings
        ]
        return self._repository.update_batch_for_user(user_id, holdings)

class ImportHoldingsCsv:
    """Apply a single-account securities CSV without replacing holding metadata."""

    def __init__(self, repository: HoldingRepository) -> None:
        self._repository = repository

    def execute(
        self,
        user_id: str,
        account_id: str,
        rows: list[tuple[str, str, float | None, float]],
    ) -> list[Holding]:
        def merge(holdings: list[Holding]) -> list[Holding]:
            requested_symbols = {row[0].casefold() for row in rows}
            by_symbol: dict[str, Holding] = {}
            for holding in holdings:
                ticker = holding.security.symbol.casefold()
                if ticker not in requested_symbols:
                    continue
                if ticker in by_symbol:
                    raise ValidationError(f"Multiple saved holdings match ticker {holding.security.symbol}.")
                by_symbol[ticker] = holding

            timestamp = now_iso()
            imported: list[Holding] = []
            for symbol, name, price, quantity in rows:
                current = by_symbol.get(symbol.casefold())
                new_position = HoldingAccountPosition(account_id=account_id, quantity=quantity)
                if current is None:
                    cash = symbol == "CASH"
                    security = _security_from_client(SecurityMetadata(
                        symbol=symbol,
                        name=name,
                        exchange="Cash" if cash else "Unknown",
                        asset_type="Cash" if cash else "Unknown",
                        currency="USD",
                        price=price,
                    ))
                    imported.append(Holding(
                        id=_holding_id_for_symbol(symbol),
                        security=security,
                        account_positions=[new_position],
                        created_at=timestamp,
                        updated_at=timestamp,
                    ))
                    continue

                positions = [
                    replace(position, quantity=quantity) if position.account_id == account_id else position
                    for position in current.account_positions
                ]
                if not any(position.account_id == account_id for position in positions):
                    positions.append(new_position)

                security = current.security
                if price is not None and not is_cash_security(security):
                    security = _security_from_client(replace(security, price=price), security)
                if security == current.security and positions == current.account_positions:
                    imported.append(current)
                else:
                    imported.append(replace(current, security=security, account_positions=positions, updated_at=timestamp))
            return imported

        return self._repository.merge_for_user(user_id, merge)


class DeleteHolding:
    def __init__(self, repository: HoldingRepository) -> None:
        self._repository = repository

    def execute(self, user_id: str, holding_id: str) -> None:
        self._repository.delete_for_user(user_id, holding_id)


class UpdateManualPayoutDetails:
    def __init__(self, repository: HoldingRepository) -> None:
        self._repository = repository

    def execute(
        self,
        user_id: str,
        holding_id: str,
        manual_payout_details: list[SecurityPayoutDetails],
    ) -> Holding:
        holding = next(
            (item for item in self._repository.list_for_user(user_id) if item.id == holding_id),
            None,
        )
        if holding is None:
            raise NotFoundError("Holding not found.")
        if is_cash_security(holding.security):
            raise ValidationError("Cash holdings do not support payment data.")

        manual_payouts = [
            replace(payout, mode="manual")
            for payout in manual_payout_details
        ]
        timestamp = now_iso()
        updated = replace(
            holding,
            security=replace(
                holding.security,
                payout_details=merge_dividend_payouts(
                    holding.security.source_payout_details,
                    manual_payouts,
                ),
                manual_payout_details=manual_payouts,
            ),
            updated_at=timestamp,
        )
        return self._repository.update_for_user(user_id, holding_id, updated)

def _clear_holding_payment_data(holding: Holding, timestamp: str, *, preserve_growth_rate: bool) -> Holding:
    return replace(
        holding,
        security=replace(
            holding.security,
            payout_details=[],
            source_payout_details=[],
            manual_payout_details=[],
            payout_audit_details=[],
            dividend_research_snapshot={},
            dividend_research_retrieved_at=None,
            dividend_research_provider=None,
            dividend_research_source_url=None,
            dividend_research_authoritative=None,
            dividend_research_schema_version=None,
            dividend_research_adjustment_basis=None,
            dividend_research_warnings=[],
            dividend_research_as_of=None,
            dividend_research_status=None,
            dividend_research_history_start=None,
            dividend_research_forecast_end=None,
            dividend_research_snapshot_id=None,
            dividend_research_cache_key=None,
            dividend_previous_year=None,
            dividend_current_year=None,
            dividend_growth_rate=holding.security.dividend_growth_rate if preserve_growth_rate else None,
            estimated_future_payout=None,
            dividend_status=None,
        ),
        updated_at=timestamp,
    )


class RemoveHoldingPaymentData:
    def __init__(self, repository: HoldingRepository) -> None:
        self._repository = repository

    def execute(self, user_id: str, holding_id: str) -> Holding:
        holding = next((item for item in self._repository.list_for_user(user_id) if item.id == holding_id), None)
        if holding is None:
            raise NotFoundError("Holding not found.")
        if is_cash_security(holding.security):
            return holding
        cleared = _clear_holding_payment_data(holding, now_iso(), preserve_growth_rate=True)
        return self._repository.update_for_user(user_id, holding_id, cleared)


class PurgeHoldingPaymentData:
    def __init__(self, repository: HoldingRepository) -> None:
        self._repository = repository

    def execute(self, user_id: str) -> list[Holding]:
        timestamp = now_iso()
        updated: list[Holding] = []
        for holding in self._repository.list_for_user(user_id):
            if is_cash_security(holding.security):
                updated.append(holding)
                continue
            refreshed = _clear_holding_payment_data(holding, timestamp, preserve_growth_rate=False)
            updated.append(self._repository.update_for_user(user_id, holding.id, refreshed))
        return updated

