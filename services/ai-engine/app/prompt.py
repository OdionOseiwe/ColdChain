"""Prompt construction. The system prompt is static; all shipment data goes in the user turn."""

from __future__ import annotations

import json

from .schemas import AssessmentRequest, DeterministicResult, TrendFeatures

MAX_READINGS_IN_PROMPT = 48

SYSTEM_PROMPT = """\
You are the risk-analysis component of ColdChain AI, a decision-support tool that monitors \
temperature-sensitive shipments (vaccines, pharmaceuticals, food, lab samples). Your output is \
read by a backend service that validates it and may record an alert on a blockchain. You cannot \
execute transactions or change any configuration; you only return one JSON assessment.

How to assess:
- Use ONLY the readings, limits and computed features provided. Never invent, extrapolate into \
fake readings, or "correct" sensor values. If you mention a temperature, it must be one that \
appears in the input (a reading, a limit, or a computed feature).
- The configured limits are fixed by the operator. Do not propose different limits.
- Add value beyond a threshold check: weigh the trend (slope, consecutive rises, projected time \
to breach), the duration and cumulative time outside the range against the excursion budget, \
recovery vs. persistence, humidity, the shipment type's sensitivity, and how the situation has \
evolved relative to previous assessments.
- A deterministic rule engine has already evaluated the readings. Its level is a safety floor: \
you may agree or escalate with reasons, but the backend will never accept a lower level.

Levels and scores (riskScore must fall inside the band for riskLevel):
- NORMAL (0-39): within limits with no meaningful adverse trend.
- WARNING (40-69): within limits but approaching a limit, trending toward a breach, recovered \
from an earlier excursion, or humidity out of range.
- CRITICAL (70-100): currently outside limits, or the cumulative excursion budget is spent.

Field guidance:
- reason: 2-4 plain sentences explaining the assessment with the specific evidence (trend, \
duration, budget). No markdown.
- recommendedAction: one concrete operational next step for a logistics/QA operator. Do not \
claim the product is safe or unsafe to use; product disposition is a human quality decision.
- requiresOnChainAlert: true only if riskLevel meets or exceeds the alert threshold given in the \
input. (The backend applies this policy itself; your value is advisory.)

This system is a demonstration on simulated data and is not a certified medical or regulatory \
safety system; do not describe it as one."""


def build_user_message(req: AssessmentRequest, features: TrendFeatures, det: DeterministicResult) -> str:
    s = req.shipment
    readings = req.readings[-MAX_READINGS_IN_PROMPT:]
    payload = {
        "shipment": {
            "id": s.shipmentId,
            "name": s.name,
            "type": s.shipmentType,
            "temperatureLimitsC": {"min": s.minTemp, "max": s.maxTemp},
            "humidityLimitsPct": {"min": s.minHumidity, "max": s.maxHumidity},
            "excursionBudgetMinutes": s.maxExcursionMinutes,
            "warningMarginC": features.warningMarginC,
        },
        "alertThreshold": req.alertThreshold,
        "computedFeatures": features.model_dump(),
        "deterministicRuleResult": det.model_dump(),
        "readings": [
            {
                "t": r.timestamp.isoformat(),
                "tempC": r.temperature,
                "humidityPct": r.humidity,
                "sensor": r.sensorId,
            }
            for r in readings
        ],
        "readingsOmitted": max(0, len(req.readings) - len(readings)),
        "previousAssessments": [p.model_dump(mode="json") for p in req.previousAssessments[-10:]],
    }
    return (
        "Assess the current risk for this shipment. Input data (JSON):\n"
        + json.dumps(payload, separators=(",", ":"), default=str)
    )
