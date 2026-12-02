from __future__ import annotations

import json

import pytest

from app.engine import RiskEngine
from app.providers import NoProvider, ProviderError
from app.providers.anthropic_provider import AnthropicProvider
from app.schemas import RISK_ASSESSMENT_JSON_SCHEMA

from .conftest import FakeProvider, ai, make_request

pytestmark = pytest.mark.asyncio

NORMAL_TEMPS = [4.5, 5.2, 4.9, 5.0]
CRITICAL_TEMPS = [4.5, 5.2, 7.5, 9.2]


async def test_ai_critical_assessment_is_accepted():
    p = FakeProvider(ai("CRITICAL", 91, True, "Temperature rose 4.7°C in 15 minutes and is now 9.2°C."))
    r = await RiskEngine(p).assess(make_request(CRITICAL_TEMPS))
    assert r.source == "AI"
    assert r.assessment.riskLevel == "CRITICAL"
    assert r.assessment.requiresOnChainAlert is True
    assert r.guardrailsApplied == []
    assert r.groundingWarnings == []
    assert r.model == "fake-model"


async def test_ai_normal_for_normal_readings():
    p = FakeProvider(ai("NORMAL", 12, False))
    r = await RiskEngine(p).assess(make_request(NORMAL_TEMPS))
    assert r.source == "AI" and r.assessment.riskLevel == "NORMAL"
    assert r.assessment.requiresOnChainAlert is False


async def test_prompt_carries_context_not_raw_control():
    p = FakeProvider(ai("CRITICAL", 90, True))
    await RiskEngine(p).assess(make_request(CRITICAL_TEMPS))
    system, user, schema = p.calls[0]
    assert schema == RISK_ASSESSMENT_JSON_SCHEMA
    assert "Never invent" in system
    payload = json.loads(user.split("\n", 1)[1])
    assert payload["shipment"]["temperatureLimitsC"] == {"min": 2.0, "max": 8.0}
    assert payload["computedFeatures"]["currentTemp"] == 9.2
    assert payload["deterministicRuleResult"]["riskLevel"] == "CRITICAL"
    assert [x["tempC"] for x in payload["readings"]] == CRITICAL_TEMPS


async def test_ai_cannot_downgrade_below_deterministic_floor():
    p = FakeProvider(ai("NORMAL", 10, False, "Looks fine."))
    r = await RiskEngine(p).assess(make_request(CRITICAL_TEMPS))
    assert r.source == "AI"
    assert r.aiProposal.riskLevel == "NORMAL"
    assert r.assessment.riskLevel == "CRITICAL"
    assert r.assessment.riskScore >= 70
    assert r.assessment.requiresOnChainAlert is True
    assert any(g.startswith("SAFETY_FLOOR") for g in r.guardrailsApplied)


async def test_ai_may_escalate_on_trend():
    p = FakeProvider(ai("WARNING", 55, False, "Steady rise toward the 8.0°C limit."))
    r = await RiskEngine(p).assess(make_request([4.0, 4.2, 4.4, 4.6], step_min=30))
    assert r.deterministic.riskLevel == "NORMAL"
    assert r.assessment.riskLevel == "WARNING"


async def test_score_is_clamped_to_level_band():
    p = FakeProvider(ai("CRITICAL", 20, True))
    r = await RiskEngine(p).assess(make_request(CRITICAL_TEMPS))
    assert r.assessment.riskScore == 70
    assert any(g.startswith("SCORE_BAND") for g in r.guardrailsApplied)


async def test_onchain_alert_is_policy_not_ai():
    p = FakeProvider(ai("WARNING", 60, True))  # AI asks for an alert, threshold is CRITICAL
    r = await RiskEngine(p).assess(make_request([4.5, 5.2, 7.5], step_min=60))
    assert r.assessment.requiresOnChainAlert is False
    assert any(g.startswith("ALERT_POLICY") for g in r.guardrailsApplied)


