from __future__ import annotations

import pytest
from pydantic import ValidationError

from app.deterministic import evaluate_rules, fallback_assessment
from app.features import compute_features

from .conftest import make_request


def run(temps, **kw):
    req = make_request(temps, **kw)
    f = compute_features(req)
    return req, f, evaluate_rules(req, f)


def test_spec_normal_readings():
    _, f, d = run([4.5, 5.2, 4.9, 5.0])
    assert d.riskLevel == "NORMAL"
    assert 0 <= d.riskScore <= 39
    assert f.currentlyOutOfRange is False


def test_spec_warning_at_7_5():
    _, _, d = run([4.5, 5.2, 7.5], step_min=60)  # slow drift so only the margin rule fires
    assert d.riskLevel == "WARNING"
    assert any(r.startswith("NEAR_UPPER_LIMIT") for r in d.triggeredRules)
    assert 40 <= d.riskScore <= 69


def test_spec_critical_at_9_2():
    _, f, d = run([4.5, 5.2, 7.5, 9.2])
    assert d.riskLevel == "CRITICAL"
    assert f.currentlyOutOfRange
    assert any(r.startswith("TEMP_OUT_OF_RANGE") for r in d.triggeredRules)
    assert 70 <= d.riskScore <= 100


def test_below_minimum_is_critical():
    _, _, d = run([4.0, 3.0, 1.5])
    assert d.riskLevel == "CRITICAL"
    assert "below minimum" in d.triggeredRules[0]


def test_gradual_rise_projects_breach_and_warns():
    # 5.0 -> 7.0 over 20 min: 6 °C/h, ~10 min to 8 °C, but not yet within the 0.6 °C margin.
    _, f, d = run([5.0, 5.5, 6.0, 6.5, 7.0])
    assert f.trendDirection == "RISING"
    assert f.consecutiveRising == 4
    assert f.projectedBreachMinutes is not None and f.projectedBreachMinutes < 15
    assert d.riskLevel == "WARNING"
    assert any(r.startswith("PROJECTED_BREACH") for r in d.triggeredRules)


def test_stable_readings_have_no_projection():
    _, f, _ = run([5.0, 5.01, 4.99, 5.0])
    assert f.trendDirection == "STABLE"


def test_short_recovered_excursion_is_warning():
    _, f, d = run([5.0, 8.4, 6.0, 5.5], step_min=5)
    assert f.cumulativeExcursionMinutes == pytest.approx(5.0)
    assert d.riskLevel == "WARNING"
    assert any(r.startswith("PRIOR_EXCURSION") for r in d.triggeredRules)


def test_excursion_budget_exceeded_is_critical_even_after_recovery():
    temps = [5.0] + [8.5] * 8 + [6.0]  # 8 intervals * 5 min = 40 min outside
    _, f, d = run(temps, budget=30)
    assert f.currentlyOutOfRange is False
    assert f.cumulativeExcursionMinutes == pytest.approx(40.0)
    assert d.riskLevel == "CRITICAL"
    assert any(r.startswith("EXCURSION_BUDGET_EXCEEDED") for r in d.triggeredRules)


def test_current_excursion_duration():
    _, f, _ = run([5.0, 8.3, 8.6, 9.0], step_min=10)
    assert f.currentExcursionMinutes == pytest.approx(20.0)


def test_humidity_out_of_range_warns():
    _, _, d = run([5.0, 5.0], humidity=92)
    assert d.riskLevel == "WARNING"
    assert any(r.startswith("HUMIDITY_OUT_OF_RANGE") for r in d.triggeredRules)


def test_limits_are_configurable_per_shipment():
    # 9.2 °C is fine for a 2-25 °C shipment (e.g. some foods), critical for 15-25 °C.
    _, _, d_ok = run([9.0, 9.2], min_temp=2, max_temp=25)
    _, _, d_low = run([16.0, 9.2], min_temp=15, max_temp=25)
    assert d_ok.riskLevel == "NORMAL"
    assert d_low.riskLevel == "CRITICAL"


def test_invalid_limits_rejected():
    with pytest.raises(ValidationError):
        make_request([5.0], min_temp=8, max_temp=2)


def test_fallback_is_clearly_labelled_and_policy_driven():
    req, _, d = run([5.0, 9.2])
    fb = fallback_assessment(req, d)
    assert fb.reason.startswith("[Deterministic threshold rules]")
    assert fb.riskLevel == "CRITICAL" and fb.requiresOnChainAlert is True

    req_w, _, d_w = run([4.5, 7.5], step_min=60)
    assert fallback_assessment(req_w, d_w).requiresOnChainAlert is False
    req_w2, _, d_w2 = run([4.5, 7.5], step_min=60, threshold="WARNING")
    assert fallback_assessment(req_w2, d_w2).requiresOnChainAlert is True
