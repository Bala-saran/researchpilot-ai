"""Gemini provider using the official Google Gen AI SDK. Imported lazily so AI stays optional."""
from __future__ import annotations


class ProviderError(RuntimeError):
    def __init__(self, code, message):
        super().__init__(message)
        self.code = code


class GeminiProvider:
    def __init__(self, api_key: str, model: str):
        from google import genai
        from google.genai import types
        self.model, self.types = model, types
        self.client = genai.Client(api_key=api_key, http_options=types.HttpOptions(timeout=120_000))

    def generate(self, system: str, prompt: str, schema: dict, max_output_tokens: int):
        """Return (text, input_tokens, output_tokens). Output includes thinking tokens."""
        try:
            response = self.client.models.generate_content(
                model=self.model, contents=prompt,
                config=self.types.GenerateContentConfig(
                    system_instruction=system, response_mime_type="application/json",
                    response_json_schema=schema, max_output_tokens=max_output_tokens))
        except Exception as exc:
            code = getattr(exc, "code", None)
            raise ProviderError(code if isinstance(code, int) else None, type(exc).__name__) from None
        usage = response.usage_metadata
        count = lambda name: int(getattr(usage, name, 0) or 0)
        return (response.text or "", count("prompt_token_count"),
                count("candidates_token_count") + count("thoughts_token_count"))
