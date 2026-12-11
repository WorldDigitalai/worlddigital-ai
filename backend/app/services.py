"""Clients for OpenAI, DataForSEO, Stripe, Resend and reading customer websites."""
from __future__ import annotations

import base64
import ipaddress
import json
import re
import time
from urllib.parse import urlencode, urlparse

import httpx

from .config import Settings


class ApiError(Exception):
    """An error with a message that is safe to show the customer."""

    def __init__(self, detail: str, status: int = 500, public: str | None = None):
        super().__init__(detail)
        self.status = status
        self.public = public or "Something went wrong. Please try again."


def _json(res: httpx.Response, service: str):
    if res.status_code >= 400:
        raise ApiError(f"{service} {res.status_code}: {res.text[:300]}", 502)
    try:
        return res.json()
    except ValueError as e:
        raise ApiError(f"{service} returned non-JSON", 502) from e


# ── OpenAI ──────────────────────────────────────────────────────────────────

_MODELS = ["gpt-5.4-mini", "gpt-5.5", "gpt-6-luna", "gpt-5.4", "gpt-5.2"]
_working_model: list[str] = []  # remembered after the first model the project is allowed to use

# AI usage: every OpenAI call reports (feature, model, input tokens, output tokens, fallback) here.
# main.py points it at MongoDB (daily counters shown on the admin knowledge-base page). Never raises.
_usage_sink = None


def set_usage_sink(fn) -> None:
    global _usage_sink
    _usage_sink = fn


def record_usage(feature: str, model: str, usage: dict | None = None, *, fallback: bool = False, units: int = 0) -> None:
    if not _usage_sink:
        return
    try:
        u = usage or {}
        _usage_sink(feature=feature, model=model, tokens_in=int(u.get("prompt_tokens") or u.get("input_tokens") or 0),
                    tokens_out=int(u.get("completion_tokens") or u.get("output_tokens") or 0), fallback=fallback, units=units)
    except Exception:  # noqa: BLE001  usage tracking must never break a request
        pass


def _caller() -> str:
    import sys
    f = sys._getframe(2)
    return f"{f.f_globals.get('__name__', '').rsplit('.', 1)[-1]}.{f.f_code.co_name}"


# One shared HTTP client: connections to OpenAI and the site worker stay open between calls, which saves a new
# secure handshake (about 0.1-0.2 s) on every embedding, answer and rerank. Thread-safe.
http = httpx.Client(timeout=60, limits=httpx.Limits(max_connections=40, max_keepalive_connections=20, keepalive_expiry=300))

_effort_refused: set[tuple[str, str]] = set()   # (model, effort) pairs OpenAI rejected: not sent again


def openai_stream(s: Settings, *, system: str, user: str, max_tokens: int = 500, temperature: float = 0.2,
                  timeout: float = 60, effort: str | None = "none", feature: str | None = None, model: str | None = None,
                  tier: str | None = None):
    """Yields the model's text as it is written (chat completions with stream=True), so callers can show the first
    words in well under a second. Reasoning models get reasoning_effort (default "none": answer straight away);
    a model that does not take it is asked again without."""
    feature = feature or _caller()
    if not s.openai_api_key:
        raise ApiError("OPENAI_API_KEY missing", 503, "The generator is being set up. Please try again later.")
    model = model or (_working_model or [s.openai_model])[0]
    reasoning = model.startswith(("gpt-5", "o1", "o3", "o4"))
    body = {"model": model, "stream": True, "stream_options": {"include_usage": True}, **({"service_tier": tier} if tier else {}),
            "messages": [{"role": "system", "content": system}, {"role": "user", "content": user}]}
    if reasoning:
        body["max_completion_tokens"] = max_tokens * 4
        if effort and (model, effort) not in _effort_refused:
            body["reasoning_effort"] = effort
    else:
        body.update(max_tokens=max_tokens, temperature=temperature)
    headers = {"Authorization": f"Bearer {s.openai_api_key}"}
    for _ in range(3):
        with http.stream("POST", f"{s.openai_base}/v1/chat/completions", headers=headers, json=body, timeout=timeout) as r:
            if r.status_code == 400:
                r.read()
                if "reasoning_effort" in r.text and "reasoning_effort" in body:
                    _effort_refused.add((model, body.pop("reasoning_effort")))  # this model does not take this value
                    print(f"openai {model}: reasoning_effort refused: {r.text[:200]}", flush=True)
                    continue
            if r.status_code >= 400:
                r.read()
                _json(r, "OpenAI")  # raises with the error
            usage = None
            for line in r.iter_lines():
                if not line.startswith("data: "):
                    continue
                data = line[6:].strip()
                if data == "[DONE]":
                    break
                try:
                    ev = json.loads(data)
                except ValueError:
                    continue
                usage = ev.get("usage") or usage
                for ch in ev.get("choices") or []:
                    piece = (ch.get("delta") or {}).get("content")
                    if piece:
                        yield piece
            record_usage(feature, model, usage, fallback=model != s.openai_model)
            return
    raise ApiError("OpenAI stream failed", 502)


