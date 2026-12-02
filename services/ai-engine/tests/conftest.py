from __future__ import annotations

import json
from datetime import datetime, timedelta, timezone

import pytest

from app.providers.base import LLMProvider, ProviderError
from app.schemas import AssessmentRequest

T0 = datetime(2026, 12, 1, 8, 0, tzinfo=timezone.utc)


def make_request(
    temps: list[float],
    *,
    step_min: float = 5,
    humidity: float = 55.0,
    min_temp: float = 2.0,
    max_temp: float = 8.0,
    budget: float = 30,
    threshold: str = "CRITICAL",
    shipment_type: str = "VACCINE",
) -> AssessmentRequest:
    return AssessmentRequest.model_validate(
        {
            "shipment": {
                "shipmentId": "ship-001",
                "name": "Vaccine Shipment 001",
                "shipmentType": shipment_type,
                "minTemp": min_temp,
                "maxTemp": max_temp,
                "minHumidity": 20,
                "maxHumidity": 80,
                "maxExcursionMinutes": budget,
            },
            "readings": [
                {
                    "temperature": t,
                    "humidity": humidity,
                    "timestamp": (T0 + timedelta(minutes=i * step_min)).isoformat(),
                    "sensorId": "SN-1",
                }
                for i, t in enumerate(temps)
            ],
            "alertThreshold": threshold,
        }
    )


class FakeProvider(LLMProvider):
    """Deterministic stand-in for an LLM, used only in tests."""

    name = "fake"
    model = "fake-model"

    def __init__(self, response: str | dict | Exception) -> None:
        self.response = response
        self.calls: list[tuple[str, str, dict]] = []

    async def complete_json(self, system: str, user: str, schema: dict) -> str:
        self.calls.append((system, user, schema))
        if isinstance(self.response, Exception):
            raise self.response
        if isinstance(self.response, dict):
            return json.dumps(self.response)
        return self.response


def ai(level: str, score: int, alert: bool, reason: str = "Trend analysis.", action: str = "Act.") -> dict:
    return {
        "riskLevel": level,
        "riskScore": score,
        "reason": reason,
        "recommendedAction": action,
        "requiresOnChainAlert": alert,
    }


@pytest.fixture
def provider_error() -> ProviderError:
    return ProviderError("timeout")
