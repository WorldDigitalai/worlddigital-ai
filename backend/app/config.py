"""Settings, read from environment variables.

Secrets (Cloud Run > worlddigital-ai-api > Variables & Secrets, or GitHub Actions secrets):
  MONGODB_URI, OPENAI_API_KEY, DATAFORSEO_LOGIN, DATAFORSEO_PASSWORD,
  STRIPE_SECRET_KEY, RESEND_API_KEY, TURNSTILE_SECRET (optional), INTERNAL_TOKEN
"""
from __future__ import annotations

import os
import re
from dataclasses import dataclass, field


def _env(name: str, default: str = "") -> str:
    """Read a setting, forgiving how it was pasted: spaces, quotes, `export`, or a whole `NAME=value` line."""
    v = os.environ.get(name, default).strip()
    v = re.sub(r"^(export\s+)?[A-Z][A-Z0-9_]*\s*[=:]\s*", "", v) if re.match(r"^(export\s+)?[A-Z][A-Z0-9_]*\s*[=:]\s*\S", v) else v
    return v.strip().strip("'\"").strip()


@dataclass(frozen=True)
class Settings:
    mongodb_uri: str = field(default_factory=lambda: _env("MONGODB_URI"))
    mongodb_db: str = field(default_factory=lambda: _env("MONGODB_DB", "worlddigital_ai"))

    openai_api_key: str = field(default_factory=lambda: _env("OPENAI_API_KEY"))
    anthropic_api_key: str = field(default_factory=lambda: _env("ANTHROPIC_API_KEY"))  # optional: Claude answer models
    groq_api_key: str = field(default_factory=lambda: _env("GROQ_API_KEY"))            # optional: fast answer models
    cerebras_api_key: str = field(default_factory=lambda: _env("CEREBRAS_API_KEY"))
    huggingface_api_key: str = field(default_factory=lambda: _env("HF_API_KEY"))       # optional: trial models via HF's router (off by default; see docs/rag.md)
    gemini_api_key: str = field(default_factory=lambda: _env("GEMINI_API_KEY"))        # optional: Gemini trial models and web research (off by default; see docs/rag.md)
    anthropic_workspace_id: str = field(default_factory=lambda: _env("ANTHROPIC_WORKSPACE_ID"))
    openai_model: str = field(default_factory=lambda: _env("OPENAI_MODEL", "gpt-5.4-mini"))
    openai_base: str = field(default_factory=lambda: _env("OPENAI_BASE", "https://api.openai.com"))

    dataforseo_login: str = field(default_factory=lambda: _env("DATAFORSEO_LOGIN"))
    dataforseo_password: str = field(default_factory=lambda: _env("DATAFORSEO_PASSWORD"))
    dataforseo_base: str = field(default_factory=lambda: _env("DATAFORSEO_BASE", "https://api.dataforseo.com"))

    stripe_secret_key: str = field(default_factory=lambda: _env("STRIPE_SECRET_KEY"))
    stripe_base: str = field(default_factory=lambda: _env("STRIPE_BASE", "https://api.stripe.com"))
    # Signing secret of the Stripe webhook endpoint https://worlddigital.ai/api/stripe/webhook (whsec_...). Empty = webhook off.
    stripe_webhook_secret: str = field(default_factory=lambda: _env("STRIPE_WEBHOOK_SECRET"))
    stripe_automatic_tax: bool = field(default_factory=lambda: _env("STRIPE_AUTOMATIC_TAX", "true") != "false")
    stripe_tax_behavior: str = field(default_factory=lambda: _env("STRIPE_TAX_BEHAVIOR", "inclusive"))


    resend_api_key: str = field(default_factory=lambda: _env("GH_RESEND_API_KEY") or _env("RESEND_API_KEY"))
    resend_base: str = field(default_factory=lambda: _env("RESEND_BASE", "https://api.resend.com"))
    email_from: str = field(default_factory=lambda: _env("EMAIL_FROM", "WorldDigital.ai <reports@worlddigital.ai>"))
    email_reply_to: str = field(default_factory=lambda: _env("EMAIL_REPLY_TO", "support@worlddigital.ai"))

    turnstile_secret: str = field(default_factory=lambda: _env("TURNSTILE_SECRET"))
    # Shared secret the Cloudflare site worker sends; blocks direct calls that skip the site.
    # TOOLS_API_TOKEN comes from the same GitHub secret the site uses, so the two always match.
    # Free previews each website gets per tool (keywords, content). Our own sites below are unlimited for testing.
    free_per_site: int = field(default_factory=lambda: max(1, int(_env("FREE_PREVIEWS_PER_SITE", "2") or 2)))
    # Our own sites: unlimited free previews for testing.
    test_domains: tuple = field(default_factory=lambda: tuple(
        d.strip().lower() for d in _env("FREE_TEST_DOMAINS", "worlddigital.ai,worlddigital.us").split(",") if d.strip()))
    internal_token: str = field(default_factory=lambda: _env("TOOLS_API_TOKEN") or _env("INTERNAL_TOKEN"))

    public_origin: str = field(default_factory=lambda: _env("PUBLIC_ORIGIN", "https://worlddigital.ai"))
    # Tests only: fetch customer sites through a mock server.
    test_site_base: str = field(default_factory=lambda: _env("TEST_SITE_BASE"))
    chat_daily_limit: int = field(default_factory=lambda: int(_env("CHAT_DAILY_LIMIT", "40") or 40))
    rag_api_daily_limit: int = field(default_factory=lambda: int(_env("RAG_API_DAILY_LIMIT", "30") or 30))
    rag_search_daily_limit: int = field(default_factory=lambda: int(_env("RAG_SEARCH_DAILY_LIMIT", "100") or 100))
    rag_search_daily_total: int = field(default_factory=lambda: int(_env("RAG_SEARCH_DAILY_TOTAL", "5000") or 5000))
    rag_api_daily_total: int = field(default_factory=lambda: int(_env("RAG_API_DAILY_TOTAL", "1000") or 1000))
    # answers prepared ahead while a visitor's search page loads (0 = off): per visitor and in total, per day
    rag_prepare_daily_limit: int = field(default_factory=lambda: int(_env("RAG_PREPARE_DAILY_LIMIT", "40") or 0))
    rag_prepare_daily_total: int = field(default_factory=lambda: int(_env("RAG_PREPARE_DAILY_TOTAL", "800") or 0))
    preview_daily_limit: int = field(default_factory=lambda: int(_env("PREVIEW_DAILY_LIMIT", "6") or 6))
