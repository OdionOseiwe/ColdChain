from __future__ import annotations

from fastapi.testclient import TestClient

from app.config import Settings
from app.engine import RiskEngine
from app.main import create_app
from app.providers import NoProvider

from .conftest import FakeProvider, ai, make_request


def client(provider=None, token=None) -> TestClient:
    settings = Settings(LLM_PROVIDER="none", AI_ENGINE_TOKEN=token)
    return TestClient(create_app(RiskEngine(provider or NoProvider()), settings))


def body(temps):
    return make_request(temps).model_dump(mode="json")


def test_health_reports_mode():
    r = client().get("/health")
    assert r.status_code == 200
    assert r.json()["mode"] == "DETERMINISTIC_FALLBACK"
    assert client(FakeProvider(ai("NORMAL", 5, False))).get("/health").json()["mode"] == "AI"


def test_assess_end_to_end_with_ai():
    c = client(FakeProvider(ai("CRITICAL", 92, True, "Now 9.2°C, rising.")))
    r = c.post("/v1/assess", json=body([4.5, 5.2, 7.5, 9.2]))
    assert r.status_code == 200, r.text
    j = r.json()
    assert j["source"] == "AI"
    assert j["assessment"] == {
        "riskLevel": "CRITICAL",
        "riskScore": 92,
        "reason": "Now 9.2°C, rising.",
        "recommendedAction": "Act.",
        "requiresOnChainAlert": True,
    }
    assert "not a certified" in j["disclaimer"].lower()


def test_assess_fallback_without_llm():
    r = client().post("/v1/assess", json=body([4.5, 5.2, 4.9]))
    assert r.status_code == 200
    assert r.json()["source"] == "DETERMINISTIC_FALLBACK"
    assert r.json()["assessment"]["riskLevel"] == "NORMAL"


def test_rejects_invalid_request():
    b = body([5.0])
    b["shipment"]["minTemp"] = 9
    assert client().post("/v1/assess", json=b).status_code == 422
    b = body([5.0])
    b["readings"][0]["temperature"] = 500
    assert client().post("/v1/assess", json=b).status_code == 422
    b = body([5.0])
    b["unexpected"] = 1
    assert client().post("/v1/assess", json=b).status_code == 422


def test_internal_token_enforced():
    c = client(token="s3cret")
    assert c.post("/v1/assess", json=body([5.0])).status_code == 401
    assert c.post("/v1/assess", json=body([5.0]), headers={"X-Internal-Token": "nope"}).status_code == 401
    assert c.post("/v1/assess", json=body([5.0]), headers={"X-Internal-Token": "s3cret"}).status_code == 200