async def test_ungrounded_temperature_is_flagged():
    p = FakeProvider(ai("CRITICAL", 90, True, "Peak reached 11.4°C which is severe."))
    r = await RiskEngine(p).assess(make_request(CRITICAL_TEMPS))
    assert r.groundingWarnings and "11.4°C" in r.groundingWarnings[0]


@pytest.mark.parametrize(
    "bad",
    [
        "not json",
        "[1,2,3]",
        json.dumps({**ai("CRITICAL", 90, True), "minTemp": 0}),  # tries to smuggle a limit
        json.dumps({**ai("CRITICAL", 90, True), "readings": [{"t": 1}]}),  # tries to inject data
        json.dumps({**ai("CRITICAL", 90, True), "riskScore": "90"}),  # wrong type, no coercion
        json.dumps({**ai("CRITICAL", 190, True)}),  # out of range
        json.dumps({**ai("SEVERE", 90, True)}),  # unknown level
        json.dumps({"riskLevel": "CRITICAL"}),  # missing fields
    ],
)
async def test_invalid_ai_output_falls_back(bad):
    r = await RiskEngine(FakeProvider(bad)).assess(make_request(CRITICAL_TEMPS))
    assert r.source == "DETERMINISTIC_FALLBACK"
    assert r.aiProposal is None
    assert "schema validation" in r.fallbackReason
    assert r.assessment.riskLevel == "CRITICAL"
    assert r.assessment.reason.startswith("[Deterministic threshold rules]")


async def test_provider_failure_falls_back():
    r = await RiskEngine(FakeProvider(ProviderError("timeout"))).assess(make_request(CRITICAL_TEMPS))
    assert r.source == "DETERMINISTIC_FALLBACK"
    assert r.fallbackReason == "LLM unavailable: timeout"
    assert r.model is None


async def test_no_provider_falls_back():
    r = await RiskEngine(NoProvider()).assess(make_request(NORMAL_TEMPS))
    assert r.source == "DETERMINISTIC_FALLBACK"
    assert r.assessment.riskLevel == "NORMAL"
    assert "not configured" in r.fallbackReason


async def test_anthropic_provider_request_shape(monkeypatch):
    prov = AnthropicProvider(api_key="test-key", effort="low")
    captured = {}

    class _Block:
        type = "text"
        text = json.dumps(ai("CRITICAL", 90, True))

    class _Resp:
        stop_reason = "end_turn"
        content = [_Block()]
        model = "claude-opus-5-5"

    async def fake_create(**kwargs):
        captured.update(kwargs)
        return _Resp()

    monkeypatch.setattr(prov._client.beta.messages, "create", fake_create)
    out = await prov.complete_json("sys", "user", RISK_ASSESSMENT_JSON_SCHEMA)
    assert json.loads(out)["riskLevel"] == "CRITICAL"
    assert captured["model"] == "claude-opus-5-5"
    assert captured["output_config"]["format"] == {"type": "json_schema", "schema": RISK_ASSESSMENT_JSON_SCHEMA}
    assert captured["output_config"]["effort"] == "low"
    assert captured["fallbacks"] == "default"
    assert "server-side-fallback-2026-07-01" in captured["betas"]
    assert "thinking" not in captured  # thinking cannot be disabled on this model; effort controls it


async def test_anthropic_provider_refusal_is_error(monkeypatch):
    prov = AnthropicProvider(api_key="test-key")

    class _Resp:
        stop_reason = "refusal"
        content = []

    async def fake_create(**kwargs):
        return _Resp()

    monkeypatch.setattr(prov._client.beta.messages, "create", fake_create)
    with pytest.raises(ProviderError):
        await prov.complete_json("s", "u", RISK_ASSESSMENT_JSON_SCHEMA)


async def test_anthropic_provider_without_key_is_unavailable():
    assert AnthropicProvider(api_key=None).available is False
