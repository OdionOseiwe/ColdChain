from __future__ import annotations

from ..config import Settings
from .anthropic_provider import AnthropicProvider
from .base import LLMProvider, ProviderError
from .openai_compat import OpenAICompatibleProvider


class NoProvider(LLMProvider):
    """LLM disabled: every assessment uses the labelled deterministic fallback."""

    name = "none"
    model = None

    @property
    def available(self) -> bool:
        return False

    async def complete_json(self, system: str, user: str, schema: dict) -> str:
        raise ProviderError("LLM_PROVIDER=none")


def build_provider(settings: Settings) -> LLMProvider:
    if settings.llm_provider == "anthropic":
        return AnthropicProvider(
            api_key=settings.anthropic_api_key,
            model=settings.llm_model,
            timeout=settings.llm_timeout_seconds,
            effort=settings.llm_effort,
            fallbacks=settings.anthropic_fallbacks,
        )
    if settings.llm_provider == "openai":
        return OpenAICompatibleProvider(
            api_key=settings.openai_api_key,
            base_url=settings.openai_base_url,
            model=settings.llm_model,
            timeout=settings.llm_timeout_seconds,
        )
    return NoProvider()


__all__ = ["LLMProvider", "ProviderError", "NoProvider", "build_provider"]
