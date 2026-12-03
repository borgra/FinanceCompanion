import json

import pytest

from test_api_contracts import authenticate, build_test_client


def income_source_payload():
    return {
        "name": "Pay schedule",
        "status": "Active",
        "periods": [{
            "id": "salary-period",
            "startDate": "2026-01-01",
            "yearlyGrossAmount": 78000,
            "netPercentage": 80,
        }],
    }


@pytest.fixture
def client():
    client = build_test_client()
    authenticate(client)
    return client


def test_pay_schedule_roundtrips_through_list_workspace_update_and_status(client):
    payload = {
        **income_source_payload(),
        "cadence": "Bi-weekly",
        "paySchedule": {
            "startDate": "2026-01-02",
            "overrides": [
                {"scheduledDate": "2026-01-02", "date": "2026-01-01"},
                {"scheduledDate": "2026-01-16", "amount": 1924.25},
                {"scheduledDate": "2026-01-30", "date": "2026-02-02", "amount": 0},
            ],
        },
    }
    created_response = client.post("/api/v1/income-sources", json=payload)
    assert created_response.status_code == 201
    created = created_response.json()
    source_path = f"/api/v1/income-sources/{created['id']}"
    assert created["paySchedule"] == payload["paySchedule"]
    assert created in client.get("/api/v1/income-sources").json()
    assert created in client.get("/api/v1/workspace").json()["incomeSources"]

    legacy_update = {**income_source_payload(), "name": "Renamed"}
    updated = client.put(source_path, json=legacy_update).json()
    assert updated["name"] == "Renamed"
    assert updated["cadence"] == "Bi-weekly"
    assert updated["paySchedule"] == payload["paySchedule"]

    update = {**payload, "cadence": "Monthly", "paySchedule": {
        "startDate": "2026-01-31",
        "overrides": [{"scheduledDate": "2026-02-28", "amount": 6200}],
    }}
    updated_response = client.put(source_path, json=update)
    assert updated_response.status_code == 200
    assert updated_response.json()["cadence"] == "Monthly"
    assert updated_response.json()["paySchedule"] == update["paySchedule"]

    status = client.post(f"{source_path}/status", json={"status": "Inactive"}).json()
    assert status["status"] == "Inactive"
    assert status["paySchedule"] == update["paySchedule"]

    clear = client.put(source_path, json={**legacy_update, "paySchedule": None}).json()
    assert clear["cadence"] == "Monthly"
    assert clear["paySchedule"] is None
    assert clear in client.get("/api/v1/income-sources").json()


def test_sources_without_a_schedule_keep_legacy_cadence_and_type(client):
    created = client.post("/api/v1/income-sources", json=income_source_payload()).json()
    assert created["cadence"] == "Bi-weekly"
    assert created["paySchedule"] is None

    updated = client.put("/api/v1/income-sources/income-source-bonus", json=income_source_payload()).json()
    assert updated["type"] == "Bonus"
    assert updated["cadence"] == "Annual"
    assert updated["paySchedule"] is None


@pytest.mark.parametrize(("cadence", "start_date", "scheduled_date"), [
    ("Weekly", "2026-01-02", "2026-01-09"),
    ("Bi-weekly", "2026-01-02", "2026-01-16"),
    ("Semi-monthly", "2026-01-31", "2026-02-16"),
    ("Semi-monthly", "2026-01-31", "2026-02-28"),
    ("Semi-monthly", "2026-01-15", "2026-03-30"),
    ("Monthly", "2028-01-31", "2028-02-29"),
    ("Monthly", "2028-01-31", "2028-03-31"),
])
def test_pay_schedule_accepts_original_dates_generated_by_each_frequency(client, cadence, start_date, scheduled_date):
    response = client.post("/api/v1/income-sources", json={
        **income_source_payload(),
        "cadence": cadence,
        "paySchedule": {"startDate": start_date, "overrides": [{"scheduledDate": scheduled_date, "amount": 123.45}]},
    })

    assert response.status_code == 201, response.text


