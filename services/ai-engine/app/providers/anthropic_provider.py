"""Claude via the official Anthropic Python SDK, with JSON-schema structured outputs."""

from __future__ import annotations

import anthropic

from .base import LLMProvider, ProviderError

DEFAULT_MODEL = "claude-opus-5-5"
FALLBACK_BETA = "server-side-fallback-2026-07-01"


class AnthropicProvider(LLMProvider):
    name = "anthropic"

    def __init__(
        self,
        api_key: str | None,
        model: str | None = None,
        timeout: float = 45.0,
        effort: str = "low",
        fallbacks: str = "default",
    ) -> None:
        self.model = model or DEFAULT_MODEL
        self._effort = effort
        self._fallbacks = fallbacks
        self._has_key = bool(api_key)
        self._client = anthropic.AsyncAnthropic(api_key=api_key, timeout=timeout, max_retries=1) if api_key else None

    @property
    def available(self) -> bool:
        return self._client is not None

    async def complete_json(self, system: str, user: str, schema: dict) -> str:
        if self._client is None:
            raise ProviderError("ANTHROPIC_API_KEY is not configured")

        kwargs: dict = dict(
            model=self.model,
            max_tokens=4096,
            system=system,
            messages=[{"role": "user", "content": user}],
            output_config={
                "effort": self._effort,
                "format": {"type": "json_schema", "schema": schema},
            },
        )
        if self._fallbacks == "default":
            kwargs["betas"] = [FALLBACK_BETA]
            kwargs["fallbacks"] = "default"

        try:
            response = await self._client.beta.messages.create(**kwargs)
        except anthropic.AuthenticationError as e:
            raise ProviderError(f"authentication failed: {e.message}") from e
        except anthropic.RateLimitError as e:
            raise ProviderError("rate limited by provider") from e
        except anthropic.BadRequestError as e:
            raise ProviderError(f"bad request: {e.message}") from e
        except anthropic.APIStatusError as e:
            raise ProviderError(f"provider error {e.status_code}") from e
        except anthropic.APIConnectionError as e:
            raise ProviderError("provider unreachable") from e

        if response.stop_reason == "refusal":
            raise ProviderError("model declined the request")
        if response.stop_reason == "max_tokens":
            raise ProviderError("response truncated (max_tokens)")

        text = next((b.text for b in response.content if b.type == "text"), None)
        if not text:
            raise ProviderError("no text block in response")
        # Record the model that actually served the turn (may differ after a fallback).
        self.served_model = getattr(response, "model", self.model)
        return text
