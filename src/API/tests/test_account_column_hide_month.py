import json
from unittest.mock import MagicMock

import pytest
from pydantic import ValidationError

from app.infrastructure.cosmos_repositories import CosmosAccountRepository
from app.infrastructure.local_json_store import LocalJsonDataStore
from app.presentation.http.mappers import to_account
from app.presentation.http.schemas import AccountColumnPayload, AccountUpsertRequest
from test_api_contracts import authenticate, build_test_client


def account_payload(**overrides):
    return {
        "name": "Checking",
        "type": "Checking",
        "startingBalance": 0,
        "startDate": "2026-01-01",
        "yieldRate": 0,
        "columns": [{"id": "student-loan", "name": "Student Loan"}],
        "monthlyRecords": [
            {"month": month, "credit": 0, "additionalIncome": 0, "outflows": {"student-loan": amount},
             "invest": 0, "savings": 0}
            for month, amount in [("Dec-26", 300), ("Jan-27", 350)]
        ],
        **overrides,
    }


@pytest.mark.parametrize("value", ["", "2027-1", "2027-00", "2027-13", "2027-01-01", "0000-01", "10000-01"])
def test_column_rejects_invalid_hide_month(value):
    with pytest.raises(ValidationError):
        AccountColumnPayload(id="student-loan", name="Student Loan", hiddenFromMonth=value)


def test_hiding_column_keeps_outflows_and_survives_single_and_batch_updates():
    client = build_test_client()
    authenticate(client)
    payload = account_payload()
    created = client.post("/api/v1/accounts", json=payload)
    assert created.status_code == 201
    account_id = created.json()["id"]
    path = f"/api/v1/accounts/{account_id}"
    assert created.json()["columns"][0]["hiddenFromMonth"] is None

    column = payload["columns"][0]
    scheduled = client.put(path, json=account_payload(columns=[{**column, "hiddenFromMonth": "2027-01"}]))
    assert scheduled.status_code == 200
    assert scheduled.json()["columns"][0]["hiddenFromMonth"] == "2027-01"
    assert scheduled.json()["monthlyRecords"] == payload["monthlyRecords"]

    renamed = client.put(path, json=account_payload(name="New checking name"))
    assert renamed.status_code == 200
    assert renamed.json()["columns"][0]["hiddenFromMonth"] == "2027-01"

    batch = client.put("/api/v1/accounts/batch", json={"accounts": [{"id": account_id, **payload}]})
    assert batch.status_code == 200
    assert batch.json()[0]["columns"][0]["hiddenFromMonth"] == "2027-01"

    persisted = next(item for item in client.get("/api/v1/accounts").json() if item["id"] == account_id)
    assert persisted["columns"][0]["hiddenFromMonth"] == "2027-01"
    assert persisted["monthlyRecords"] == payload["monthlyRecords"]

    restored = client.put(path, json=account_payload(columns=[{**column, "hiddenFromMonth": None}]))
    assert restored.status_code == 200
    assert restored.json()["columns"][0]["hiddenFromMonth"] is None
    assert restored.json()["monthlyRecords"] == payload["monthlyRecords"]

    scheduled_again = client.put(path, json=account_payload(columns=[{**column, "hiddenFromMonth": "2027-01"}]))
    assert scheduled_again.status_code == 200
    deleted = client.put(path, json=account_payload(columns=[], monthlyRecords=[]))
    assert deleted.status_code == 200
    assert deleted.json()["columns"] == []


def test_hide_month_roundtrips_in_local_json_and_cosmos(tmp_path):
    payload = account_payload(columns=[{"id": "student-loan", "name": "Student Loan", "hiddenFromMonth": "2027-01"}])
    account = to_account("account", AccountUpsertRequest(**payload), "created", "updated")
    local_path = tmp_path / "finance.json"
    local_store = LocalJsonDataStore("local@example.test", local_path)
    local_store.accounts["owner"] = [account]
    local_store.save()
    data = json.loads(local_path.read_text(encoding="utf-8"))
    saved_column = data["accounts"]["owner"][0]["columns"][0]
    assert saved_column["hiddenFromMonth"] == "2027-01"
    assert LocalJsonDataStore("local@example.test", local_path).accounts["owner"][0].columns[0].hidden_from_month == "2027-01"
    del saved_column["hiddenFromMonth"]
    local_path.write_text(json.dumps(data), encoding="utf-8")
    assert LocalJsonDataStore("local@example.test", local_path).accounts["owner"][0].columns[0].hidden_from_month is None

    client = MagicMock()
    repository = CosmosAccountRepository(client)
    repository.create_for_user("owner", account)
    entity = client.create_entity.call_args.args[0]
    client.query_entities.return_value = [entity]
    columns = json.loads(entity["columnsJson"])
    assert columns[0]["hidden_from_month"] == "2027-01"
    assert repository.list_for_user("owner")[0].columns[0].hidden_from_month == "2027-01"
    del columns[0]["hidden_from_month"]
    entity["columnsJson"] = json.dumps(columns)
    assert repository.list_for_user("owner")[0].columns[0].hidden_from_month is None
