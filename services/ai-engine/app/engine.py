"""Risk engine: deterministic features + rules, optional LLM analysis, validation, guardrails."""

from __future__ import annotations

import json
import logging
import re
import time
from datetime import datetime, timezone

from pydantic import ValidationError

from .deterministic import evaluate_rules, fallback_assessment
from .features import compute_features
from .prompt import SYSTEM_PROMPT, build_user_message
from .providers import LLMProvider, ProviderError
from .schemas import (
    LEVEL_RANK,
    RISK_ASSESSMENT_JSON_SCHEMA,
    SCORE_BANDS,
    AssessmentRequest,
    AssessmentResponse,
    RiskAssessment,
    TrendFeatures,
)

log = logging.getLogger("coldchain.ai")

_TEMP_MENTION = re.compile(r"(-?\d+(?:\.\d+)?)\s*°\s*C")
GROUNDING_TOLERANCE_C = 0.06


class RiskEngine:
    def __init__(self, provider: LLMProvider) -> None:
        self.provider = provider

    async def assess(self, req: AssessmentRequest) -> AssessmentResponse:
        started = time.perf_counter()
        features = compute_features(req)
        det = evaluate_rules(req, features)

        ai_proposal: RiskAssessment | None = None
        fallback_reason: str | None = None
        grounding: list[str] = []
        guardrails: list[str] = []

        if not self.provider.available:
            fallback_reason = f"LLM provider '{self.provider.name}' not configured"
        else:
            try:
                raw = await self.provider.complete_json(
                    SYSTEM_PROMPT, build_user_message(req, features, det), RISK_ASSESSMENT_JSON_SCHEMA
                )
                ai_proposal = parse_ai_output(raw)
            except ProviderError as e:
                fallback_reason = f"LLM unavailable: {e}"
            except (ValueError, ValidationError) as e:
                fallback_reason = f"LLM output failed schema validation: {_short(e)}"

        if ai_proposal is not None:
            final, guardrails = apply_guardrails(req, ai_proposal, det.riskLevel, det.riskScore)
            grounding = check_grounding(ai_proposal, req, features)
            source = "AI"
        else:
            log.warning("deterministic fallback for %s: %s", req.shipment.shipmentId, fallback_reason)
            final = fallback_assessment(req, det)
            source = "DETERMINISTIC_FALLBACK"

        model = getattr(self.provider, "served_model", None) or self.provider.model
        return AssessmentResponse(
            shipmentId=req.shipment.shipmentId,
            assessment=final,
            source=source,
            provider=self.provider.name,
            model=model if source == "AI" else None,
            deterministic=det,
            aiProposal=ai_proposal,
            guardrailsApplied=guardrails,
            groundingWarnings=grounding,
            fallbackReason=fallback_reason,
            features=features,
            alertThreshold=req.alertThreshold,
            latencyMs=int((time.perf_counter() - started) * 1000),
            assessedAt=datetime.now(timezone.utc),
        )


def parse_ai_output(raw: str) -> RiskAssessment:
    """Strictly parse the model's JSON. No repair, no coercion: invalid output => fallback."""
    text = raw.strip()
    if text.startswith("```"):
        # Tolerate a fenced block only; content inside must still be exact JSON.
        text = re.sub(r"^```(?:json)?\s*|\s*```$", "", text)
    data = json.loads(text)
    if not isinstance(data, dict):
        raise ValueError("top-level JSON must be an object")
    return RiskAssessment.model_validate(data, strict=True)


def apply_guardrails(
    req: AssessmentRequest, ai: RiskAssessment, floor_level: str, floor_score: int
) -> tuple[RiskAssessment, list[str]]:
    applied: list[str] = []
    level, score = ai.riskLevel, ai.riskScore
    reason, action = ai.reason, ai.recommendedAction

    if LEVEL_RANK[level] < LEVEL_RANK[floor_level]:
        applied.append(f"SAFETY_FLOOR: AI level {level} raised to deterministic {floor_level}")
        level = floor_level
        score = max(score, floor_score)
        reason = f"{reason} [Guardrail: deterministic rules require at least {floor_level}.]"

    lo, hi = SCORE_BANDS[level]
    if not lo <= score <= hi:
        clamped = min(max(score, lo), hi)
        applied.append(f"SCORE_BAND: riskScore {score} clamped to {clamped} for {level}")
        score = clamped

    policy_alert = LEVEL_RANK[level] >= LEVEL_RANK[req.alertThreshold]
    if policy_alert != ai.requiresOnChainAlert:
        applied.append(
            f"ALERT_POLICY: requiresOnChainAlert set to {policy_alert} "
            f"(threshold {req.alertThreshold}, AI suggested {ai.requiresOnChainAlert})"
        )

    final = RiskAssessment(
        riskLevel=level,
        riskScore=score,
        reason=reason[:1500],
        recommendedAction=action,
        requiresOnChainAlert=policy_alert,
    )
    return final, applied


def check_grounding(ai: RiskAssessment, req: AssessmentRequest, f: TrendFeatures) -> list[str]:
    """Flag any °C figure in the AI text that does not match an input value or computed feature."""
    known: set[float] = {r.temperature for r in req.readings}
    s = req.shipment
    known |= {s.minTemp, s.maxTemp, f.meanTemp, f.minObservedTemp, f.maxObservedTemp, f.currentTemp,
              f.peakDeviationC, abs(f.distanceToUpperC), abs(f.distanceToLowerC), f.warningMarginC,
              abs(f.slopeCPerHour), s.maxTemp - s.minTemp}
    # Derived differences (e.g. "rose 4.7°C", "1.2°C above the limit") are legitimate.
    recent = [r.temperature for r in req.readings[-48:]] + [s.minTemp, s.maxTemp]
    known |= {round(abs(a - b), 2) for i, a in enumerate(recent) for b in recent[i + 1:]}
    warnings: list[str] = []
    for text in (ai.reason, ai.recommendedAction):
        for m in _TEMP_MENTION.finditer(text):
            v = float(m.group(1))
            if not any(abs(abs(v) - abs(k)) <= GROUNDING_TOLERANCE_C for k in known):
                warnings.append(f"Unverified temperature figure in AI text: {m.group(0)}")
    return warnings


def _short(e: Exception) -> str:
    s = str(e).replace("\n", " ")
    return s[:200]
