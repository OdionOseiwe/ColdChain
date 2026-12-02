"""Deterministic threshold rules.

This is (1) the safety floor that AI output can never go below and (2) the clearly-labelled
fallback used whenever the LLM is unavailable or returns invalid output.
"""

from __future__ import annotations

from .schemas import (
    LEVEL_RANK,
    SCORE_BANDS,
    AssessmentRequest,
    DeterministicResult,
    RiskAssessment,
    TrendFeatures,
)

PROJECTED_BREACH_WARNING_MIN = 60.0


def _clamp(v: float, lo: int, hi: int) -> int:
    return int(max(lo, min(hi, round(v))))


def evaluate_rules(req: AssessmentRequest, f: TrendFeatures) -> DeterministicResult:
    s = req.shipment
    rules: list[str] = []
    level = "NORMAL"

    # ---- CRITICAL rules
    if f.currentlyOutOfRange:
        side = "above maximum" if f.currentTemp > s.maxTemp else "below minimum"
        limit = s.maxTemp if f.currentTemp > s.maxTemp else s.minTemp
        rules.append(f"TEMP_OUT_OF_RANGE: {f.currentTemp}°C is {side} limit {limit}°C")
        level = "CRITICAL"
    if f.cumulativeExcursionMinutes >= s.maxExcursionMinutes and f.cumulativeExcursionMinutes > 0:
        rules.append(
            f"EXCURSION_BUDGET_EXCEEDED: {f.cumulativeExcursionMinutes} min outside range "
            f"(budget {s.maxExcursionMinutes} min)"
        )
        level = "CRITICAL"

    # ---- WARNING rules (only raise, never lower)
    if level != "CRITICAL":
        if f.distanceToUpperC <= f.warningMarginC:
            rules.append(f"NEAR_UPPER_LIMIT: {f.currentTemp}°C within {f.warningMarginC}°C of {s.maxTemp}°C")
            level = "WARNING"
        if f.distanceToLowerC <= f.warningMarginC:
            rules.append(f"NEAR_LOWER_LIMIT: {f.currentTemp}°C within {f.warningMarginC}°C of {s.minTemp}°C")
            level = "WARNING"
        if f.projectedBreachMinutes is not None and f.projectedBreachMinutes <= PROJECTED_BREACH_WARNING_MIN:
            rules.append(
                f"PROJECTED_BREACH: trend {f.slopeCPerHour}°C/h reaches a limit in ~{f.projectedBreachMinutes} min"
            )
            level = "WARNING"
        if f.outOfRangeCount > 0:
            rules.append(
                f"PRIOR_EXCURSION: {f.outOfRangeCount} earlier out-of-range reading(s), "
                f"{f.cumulativeExcursionMinutes} min cumulative"
            )
            level = "WARNING"
    if f.humidityOutOfRange:
        rules.append(
            f"HUMIDITY_OUT_OF_RANGE: {f.currentHumidity}% outside {s.minHumidity}-{s.maxHumidity}%"
        )
        if level == "NORMAL":
            level = "WARNING"

    score = _score(level, req, f)
    summary = "; ".join(rules) if rules else (
        f"All readings within {s.minTemp}-{s.maxTemp}°C; current {f.currentTemp}°C, trend {f.trendDirection}."
    )
    return DeterministicResult(riskLevel=level, riskScore=score, triggeredRules=rules, summary=summary)


def _score(level: str, req: AssessmentRequest, f: TrendFeatures) -> int:
    s = req.shipment
    lo, hi = SCORE_BANDS[level]
    width = s.maxTemp - s.minTemp
    if level == "CRITICAL":
        # Severity grows with how far and how long the excursion is.
        deviation = max(f.peakDeviationC, max(0.0, -f.distanceToUpperC), max(0.0, -f.distanceToLowerC))
        sev = 70 + min(15, deviation / max(width, 0.1) * 30) + min(15, f.excursionBudgetUsedPct / 100 * 15)
        return _clamp(sev, lo, hi)
    if level == "WARNING":
        closeness = 1 - min(f.distanceToUpperC, f.distanceToLowerC) / max(f.warningMarginC, 0.1)
        sev = 45 + max(0.0, closeness) * 15 + (5 if f.trendDirection == "RISING" else 0)
        sev += min(5, f.excursionBudgetUsedPct / 20)
        return _clamp(sev, lo, hi)
    # NORMAL: proximity to the nearest limit, relative to half the range.
    nearest = min(f.distanceToUpperC, f.distanceToLowerC)
    sev = (1 - nearest / max(width / 2, 0.1)) * 35
    return _clamp(sev, lo, hi)


_ACTIONS = {
    "CRITICAL": (
        "Escalate to the logistics/QA operator now: quarantine the shipment pending quality review, "
        "verify cooling equipment and record the excursion for disposition."
    ),
    "WARNING": (
        "Increase monitoring frequency, check refrigeration unit and door seals, and prepare a "
        "contingency (re-icing or transfer) before the limit is reached."
    ),
    "NORMAL": "No action required; continue routine monitoring.",
}


def fallback_assessment(req: AssessmentRequest, det: DeterministicResult) -> RiskAssessment:
    """Clearly-labelled deterministic assessment used when the AI path is unavailable."""
    return RiskAssessment(
        riskLevel=det.riskLevel,
        riskScore=det.riskScore,
        reason=f"[Deterministic threshold rules] {det.summary}",
        recommendedAction=_ACTIONS[det.riskLevel],
        requiresOnChainAlert=LEVEL_RANK[det.riskLevel] >= LEVEL_RANK[req.alertThreshold],
    )
