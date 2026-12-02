"""FastAPI entry point for the ColdChain AI risk engine."""

from __future__ import annotations

import hmac
import logging

from fastapi import Depends, FastAPI, Header, HTTPException, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse

from .config import Settings, get_settings
from .engine import RiskEngine
from .providers import build_provider
from .schemas import DISCLAIMER, AssessmentRequest, AssessmentResponse

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s %(message)s")


def create_app(engine: RiskEngine | None = None, settings: Settings | None = None) -> FastAPI:
    settings = settings or get_settings()
    engine = engine or RiskEngine(build_provider(settings))
    app = FastAPI(title="ColdChain AI Risk Engine", version="1.0.0", description=DISCLAIMER)
    app.state.engine = engine
    app.state.settings = settings

    def require_token(x_internal_token: str | None = Header(default=None)) -> None:
        expected = settings.internal_token
        if expected and not (x_internal_token and hmac.compare_digest(x_internal_token, expected)):
            raise HTTPException(status_code=401, detail="invalid internal token")

    @app.exception_handler(RequestValidationError)
    async def _validation(_: Request, exc: RequestValidationError) -> JSONResponse:
        details = [
            {"loc": list(e.get("loc", ())), "msg": str(e.get("msg", "")), "type": str(e.get("type", ""))}
            for e in exc.errors()
        ]
        return JSONResponse(status_code=422, content={"error": "invalid_request", "details": details})

    @app.get("/health")
    async def health() -> dict:
        p = app.state.engine.provider
        return {
            "status": "ok",
            "provider": p.name,
            "model": p.model,
            "llmAvailable": p.available,
            "mode": "AI" if p.available else "DETERMINISTIC_FALLBACK",
        }

    @app.post("/v1/assess", response_model=AssessmentResponse, dependencies=[Depends(require_token)])
    async def assess(req: AssessmentRequest) -> AssessmentResponse:
        return await app.state.engine.assess(req)

    return app


app = create_app()
