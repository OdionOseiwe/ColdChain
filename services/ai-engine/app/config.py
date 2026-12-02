from __future__ import annotations

from functools import lru_cache
from typing import Literal

from pydantic import Field
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=("../../.env", ".env"), env_file_encoding="utf-8", extra="ignore")

    # Provider abstraction: "anthropic" | "openai" (any OpenAI-compatible endpoint) | "none".
    llm_provider: Literal["anthropic", "openai", "none"] = Field(default="anthropic", alias="LLM_PROVIDER")
    llm_model: str | None = Field(default=None, alias="LLM_MODEL")
    llm_timeout_seconds: float = Field(default=45.0, alias="LLM_TIMEOUT_SECONDS")
    llm_effort: Literal["low", "medium", "high"] = Field(default="low", alias="LLM_EFFORT")

    anthropic_api_key: str | None = Field(default=None, alias="ANTHROPIC_API_KEY")
    # "default" enables the documented server-side refusal fallback; "off" disables it.
    anthropic_fallbacks: Literal["default", "off"] = Field(default="default", alias="ANTHROPIC_FALLBACKS")

    openai_api_key: str | None = Field(default=None, alias="OPENAI_API_KEY")
    openai_base_url: str = Field(default="https://api.openai.com/v1", alias="OPENAI_BASE_URL")

    # Shared secret the backend must send; empty disables the check (local dev only).
    internal_token: str | None = Field(default=None, alias="AI_ENGINE_TOKEN")


@lru_cache
def get_settings() -> Settings:
    return Settings()
