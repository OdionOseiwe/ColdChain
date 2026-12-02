"""Deterministic feature extraction from raw sensor history.

These numbers are computed from the supplied readings only; they are passed to the LLM as
context and are also what the deterministic rules use. The LLM never supplies readings.
"""

from __future__ import annotations

from .schemas import AssessmentRequest, Reading, TrendFeatures

SLOPE_WINDOW = 12  # readings used for the trend line
STABLE_SLOPE_C_PER_HOUR = 0.3
PROJECTION_HORIZON_MIN = 24 * 60


def _minutes(a: Reading, b: Reading) -> float:
    return max(0.0, (b.timestamp - a.timestamp).total_seconds() / 60.0)


def _slope_per_hour(readings: list[Reading]) -> float:
    """Least-squares slope of temperature vs time, in °C per hour."""
    if len(readings) < 2:
        return 0.0
    t0 = readings[0].timestamp
    xs = [(r.timestamp - t0).total_seconds() / 3600.0 for r in readings]
    ys = [r.temperature for r in readings]
    n = len(xs)
    mx, my = sum(xs) / n, sum(ys) / n
    den = sum((x - mx) ** 2 for x in xs)
    if den == 0:
        return 0.0
    return sum((x - mx) * (y - my) for x, y in zip(xs, ys)) / den


def compute_features(req: AssessmentRequest) -> TrendFeatures:
    s = req.shipment
    rs = req.readings
    cur = rs[-1]

    def out(r: Reading) -> bool:
        return r.temperature < s.minTemp or r.temperature > s.maxTemp

    # Cumulative excursion: an interval [r_i, r_{i+1}] counts as out-of-range when r_i is out.
    cumulative = sum(_minutes(rs[i], rs[i + 1]) for i in range(len(rs) - 1) if out(rs[i]))

    # Current (contiguous) excursion duration, measured up to the latest reading.
    current_excursion = 0.0
    if out(cur):
        start = len(rs) - 1
        while start > 0 and out(rs[start - 1]):
            start -= 1
        current_excursion = _minutes(rs[start], cur)

    window = rs[-SLOPE_WINDOW:]
    slope = _slope_per_hour(window)
    if slope > STABLE_SLOPE_C_PER_HOUR:
        direction = "RISING"
    elif slope < -STABLE_SLOPE_C_PER_HOUR:
        direction = "FALLING"
    else:
        direction = "STABLE"

    rising = 0
    for i in range(len(rs) - 1, 0, -1):
        if rs[i].temperature > rs[i - 1].temperature:
            rising += 1
        else:
            break

    temps = [r.temperature for r in rs]
    peak_dev = max(
        [max(0.0, t - s.maxTemp) for t in temps] + [max(0.0, s.minTemp - t) for t in temps]
    )

    projected: float | None = None
    if not out(cur):
        if slope > 1e-6:
            projected = (s.maxTemp - cur.temperature) / slope * 60.0
        elif slope < -1e-6:
            projected = (cur.temperature - s.minTemp) / -slope * 60.0
        if projected is not None and projected > PROJECTION_HORIZON_MIN:
            projected = None

    budget = s.maxExcursionMinutes
    budget_pct = 100.0 if budget == 0 and cumulative > 0 else (cumulative / budget * 100.0 if budget else 0.0)

    return TrendFeatures(
        currentTemp=round(cur.temperature, 2),
        currentHumidity=round(cur.humidity, 2),
        readingCount=len(rs),
        windowMinutes=round(_minutes(rs[0], cur), 2),
        meanTemp=round(sum(temps) / len(temps), 2),
        minObservedTemp=round(min(temps), 2),
        maxObservedTemp=round(max(temps), 2),
        slopeCPerHour=round(slope, 3),
        trendDirection=direction,
        consecutiveRising=rising,
        outOfRangeCount=sum(1 for r in rs if out(r)),
        currentlyOutOfRange=out(cur),
        currentExcursionMinutes=round(current_excursion, 2),
        cumulativeExcursionMinutes=round(cumulative, 2),
        excursionBudgetUsedPct=round(min(budget_pct, 999.0), 1),
        peakDeviationC=round(peak_dev, 2),
        distanceToUpperC=round(s.maxTemp - cur.temperature, 2),
        distanceToLowerC=round(cur.temperature - s.minTemp, 2),
        projectedBreachMinutes=round(projected, 1) if projected is not None else None,
        humidityOutOfRange=not (s.minHumidity <= cur.humidity <= s.maxHumidity),
        warningMarginC=s.margin,
    )