@pytest.mark.parametrize(("pay_date", "last_end", "expected_status"), [
    ("2025-12-31", "2026-12-31", 422),
    ("2026-01-01", "2026-12-31", 201),
    ("2026-03-01", "2026-12-31", 201),
    ("2026-04-01", "2026-12-31", 201),
    ("2026-12-31", "2026-12-31", 201),
    ("2027-01-01", "2026-12-31", 422),
    ("2027-01-01", None, 201),
])
def test_pay_override_date_uses_income_source_bounds(client, pay_date, last_end, expected_status):
    payload = income_source_payload()
    [initial_period] = payload["periods"]
    payload["periods"] = [
        {**initial_period, "id": "raise", "startDate": "2026-04-01", "endDate": last_end, "yearlyGrossAmount": 91000},
        {**initial_period, "id": "reversed", "startDate": "2025-01-01", "endDate": "2024-12-31"},
        {**initial_period, "id": "invalid", "startDate": "20250101"},
        {**initial_period, "endDate": "2026-02-28"},
    ]
    payload["paySchedule"] = {
        "startDate": "2026-01-02",
        "overrides": [{"scheduledDate": "2026-01-02", "date": pay_date}],
    }
    response = client.post("/api/v1/income-sources", json=payload)

    assert response.status_code == expected_status, response.text
    if expected_status == 422:
        assert response.json()["detail"] == f"{pay_date} is outside the income source date range."


def test_shortening_a_period_requires_fixing_out_of_range_pay_dates(client):
    payload = income_source_payload()
    payload["paySchedule"] = {
        "startDate": "2026-01-02",
        "overrides": [{"scheduledDate": "2026-01-02", "date": "2026-02-02", "amount": 123}],
    }
    created = client.post("/api/v1/income-sources", json=payload).json()
    path = f"/api/v1/income-sources/{created['id']}"

    revised = income_source_payload()
    revised["periods"][0]["endDate"] = "2026-01-31"
    response = client.put(path, json=revised)
    assert response.status_code == 422, response.text
    assert "outside the income source date range" in response.json()["detail"]
    assert created in client.get("/api/v1/income-sources").json()

    revised["paySchedule"] = {
        "startDate": "2026-01-02",
        "overrides": [{"scheduledDate": "2026-01-02", "amount": 123}],
    }
    repaired = client.put(path, json=revised)
    assert repaired.status_code == 200, repaired.text
    assert repaired.json()["paySchedule"] == revised["paySchedule"]


def test_pay_date_changes_require_a_valid_income_period(client):
    payload = income_source_payload()
    payload["periods"][0]["startDate"] = "2026-02-30"
    payload["paySchedule"] = {
        "startDate": "2026-01-02",
        "overrides": [{"scheduledDate": "2026-01-02", "date": "2026-01-05"}],
    }
    rejected = client.post("/api/v1/income-sources", json=payload)
    assert rejected.status_code == 422, rejected.text
    assert rejected.json()["detail"] == "Add a valid income period before changing a pay date."

    payload["paySchedule"]["overrides"] = [{"scheduledDate": "2026-01-02", "amount": 123}]
    dormant = client.post("/api/v1/income-sources", json=payload)
    assert dormant.status_code == 201, dormant.text


@pytest.mark.parametrize(("overrides", "start_date"), [
    ([{"scheduledDate": "2026-01-02", "amount": 1}], "2026-02-30"),
    ([{"scheduledDate": "2026-01-02", "amount": 1}], "20260102"),
    ([{"scheduledDate": "2026-01-03", "amount": 1}], "2026-01-02"),
    ([{"scheduledDate": "2025-12-19", "amount": 1}], "2026-01-02"),
    ([{"scheduledDate": "2026-01-02", "date": "2026-02-29"}], "2026-01-02"),
    ([{"scheduledDate": "2026-01-02", "amount": -1}], "2026-01-02"),
    ([{"scheduledDate": "2026-01-02", "amount": 1.001}], "2026-01-02"),
    ([{"scheduledDate": "2026-01-02", "amount": "NaN"}], "2026-01-02"),
    ([{"scheduledDate": "2026-01-02"}], "2026-01-02"),
    ([{"scheduledDate": "2026-01-02", "amount": 1}, {"scheduledDate": "2026-01-02", "amount": 2}], "2026-01-02"),
])
def test_invalid_pay_schedule_is_rejected(client, overrides, start_date):
    response = client.post("/api/v1/income-sources", json={
        **income_source_payload(),
        "cadence": "Bi-weekly",
        "paySchedule": {"startDate": start_date, "overrides": overrides},
    })

    assert response.status_code == 422
    assert all(source["name"] != "Pay schedule" for source in client.get("/api/v1/income-sources").json())


def test_json_number_overflow_in_pay_amount_is_a_validation_error(client):
    payload = {
        **income_source_payload(),
        "paySchedule": {
            "startDate": "2026-01-02",
            "overrides": [{"scheduledDate": "2026-01-02", "amount": "overflow"}],
        },
    }
    response = client.post(
        "/api/v1/income-sources",
        content=json.dumps(payload).replace('"overflow"', "1e999"),
        headers={"Content-Type": "application/json"},
    )

    assert response.status_code == 422