FAST_PROVIDERS = {"groq": ("https://api.groq.com/openai/v1", "groq_api_key"), "cerebras": ("https://api.cerebras.ai/v1", "cerebras_api_key"),
                  # Hugging Face's own router (not a single inference back end): it picks a serving provider for
                  # whichever model id is given, or a specific one if the id ends ":<provider>" (e.g. ":featherless-ai").
                  # Off by default (see rag.py SWITCH_DEFAULTS) until HF_API_KEY is set and the admin page turns it on.
                  "huggingface": ("https://router.huggingface.co/v1", "huggingface_api_key"),
                  # Google Gemini through its OpenAI-compatible endpoint (Google AI Studio key, GEMINI_API_KEY). Off by
                  # default like the two above: trials only until the admin page turns the "gemini" switch on.
                  "gemini": ("https://generativelanguage.googleapis.com/v1beta/openai", "gemini_api_key")}
GEMINI_THINK_ROOM = 1024   # Gemini counts its (short, "minimal") thinking against the token limit: room for it


def fast_stream(s: Settings, *, system: str, user: str, model: str, max_tokens: int = 500, key: str | None = None,
                timeout=60, feature: str | None = None, retries: int = 0, on_usage=None):
    """Yields answer text from a fast-inference provider with an OpenAI-style API. `model` is "groq:<model id>",
    "cerebras:<model id>", "huggingface:<model id>" (the model id may itself end ":<provider>" for HF's router) or
    "gemini:<model id>". Reasoning is kept as low as the model allows and never shown: gpt-oss models cannot switch it
    off (effort "low", with room for it in the token limit); qwen models run with reasoning off; Gemini 3 and 4 always
    think a little ("minimal", or "low" for Gemini 4, with room for it) and keep Google's default temperature, as
    Google advises for Gemini 3. A model that refuses the reasoning setting is asked again without it."""
    feature = feature or _caller()
    provider, _, mid = model.partition(":")
    if provider not in FAST_PROVIDERS or not mid:
        raise ApiError(f"unknown fast model {model}", 400, "That model is not available.")
    base, attr = FAST_PROVIDERS[provider]
    key = (key or getattr(s, attr, "") or "").strip()
    if not key:
        raise ApiError(f"{provider} key missing", 503, "That model is not set up yet.")
    oss = "gpt-oss" in mid
    msgs = [{"role": "system", "content": system}, {"role": "user", "content": user}]
    if provider == "gemini":
        effort = "low" if mid.startswith("gemini-4") else "none" if mid.startswith("gemini-2") else "minimal"
        body = {"model": mid, "stream": True, "stream_options": {"include_usage": True}, "max_tokens": max_tokens + GEMINI_THINK_ROOM,
                "reasoning_effort": effort, "messages": msgs}
    else:
        body = {"model": mid, "stream": True, "temperature": 0, "max_completion_tokens": max_tokens + (500 if oss else 0),
                "reasoning_effort": "low" if oss else "none", "messages": msgs}
    if oss and provider == "groq":
        body["include_reasoning"] = False
    usage = {}
    for attempt in range(retries + 2):   # one extra try for a model that refuses the reasoning setting
        with http.stream("POST", base + "/chat/completions", headers={"Authorization": f"Bearer {key}"}, json=body, timeout=timeout) as r:
            if r.status_code == 429 and attempt < retries:   # over the per-minute allowance: wait as told (a few seconds) and try again
                r.read()
                try:
                    wait = float(r.headers.get("retry-after") or 2)
                except ValueError:
                    wait = 2.0
                time.sleep(min(max(wait, 0.5), 12))
                continue
            if r.status_code == 400 and "reasoning_effort" in body:
                r.read()
                if "reasoning" in r.text.lower():
                    print(f"{provider} {mid}: reasoning_effort refused, asking again without it: {r.text[:200]}", flush=True)
                    body.pop("reasoning_effort")
                    continue
            if r.status_code >= 400:
                r.read()
                raise ApiError(f"{provider} {r.status_code}: {r.text[:200]}", 502, "The answer model is busy. Please try again.")
            yield from _fast_lines(r, usage)
        break
    else:
        raise ApiError(f"{provider} gave no answer", 502, "The answer model is busy. Please try again.")
    if on_usage:   # spend tracking (a missing usage report is estimated from the text, never counted as free)
        try:
            on_usage(model, usage or {"prompt_tokens": (len(system) + len(user)) // 3, "completion_tokens": max_tokens})
        except Exception:  # noqa: BLE001
            pass
    record_usage(feature, model, usage)


GEMINI_NATIVE = "https://generativelanguage.googleapis.com/v1beta"
# Grounding with Google Search on Gemini 3 and newer: 5,000 searches a month free, then $14 per 1,000 (Google's price
# page, 2026-12-11). Every search is counted at the paid rate, so the spend total never reads low.
SEARCH_USD = 0.014


def gemini_grounded(s: Settings, *, question: str, system: str, model: str, key: str | None = None, timeout: float = 90,
                    max_tokens: int = 8192, feature: str | None = None) -> dict:
    """One Gemini answer grounded in Google Search (native generateContent with the google_search tool). Returns the
    text with [n] markers placed from groundingSupports (web pages numbered in order of first use, one number per
    page), the sources, the search queries, Google's search-suggestions HTML (searchEntryPoint, which Google requires
    to be shown with grounded results) and token usage (thinking and search-result tokens included)."""
    feature = feature or _caller()
    key = (key or getattr(s, "gemini_api_key", "") or "").strip()
    if not key:
        raise ApiError("GEMINI_API_KEY missing", 503, "Web research is not set up yet: add the GEMINI_API_KEY secret.")
    gen = {"maxOutputTokens": max_tokens, "thinkingConfig": {"thinkingLevel": "low"}}   # thinking counts against maxOutputTokens
    body = {"systemInstruction": {"parts": [{"text": system}]}, "contents": [{"role": "user", "parts": [{"text": question}]}],
            "tools": [{"google_search": {}}], "generationConfig": gen}
    for _ in range(2):
        r = http.post(f"{GEMINI_NATIVE}/models/{model}:generateContent", headers={"x-goog-api-key": key}, json=body, timeout=timeout)
        if r.status_code == 400 and "thinking" in r.text.lower() and "thinkingConfig" in gen:
            gen.pop("thinkingConfig")   # a model without thinking levels: ask again with its default
            print(f"gemini {model}: thinking level refused, asking again without it", flush=True)
            continue
        break
    if r.status_code >= 400:
        raise ApiError(f"gemini {r.status_code}: {r.text[:200]}", 502, "Web research failed. Please try again.")
    d = r.json()
    cand = (d.get("candidates") or [{}])[0]
    text = "".join(p.get("text", "") for p in (cand.get("content") or {}).get("parts") or [] if not p.get("thought"))
    gm = cand.get("groundingMetadata") or {}
    pages = [c.get("web") or {} for c in gm.get("groundingChunks") or []]
    text, sources = place_web_citations(text, gm.get("groundingSupports") or [], pages)
    um = d.get("usageMetadata") or {}
    usage = {"prompt_tokens": int(um.get("promptTokenCount") or 0) + int(um.get("toolUsePromptTokenCount") or 0),
             "completion_tokens": int(um.get("candidatesTokenCount") or 0) + int(um.get("thoughtsTokenCount") or 0)}
    record_usage(feature, "gemini:" + model, usage)
    return {"text": text.strip(), "sources": sources, "queries": [str(q)[:200] for q in gm.get("webSearchQueries") or []][:10],
            "entry_html": str((gm.get("searchEntryPoint") or {}).get("renderedContent") or "")[:30000],
            "usage": usage, "finish": cand.get("finishReason")}


def place_web_citations(text: str, supports: list, pages: list) -> tuple[str, list[dict]]:
    """[n] markers after each grounded sentence (before its full stop), pages numbered in order of first use.
    Google gives segment offsets in UTF-8 bytes; the segment's own text is matched first, the offsets are the fallback.
    Only https links are kept."""
    raw = text.encode("utf-8")
    char_at = lambda b: len(raw[:max(0, int(b or 0))].decode("utf-8", "ignore"))  # noqa: E731
    marks: list[tuple[int, list[str]]] = []
    for sp in supports:
        seg = sp.get("segment") or {}
        urls = [str(pages[i].get("uri") or "") for i in sp.get("groundingChunkIndices") or []
                if isinstance(i, int) and 0 <= i < len(pages)]
        urls = [u for u in dict.fromkeys(urls) if u.startswith("https://")]
        if not urls:
            continue
        st = str(seg.get("text") or "")
        pos = text.find(st, max(0, char_at(seg.get("startIndex")) - 40)) if st else -1
        if pos < 0 and st:
            pos = text.find(st)
        end = pos + len(st) if pos >= 0 else char_at(seg.get("endIndex"))
        marks.append((min(end, len(text)), urls))
    marks.sort(key=lambda m: m[0])
    order: dict[str, int] = {}
    title = {str(p.get("uri") or ""): str(p.get("title") or "") for p in pages}
    placed: dict[int, list[int]] = {}   # one marker group per position: two supports ending together share it
    for end, urls in marks:
        nums = placed.setdefault(end, [])
        for u in urls:
            n = order.setdefault(u, len(order) + 1)
            if n not in nums:
                nums.append(n)
    for end, nums in sorted(placed.items(), reverse=True):
        tag = "".join(f"[{n}]" for n in nums)
        at = end - 1 if end > 0 and text[end - 1] in ".!?;:," else end
        text = text[:at].rstrip() + " " + tag + text[at:]
    return text, [{"n": n, "title": title.get(u) or u.split("/")[2], "url": u} for u, n in order.items()]


def _fast_lines(r, usage: dict):
    for line in r.iter_lines():
        if not line.startswith("data:") or line[5:].strip() == "[DONE]":
            continue
        try:
            ev = json.loads(line[5:].strip())
        except ValueError:
            continue
        u = ev.get("usage") or (ev.get("x_groq") or {}).get("usage")
        if u:
            t_in, t_out = int(u.get("prompt_tokens") or 0), int(u.get("completion_tokens") or 0)
            # thinking tokens are billed as output: count them even where a provider leaves them out of completion_tokens
            usage.update(prompt_tokens=t_in, completion_tokens=max(t_out, int(u.get("total_tokens") or 0) - t_in))
        for ch in ev.get("choices") or []:
            piece = (ch.get("delta") or {}).get("content")
            if piece:
                yield piece


def claude_stream(s: Settings, *, system: str, user: str, model: str, max_tokens: int = 500, key: str | None = None,
                  timeout: float = 60, feature: str | None = None, on_usage=None):
    """Yields answer text from a Claude model (Anthropic Messages API, streamed). `key` is an API key from Claude Console
    (ANTHROPIC_API_KEY) or a short-lived access token (sk-ant-oat...), which is sent as a bearer token."""
    feature = feature or _caller()
    key = (key or s.anthropic_api_key or "").strip()
    if not key:
        raise ApiError("ANTHROPIC_API_KEY missing", 503, "The Claude model is not set up yet.")
    key, _, workspace = key.partition("|")   # "key|wrkspc_..." for keys that are not tied to one workspace
    workspace = workspace or s.anthropic_workspace_id
    auth = {"Authorization": f"Bearer {key}"} if key.startswith("sk-ant-oat") else {"x-api-key": key}
    if workspace:
        auth["anthropic-workspace-id"] = workspace
    # thinking off: these are short grounded answers, and thinking tokens count toward max_tokens (an answer could come back empty)
    body = {"model": model, "max_tokens": max_tokens, "stream": True, "system": system, "thinking": {"type": "disabled"},
            "messages": [{"role": "user", "content": user}]}
    usage = {}
    with http.stream("POST", "https://api.anthropic.com/v1/messages", headers={**auth, "anthropic-version": "2023-06-01"},
                     json=body, timeout=timeout) as r:
        if r.status_code >= 400:
            r.read()
            raise ApiError(f"claude {r.status_code}: {r.text[:200]}", 502, "The answer model is busy. Please try again.")
        for line in r.iter_lines():
            if not line.startswith("data:"):
                continue
            try:
                ev = json.loads(line[5:].strip())
            except ValueError:
                continue
            t = ev.get("type")
            if t == "message_start":
                usage["prompt_tokens"] = ((ev.get("message") or {}).get("usage") or {}).get("input_tokens", 0)
            elif t == "message_delta":
                usage["completion_tokens"] = (ev.get("usage") or {}).get("output_tokens", 0)
            elif t == "content_block_delta" and (ev.get("delta") or {}).get("type") == "text_delta":
                yield ev["delta"].get("text") or ""
            elif t == "error":
                raise ApiError(f"claude stream: {str(ev.get('error'))[:200]}", 502, "The answer model is busy. Please try again.")
    record_usage(feature, model, usage)
    if on_usage:   # spend tracking for the admin spending cap (a missing usage report is estimated, never counted as free)
        on_usage(model, usage if usage.get("prompt_tokens") else {"prompt_tokens": (len(system) + len(user)) // 3, "completion_tokens": max_tokens})


def openai_json(s: Settings, *, system: str, user: str, max_tokens: int = 2500, temperature: float = 0.4,
                timeout: float = 90, effort: str | None = None, feature: str | None = None) -> dict:
    feature = feature or _caller()
    if not s.openai_api_key:
        raise ApiError("OPENAI_API_KEY missing", 503, "The generator is being set up. Please try again later.")
    candidates = _working_model or [s.openai_model] + [m for m in _MODELS if m != s.openai_model]
    last = None
    for model in candidates:
        reasoning = model.startswith(("gpt-5", "o1", "o3", "o4"))
        body = {"model": model, "response_format": {"type": "json_object"},
                "messages": [{"role": "system", "content": system}, {"role": "user", "content": user}]}
        if reasoning:
            body["max_completion_tokens"] = max_tokens * 4  # room for reasoning tokens
            if effort and (model, effort) not in _effort_refused:
                body["reasoning_effort"] = effort
        else:
            body.update(max_tokens=max_tokens, temperature=temperature)
        res = http.post(f"{s.openai_base}/v1/chat/completions", headers={"Authorization": f"Bearer {s.openai_api_key}"},
                         json=body, timeout=timeout)
        if res.status_code == 400 and "reasoning_effort" in res.text and "reasoning_effort" in body:
            _effort_refused.add((model, body.pop("reasoning_effort")))  # this model does not take it; ask again without
            res = http.post(f"{s.openai_base}/v1/chat/completions", headers={"Authorization": f"Bearer {s.openai_api_key}"},
                             json=body, timeout=timeout)
        if res.status_code in (403, 404) and "model" in res.text:
            last = res
            print(f"openai model {model} refused: {res.status_code} {res.text[:200]}", flush=True)
            continue  # this project can't use this model; try the next
        data = _json(res, "OpenAI")
        if not _working_model:
            _working_model.append(model)
            print(f"openai model in use: {model}")
        # a model other than the configured one is a fallback: counted, so a pricier model never runs unnoticed
        record_usage(feature, model, data.get("usage"), fallback=model != s.openai_model)
        content = ((data.get("choices") or [{}])[0].get("message") or {}).get("content") or "{}"
        try:
            return json.loads(content)
        except ValueError as e:
            raise ApiError("OpenAI returned invalid JSON", 502) from e
    _json(last, "OpenAI")  # raises with the last error
    raise ApiError("no OpenAI model available", 502)


# ── DataForSEO (Google Ads keyword data) ───────────────────────────────────

def _dfs(s: Settings, path: str, task: dict, timeout: float = 60) -> list:
    if not (s.dataforseo_login and s.dataforseo_password):
        raise ApiError("DataForSEO credentials missing", 503, "The keyword tool is being set up. Please try again later.")
    res = httpx.post(f"{s.dataforseo_base}{path}", auth=(s.dataforseo_login, s.dataforseo_password), json=[task], timeout=timeout)
    data = _json(res, "DataForSEO")
    t = (data.get("tasks") or [None])[0]
    if not t or (t.get("status_code") or 0) >= 40000:
        raise ApiError(f"DataForSEO task error: {t and t.get('status_code')} {t and t.get('status_message')}", 502)
    return t.get("result") or []


def _num(v):
    return v if isinstance(v, (int, float)) and not isinstance(v, bool) else None


def normalize_kw(r: dict) -> dict:
    cpc = _num(r.get("cpc"))
    return {
        "keyword": str(r.get("keyword") or "").lower().strip(),
        "volume": _num(r.get("search_volume")),
        "cpc": round(cpc, 2) if cpc is not None else None,
        "competition": r.get("competition") or None,
    }


def keywords_for_site(s: Settings, domain: str, location_code: int) -> list[dict]:
    rows = _dfs(s, "/v3/keywords_data/google_ads/keywords_for_site/live", {
        "target": domain, "location_code": location_code, "language_code": "en",
        "search_partners": False, "sort_by": "search_volume",
    })
    return [k for k in map(normalize_kw, rows) if k["keyword"]]


def keywords_for_keywords(s: Settings, seeds: list[str], location_code: int) -> list[dict]:
    rows = _dfs(s, "/v3/keywords_data/google_ads/keywords_for_keywords/live", {
        "keywords": seeds[:20], "location_code": location_code, "language_code": "en",
        "search_partners": False, "sort_by": "search_volume",
    })
    return [k for k in map(normalize_kw, rows) if k["keyword"]]


# ── Stripe ──────────────────────────────────────────────────────────────────

def _form(obj: dict, prefix: str = "", out: list | None = None) -> list:
    out = [] if out is None else out
    for k, v in obj.items():
        if v is None:
            continue
        key = f"{prefix}[{k}]" if prefix else k
        if isinstance(v, dict):
            _form(v, key, out)
        elif isinstance(v, bool):
            out.append((key, "true" if v else "false"))
        else:
            out.append((key, str(v)))
    return out


def _stripe(s: Settings, method: str, path: str, body: dict | None = None) -> dict:
    if not s.stripe_secret_key:
        raise ApiError("STRIPE_SECRET_KEY missing", 503, "Checkout is being set up. Please try again later.")
    res = httpx.request(
        method, f"{s.stripe_base}{path}",
        headers={"Authorization": f"Bearer {s.stripe_secret_key}", "Content-Type": "application/x-www-form-urlencoded"},
        content=urlencode(_form(body)) if body else None, timeout=20,
    )
    return _json(res, "Stripe")


def create_checkout_session(s: Settings, params: dict) -> dict:
    return _stripe(s, "POST", "/v1/checkout/sessions", params)


def get_checkout_session(s: Settings, session_id: str) -> dict:
    return _stripe(s, "GET", f"/v1/checkout/sessions/{session_id}")


# ── Resend ──────────────────────────────────────────────────────────────────

def send_email(s: Settings, *, to: str, subject: str, html: str, attachment: tuple[str, bytes] | None = None) -> dict:
    if not s.resend_api_key:
        return {"skipped": True}
    body = {"from": s.email_from, "to": [to], "reply_to": s.email_reply_to, "subject": subject, "html": html}
    if attachment:
        body["attachments"] = [{"filename": attachment[0], "content": base64.b64encode(attachment[1]).decode()}]
    res = httpx.post(f"{s.resend_base}/emails", headers={"Authorization": f"Bearer {s.resend_api_key}"}, json=body, timeout=20)
    return _json(res, "Resend")


def verify_turnstile(s: Settings, token: str | None, ip: str | None) -> None:
    if not s.turnstile_secret:
        return
    res = httpx.post("https://challenges.cloudflare.com/turnstile/v0/siteverify",
                     data={"secret": s.turnstile_secret, "response": token or "", "remoteip": ip or ""}, timeout=10)
    if not res.json().get("success"):
        raise ApiError("turnstile failed", 403, "Please complete the quick check and try again.")


# ── Customer websites ──────────────────────────────────────────────────────

_HOST_RE = re.compile(r"^[a-z0-9.-]+\.[a-z]{2,}$")


def parse_site_url(raw: str | None) -> tuple[str, str]:
    """Return (url, domain) for a public website, or raise a customer-friendly error."""
    s = str(raw or "").strip()
    if not s:
        raise ApiError("empty url", 400, "Enter your website address.")
    if not re.match(r"^https?://", s, re.I):
        s = "https://" + s
    try:
        u = urlparse(s)
    except ValueError as e:
        raise ApiError("bad url", 400, "That doesn't look like a website address.") from e
    host = (u.hostname or "").lower()
    is_ip = True
    try:
        ipaddress.ip_address(host)
    except ValueError:
        is_ip = False
    if is_ip or not _HOST_RE.match(host) or host.endswith(".local") or host == "localhost":
        raise ApiError("bad host", 400, "Enter a public website address, like yourbusiness.com.")
    url = u._replace(fragment="").geturl()
    return url, re.sub(r"^www\.", "", host)


def _strip(html: str) -> str:
    html = re.sub(r"(?is)<(script|style|noscript)[^>]*>.*?</\1>", " ", html)
    html = re.sub(r"<[^>]+>", " ", html)
    html = html.replace("&nbsp;", " ").replace("&amp;", "&").replace("&#39;", "'").replace("&rsquo;", "'")
    return re.sub(r"\s+", " ", html).strip()


_MAX_PAGE = 1_500_000  # bytes read from a customer page


def _public_host(host: str) -> bool:
    """True only if every address the host resolves to is on the public internet (no internal or metadata IPs)."""
    import socket
    try:
        infos = socket.getaddrinfo(host, 443, proto=socket.IPPROTO_TCP)
    except OSError:
        return False
    ips = {i[4][0] for i in infos}
    return bool(ips) and all(ipaddress.ip_address(ip.split("%")[0]).is_global for ip in ips)


def _fetch_page(url: str) -> httpx.Response | None:
    """GET a customer page safely: public addresses only (checked on every redirect), at most 1.5 MB."""
    headers = {"User-Agent": "Mozilla/5.0 (compatible; WorldDigitalBot/1.0; +https://worlddigital.ai)", "Accept": "text/html"}
    with httpx.Client(timeout=10, follow_redirects=False, headers=headers) as client:
        for _ in range(4):
            u = urlparse(url)
            if u.scheme not in ("http", "https") or not u.hostname or not _public_host(u.hostname):
                return None
            with client.stream("GET", url) as res:
                if res.is_redirect and res.headers.get("location"):
                    url = str(res.url.join(res.headers["location"]))
                    continue
                body = b""
                for chunk in res.iter_bytes():
                    body += chunk
                    if len(body) >= _MAX_PAGE:
                        break
                return httpx.Response(res.status_code, headers={"content-type": res.headers.get("content-type", "")},
                                      content=body[:_MAX_PAGE], request=res.request)
    return None


def read_site(url: str, *, fetch_base: str = "") -> dict | None:
    """Fetch a page and return its title, description, headings and body text (None if unreadable)."""
    try:
        if fetch_base:  # tests: a mock server stands in for the customer's site
            res = httpx.get(f"{fetch_base}/?u={url}", headers={"Accept": "text/html"}, follow_redirects=True, timeout=10)
        else:
            res = _fetch_page(url)
    except httpx.HTTPError:
        return None
    if res is None:
        return None
    if res.status_code >= 400 or "html" not in res.headers.get("content-type", ""):
        return None
    html = res.text[:400_000]
    title = re.search(r"(?is)<title[^>]*>(.*?)</title>", html)
    desc = re.search(r"""(?is)<meta[^>]+name=["']description["'][^>]+content=["']([^"']*)""", html) or \
        re.search(r"""(?is)<meta[^>]+content=["']([^"']*)["'][^>]+name=["']description["']""", html)
    headings = [h for h in (_strip(m) for m in re.findall(r"(?is)<h[1-3][^>]*>(.*?)</h[1-3]>", html)) if h][:20]
    body = re.sub(r"(?is)<(header|nav|footer)[^>]*>.*?</\1>", " ", html)
    return {
        "title": _strip(title.group(1)) if title else "",
        "description": re.sub(r"\s+", " ", desc.group(1)).strip() if desc else "",
        "headings": headings,
        "text": _strip(body)[:3500],
    }
