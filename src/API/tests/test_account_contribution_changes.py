import json
from unittest.mock import MagicMock

import pytest
from pydantic import ValidationError

from app.infrastructure.cosmos_repositories import CosmosAccountRepository
from app.infrastructure.local_json_store import LocalJsonDataStore
from app.presentation.http.mappers import to_account
from app.presentation.http.schemas import AccountUpsertRequest
from test_api_contracts import authenticate, build_test_client


def payload(**overrides):
    return {
        "name": "Payroll account",
        "type": "Investment",
        "investmentAccountType": "HSA",
        "startingBalance": 0,
        "startDate": "2026-01-01",
        "yieldRate": 0,
        "yearlyContribution": 4400,
        **overrides,
    }


@pytest.mark.parametrize("value", [
    None,
    [],
    {"0260": 9000},
    {"10000": 9000},
    {"2027.0": 9000},
    {"2027": True},
    {"2027": "9000"},
    {"2027": -1},
    {"2027": 0.001},
    {"2027": 1_000_000_000},
    {"2027": float("inf")},
    {"2027": float("nan")},
])
def test_rejects_invalid_yearly_contribution_changes(value):
    with pytest.raises(ValidationError):
        AccountUpsertRequest(**payload(yearlyContributionChanges=value))


@pytest.mark.parametrize(("account_type", "investment_type"), [
    ("Checking", "HSA"),
    ("Investment", "IRA"),
    ("Investment", "Taxable"),
    ("Investment", "Pension"),
])
def test_only_payroll_accounts_accept_contribution_changes(account_type, investment_type):
    with pytest.raises(ValidationError):
        AccountUpsertRequest(**payload(
            type=account_type,
            investmentAccountType=investment_type,
            yearlyContributionChanges={"2027": 9000},
        ))


def test_api_saves_contribution_changes_and_preserves_them_for_legacy_updates():
    client = build_test_client()
    authenticate(client)
    changes = {"2027": 9000.25, "2029": 0}
    created = client.post("/api/v1/accounts", json=payload(yearlyContributionChanges=changes))
    assert created.status_code == 201
    account = created.json()
    assert account["yearlyContribution"] == 4400
    assert account["yearlyContributionChanges"] == changes
    path = f"/api/v1/accounts/{account['id']}"

    renamed = client.put(path, json=payload(name="Renamed HSA"))
    assert renamed.status_code == 200
    assert renamed.json()["yearlyContributionChanges"] == changes

    batch = client.put("/api/v1/accounts/batch", json={"accounts": [{"id": account["id"], **payload()}]})
    assert batch.status_code == 200
    assert batch.json()[0]["yearlyContributionChanges"] == changes

    persisted = next(item for item in client.get("/api/v1/accounts").json() if item["id"] == account["id"])
    assert persisted["yearlyContributionChanges"] == changes

    cleared = client.put(path, json=payload(yearlyContributionChanges={}))
    assert cleared.status_code == 200
    assert cleared.json()["yearlyContributionChanges"] == {}


def test_batch_updates_401k_schedule_and_converting_account_type_clears_it():
    client = build_test_client()
    authenticate(client)
    initial = client.post("/api/v1/accounts", json=payload(investmentAccountType="401k"))
    assert initial.status_code == 201
    account_id = initial.json()["id"]
    assert initial.json()["yearlyContributionChanges"] == {}

    changes = {"2027": 9000}
    updated = client.put("/api/v1/accounts/batch", json={"accounts": [{
        "id": account_id, **payload(investmentAccountType="401k", yearlyContributionChanges=changes),
    }]})
    assert updated.status_code == 200
    assert updated.json()[0]["yearlyContributionChanges"] == changes

    path = f"/api/v1/accounts/{account_id}"
    rejected = client.put(path, json=payload(investmentAccountType="IRA", yearlyContributionChanges=changes))
    assert rejected.status_code == 422
    converted = client.put(path, json=payload(investmentAccountType="IRA"))
    assert converted.status_code == 200
    assert converted.json()["yearlyContributionChanges"] == {}


def test_contribution_schedule_survives_local_json_and_cosmos_roundtrips(tmp_path):
    changes = {"2027": 9000.25, "2029": 0}
    account = to_account(
        "account", AccountUpsertRequest(**payload(yearlyContributionChanges=changes)), "created", "updated",
    )
    local_path = tmp_path / "finance.json"
    local_store = LocalJsonDataStore("local@example.test", local_path)
    local_store.accounts["owner"] = [account]
    local_store.save()
    data = json.loads(local_path.read_text(encoding="utf-8"))
    assert data["accounts"]["owner"][0]["yearlyContributionChanges"] == changes
    assert LocalJsonDataStore("local@example.test", local_path).accounts["owner"][0].yearly_contribution_changes == changes
    del data["accounts"]["owner"][0]["yearlyContributionChanges"]
    local_path.write_text(json.dumps(data), encoding="utf-8")
    assert LocalJsonDataStore("local@example.test", local_path).accounts["owner"][0].yearly_contribution_changes == {}

    client = MagicMock()
    repository = CosmosAccountRepository(client)
    repository.create_for_user("owner", account)
    entity = client.create_entity.call_args.args[0]
    assert json.loads(entity["yearlyContributionChangesJson"]) == changes
    client.query_entities.return_value = [entity]
    assert repository.list_for_user("owner")[0].yearly_contribution_changes == changes
    del entity["yearlyContributionChangesJson"]
    assert repository.list_for_user("owner")[0].yearly_contribution_changes == {}
