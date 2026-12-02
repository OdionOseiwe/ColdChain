"""Strict request/response schemas for the ColdChain AI risk engine.

Everything that crosses a trust boundary (HTTP input, LLM output) is validated here.
"""

from __future__ import annotations

from datetime import datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

RiskLevel = Literal["NORMAL", "WARNING", "CRITICAL"]
AssessmentSource = Literal["AI", "DETERMINISTIC_FALLBACK"]
ShipmentType = Literal[
    "VACCINE",
    "PHARMACEUTICAL",
    "FOOD",
    "AGRICULTURE",
    "LAB_SAMPLE",
    "MEDICAL_SUPPLY",
    "OTHER",
]

LEVEL_RANK: dict[str, int] = {"NORMAL": 0, "WARNING": 1, "CRITICAL": 2}

# Score bands keep riskScore consistent with riskLevel after guardrails are applied.
SCORE_BANDS: dict[str, tuple[int, int]] = {
    "NORMAL": (0, 39),
    "WARNING": (40, 69),
    "CRITICAL": (70, 100),
}

DISCLAIMER = (
    "Decision-support output for a hackathon demonstration using simulated data. "
    "Not a certified medical, pharmaceutical or regulatory safety system."
)


class _Strict(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)


class Reading(_Strict):
    temperature: float = Field(ge=-100, le=100, description="Degrees Celsius")
    humidity: float = Field(ge=0, le=100, description="Relative humidity %")
    timestamp: datetime
    sensorId: str = Field(min_length=1, max_length=64)


class ShipmentContext(_Strict):
    shipmentId: str = Field(min_length=1, max_length=128)
    name: str = Field(min_length=1, max_length=200)
    shipmentType: ShipmentType = "OTHER"
    minTemp: float = Field(ge=-100, le=100)
    maxTemp: float = Field(ge=-100, le=100)
    minHumidity: float = Field(default=0, ge=0, le=100)
    maxHumidity: float = Field(default=100, ge=0, le=100)
    # Cumulative minutes outside [minTemp, maxTemp] tolerated before the excursion budget is spent.
    maxExcursionMinutes: float = Field(default=30, ge=0, le=10_080)
    # Distance (°C) from a limit at which readings are flagged WARNING. None => 10% of range, min 0.5 °C.
    warningMarginC: float | None = Field(default=None, gt=0, le=50)

    @model_validator(mode="after")
    def _ranges(self) -> "ShipmentContext":
        if self.minTemp >= self.maxTemp:
            raise ValueError("minTemp must be lower than maxTemp")
        if self.minHumidity >= self.maxHumidity:
            raise ValueError("minHumidity must be lower than maxHumidity")
        return self

    @property
    def margin(self) -> float:
        if self.warningMarginC is not None:
            return self.warningMarginC
        return max(0.5, round((self.maxTemp - self.minTemp) * 0.1, 2))


class PreviousAssessment(_Strict):
    riskLevel: RiskLevel
    riskScore: int = Field(ge=0, le=100)
    timestamp: datetime
    source: AssessmentSource | None = None


class AssessmentRequest(_Strict):
    shipment: ShipmentContext
    readings: list[Reading] = Field(min_length=1, max_length=500)
    previousAssessments: list[PreviousAssessment] = Field(default_factory=list, max_length=20)
    # Lowest final level that should be submitted on-chain. Policy, not an AI decision.
    alertThreshold: Literal["WARNING", "CRITICAL"] = "CRITICAL"

    @field_validator("readings")
    @classmethod
    def _sorted(cls, v: list[Reading]) -> list[Reading]:
        return sorted(v, key=lambda r: r.timestamp)


class RiskAssessment(BaseModel):
    """The exact JSON contract the LLM must return. Unknown fields are rejected."""

    model_config = ConfigDict(extra="forbid", strict=True, str_strip_whitespace=True)

    riskLevel: RiskLevel
    riskScore: int = Field(ge=0, le=100)
    reason: str = Field(min_length=1, max_length=1500)
    recommendedAction: str = Field(min_length=1, max_length=800)
    requiresOnChainAlert: bool


# JSON Schema handed to the LLM provider for constrained decoding. Numeric bounds are enforced
# afterwards by Pydantic so the schema only uses broadly supported keywords.
RISK_ASSESSMENT_JSON_SCHEMA: dict = {
    "type": "object",
    "properties": {
        "riskLevel": {"type": "string", "enum": ["NORMAL", "WARNING", "CRITICAL"]},
        "riskScore": {"type": "integer"},
        "reason": {"type": "string"},
        "recommendedAction": {"type": "string"},
        "requiresOnChainAlert": {"type": "boolean"},
    },
    "required": ["riskLevel", "riskScore", "reason", "recommendedAction", "requiresOnChainAlert"],
    "additionalProperties": False,
}


class TrendFeatures(BaseModel):
    currentTemp: float
    currentHumidity: float
    readingCount: int
    windowMinutes: float
    meanTemp: float
    minObservedTemp: float
    maxObservedTemp: float
    slopeCPerHour: float
    trendDirection: Literal["RISING", "FALLING", "STABLE"]
    consecutiveRising: int
    outOfRangeCount: int
    currentlyOutOfRange: bool
    currentExcursionMinutes: float
    cumulativeExcursionMinutes: float
    excursionBudgetUsedPct: float
    peakDeviationC: float
    distanceToUpperC: float
    distanceToLowerC: float
    projectedBreachMinutes: float | None
    humidityOutOfRange: bool
    warningMarginC: float


class DeterministicResult(BaseModel):
    riskLevel: RiskLevel
    riskScore: int
    triggeredRules: list[str]
    summary: str


class AssessmentResponse(BaseModel):
    shipmentId: str
    assessment: RiskAssessment
    source: AssessmentSource
    provider: str
    model: str | None
    deterministic: DeterministicResult
    aiProposal: RiskAssessment | None
    guardrailsApplied: list[str]
    groundingWarnings: list[str]
    fallbackReason: str | None
    features: TrendFeatures
    alertThreshold: str
    latencyMs: int
    assessedAt: datetime
    disclaimer: str = DISCLAIMER
