from __future__ import annotations

from collections.abc import Callable
from typing import Protocol

from app.domain.models import Holding


class HoldingRepository(Protocol):
    def list_for_user(self, user_id: str) -> list[Holding]: ...

    def create_for_user(self, user_id: str, holding: Holding) -> Holding: ...

    def update_for_user(self, user_id: str, holding_id: str, holding: Holding) -> Holding: ...

    def update_batch_for_user(self, user_id: str, holdings: list[Holding]) -> list[Holding]: ...

    def merge_for_user(self, user_id: str, merge: Callable[[list[Holding]], list[Holding]]) -> list[Holding]:
        """Write holdings computed from current data, recomputing on a write conflict."""
        ...

    def delete_for_user(self, user_id: str, holding_id: str) -> None: ...

