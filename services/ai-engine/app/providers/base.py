from __future__ import annotations

from abc import ABC, abstractmethod


class ProviderError(Exception):
    """Any failure to obtain a usable completion from the LLM provider."""


class LLMProvider(ABC):
    """Minimal provider contract: return raw JSON text conforming to `schema`.

    Providers never see private keys or blockchain clients; they only produce text that the
    engine then validates and constrains with deterministic guardrails.
    """

    name: str = "unknown"
    model: str | None = None

    @property
    def available(self) -> bool:
        return True

    @abstractmethod
    async def complete_json(self, system: str, user: str, schema: dict) -> str: ...
