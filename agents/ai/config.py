"""AI settings from environment variables, with defaults from config/ai.json. AI is off unless enabled."""
from __future__ import annotations

import json
import os
from dataclasses import dataclass

from ..common import CODE_ROOT


@dataclass
class Settings:
    enabled: bool
    provider: str
    model: str
    api_key: str
    max_requests_per_run: int
    max_papers_per_run: int
    max_input_tokens: int
    max_output_tokens: int
    max_requests_per_day: int
    full_text: bool
    price: dict
    pause: float
    attempts: int
    warn_fraction: float
    disabled_reason: str = ""

    def __repr__(self):  # never print the key
        return f"Settings(enabled={self.enabled}, provider={self.provider}, model={self.model})"


def load(env=None) -> Settings:
    env = os.environ if env is None else env
    cfg = json.loads((CODE_ROOT / "config/ai.json").read_text(encoding="utf-8"))
    text = lambda name, default="": (env.get(name) or default).strip()

    def number(name):
        raw = text(name)
        return max(0, int(raw)) if raw.isdigit() else cfg["limits"][name]

    model = text("GEMINI_MODEL", cfg["default_model"])
    provider = text("AI_PROVIDER", cfg["default_provider"]).lower()
    key = text("GEMINI_API_KEY")
    reason = ""
    if text("AI_ENABLED").lower() != "true":
        reason = "AI_ENABLED is not 'true'"
    elif provider != "gemini":
        reason = f"Provider '{provider[:30]}' is not implemented"
    elif not key:
        reason = "GEMINI_API_KEY is not set"
    elif model not in cfg["free_tier_models"]:
        reason = f"Model '{model[:60]}' is not in the free-tier list in config/ai.json"
    return Settings(not reason, provider, model, key,
                    number("AI_MAX_REQUESTS_PER_RUN"), number("AI_MAX_PAPERS_PER_RUN"),
                    number("AI_MAX_INPUT_TOKENS"), number("AI_MAX_OUTPUT_TOKENS"), number("AI_MAX_REQUESTS_PER_DAY"),
                    text("AI_FULL_TEXT").lower() == "true", cfg["free_tier_models"].get(model, {}),
                    cfg["seconds_between_requests"], cfg["max_attempts"], cfg["warn_fraction"], reason)
