"""Any OpenAI-compatible chat-completions endpoint (OpenAI, Azure-compatible gateways, local
servers such as vLLM/Ollama). Selected with LLM_PROVIDER=openai."""

from __future__ import annotations

import httpx

from .base import LLMProvider, ProviderError


class OpenAICompatibleProvider(LLMProvider):
    name = "openai"

    def __init__(self, api_key: str | None, base_url: str, model: str | None, timeout: float = 45.0) -> None:
        self.model = model or "gpt-4o-mini"
        self._api_key = api_key
        self._base_url = base_url.rstrip("/")
        self._timeout = timeout

    @property
    def available(self) -> bool:
        return bool(self._api_key)

    async def complete_json(self, system: str, user: str, schema: dict) -> str:
        if not self._api_key:
            raise ProviderError("OPENAI_API_KEY is not configured")
        body = {
            "model": self.model,
            "messages": [{"role": "system", "content": system}, {"role": "user", "content": user}],
            "response_format": {
                "type": "json_schema",
                "json_schema": {"name": "risk_assessment", "schema": schema, "strict": True},
            },
        }
        try:
            async with httpx.AsyncClient(timeout=self._timeout) as client:
                r = await client.post(
                    f"{self._base_url}/chat/completions",
                    headers={"Authorization": f"Bearer {self._api_key}"},
                    json=body,
                )
        except httpx.HTTPError as e:
            raise ProviderError(f"provider unreachable: {type(e).__name__}") from e
        if r.status_code != 200:
            raise ProviderError(f"provider error {r.status_code}")
        try:
            choice = r.json()["choices"][0]
            if choice.get("finish_reason") not in (None, "stop"):
                raise ProviderError(f"unexpected finish_reason {choice.get('finish_reason')}")
            return choice["message"]["content"]
        except (KeyError, IndexError, TypeError, ValueError) as e:
            raise ProviderError("malformed provider response") from e
