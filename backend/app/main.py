"""worlddigital.ai tools API (FastAPI).

The Cloudflare site worker forwards https://worlddigital.ai/api/tools/* here, adding
X-Internal-Token and the visitor's IP (CF-Connecting-IP).

  POST /api/tools/keywords/preview   {url, country}                  -> 3 of 10 keywords
  POST /api/tools/content/preview    {url, platform, kind, offer}    -> 1 of 5 pieces
  GET  /api/tools/job?id=            restore a preview (back from a cancelled checkout)
  POST /api/tools/checkout           {id, format}                    -> Stripe Checkout URL
  GET  /api/tools/order?session=     verify payment, return everything, email the file once
  GET  /api/tools/download?session=&format=pdf|xlsx|docx
  POST /api/tools/chat               {messages}                      -> AI Ahmad reply (site chat widget)
  GET  /api/tools/health

Blog editor only (the site forwards these from /blog-admin/ai/* for a signed-in editor; the public
/api/tools proxy never reaches them):
  POST /api/admin/blog/research      {topic, country, competitors}   -> trends, keywords, SERP, post ideas
  POST /api/admin/blog/draft         {title, keyword, type, competitors, notes, country, words} -> full post
  POST /api/admin/blog/social        {title, excerpt, url, keyword, category} -> one caption per platform
  POST /api/admin/blog/image         {title, keyword, idea}               -> cover image (JPEG, base64)
  POST /api/admin/blog/video         {title, excerpt, body, cover_url}    -> Shorts/TikTok video WITH sound (MP4, base64)
"""
from __future__ import annotations

import hashlib
import hmac
import html
import json
import logging
import os
import re
import time
import uuid
from functools import lru_cache

from fastapi import BackgroundTasks, Depends, FastAPI, Request
from fastapi.responses import JSONResponse, Response, StreamingResponse
from starlette.concurrency import run_in_threadpool
from pymongo import MongoClient

from . import blog_ai, blog_video, chat, collectors, services
from .rag import Rag
from .config import Settings
from .exports import FORMATS, build_file
from .products import COUNTRIES, PLATFORMS, PRODUCTS, generate_content, generate_keywords
from .services import ApiError, create_checkout_session, get_checkout_session, parse_site_url, send_email, verify_turnstile
from .store import Store, now

logging.basicConfig(level=logging.INFO, format="%(levelname)s %(message)s")
log = logging.getLogger("worlddigital.api")

app = FastAPI(title="worlddigital.ai tools API", docs_url=None, redoc_url=None)


@lru_cache
def settings() -> Settings:
    return Settings()


_store: Store | None = None


def store() -> Store:
    global _store
    if _store is None:
        s = settings()
        if not s.mongodb_uri:
            raise ApiError("MONGODB_URI missing", 503, "The tool is being set up. Please try again later.")
        _store = Store(MongoClient(clean_mongo_uri(s.mongodb_uri), tz_aware=True, appname="worlddigital-ai-api", serverSelectionTimeoutMS=8000)[s.mongodb_db])
        _store.ensure_indexes()
    return _store


def _record_ai_usage(*, feature: str, model: str, tokens_in: int, tokens_out: int, fallback: bool, units: int) -> None:
    """Daily AI usage counters (rag_meta "ai:YYYY-MM-DD"): calls and tokens per feature, calls per model, fallbacks."""
    k = lambda v: str(v or "unknown").replace(".", "_").replace("$", "_")[:60]  # noqa: E731  (no dots in field names)
    day = now().strftime("%Y-%m-%d")
    inc = {f"features.{k(feature)}.calls": 1, f"features.{k(feature)}.in": tokens_in, f"features.{k(feature)}.out": tokens_out,
           f"features.{k(feature)}.units": units, f"models.{k(model)}": 1, "fallbacks": 1 if fallback else 0,
           f"by_model.{k(model)}.calls": 1, f"by_model.{k(model)}.in": tokens_in, f"by_model.{k(model)}.out": tokens_out}   # per model: the Analytics page prices it
    store().db["rag_meta"].update_one({"_id": f"ai:{day}"}, {"$inc": inc, "$setOnInsert": {"day": day}}, upsert=True)
    m = str(model or "")
    if str(feature or "").startswith("rag") and (m.startswith(("gpt-", "o1", "o3", "o4", "text-embedding")) or not m):
        try:   # knowledge-base OpenAI spend, for the daily dollar limit
            rag().openai_spent(m, tokens_in, tokens_out)
        except Exception:  # noqa: BLE001  usage tracking must never break a request
            pass


services.set_usage_sink(_record_ai_usage)


def set_store(st: Store | None) -> None:
    """Tests inject a mongomock-backed store here."""
    global _store
    _store = st


@app.exception_handler(ApiError)
def api_error(_req: Request, e: ApiError):
    log.error("error %s: %s", e.status, e)
    # Cloudflare replaces 502 bodies with its own page, so upstream failures go out as 503.
    return JSONResponse({"error": e.public}, status_code=503 if e.status == 502 else e.status, headers={"Cache-Control": "no-store"})


def guard(request: Request) -> None:
    s = settings()
    want = (s.internal_token or "").strip()
    got = (request.headers.get("x-internal-token") or "").strip()
    if not want:  # fail closed: never serve the tools without the site's shared token configured
        raise ApiError("TOOLS_API_TOKEN missing", 503, "The tool is being set up. Please try again later.")
    if not hmac.compare_digest(got.encode(), want.encode()):
        log.warning("bad internal token (got %d chars, want %d)", len(got), len(want))
        raise ApiError("bad internal token", 403, "Forbidden")


def client_ip(request: Request) -> str:
    return request.headers.get("cf-connecting-ip") or (request.client.host if request.client else "unknown")


async def body_of(request: Request) -> dict:
    """The JSON body as a dict; a malformed body is a 400, not a server error."""
    try:
        body = await request.json()
    except Exception as e:  # noqa: BLE001
        raise ApiError("bad json", 400, "Something was wrong with that request. Please try again.") from e
    return body if isinstance(body, dict) else {}


def public_preview(job: dict) -> dict:
    p = PRODUCTS[job["type"]]
    free = job.get("free", p["free"])
    locked = job["items"][free:]
    return {
        "id": job["_id"], "type": job["type"],
        "input": {k: job["input"].get(k) for k in ("domain", "country", "platform", "kind")},
        "meta": job["meta"], "items": job["items"][:free], "locked": len(locked), "total": len(job["items"]),
        "price": p["price_cents"] / 100,
        "notice": job.get("_notice"),
        # Lengths only, so blurred rows look real without sending the content.
        "lockedShapes": [{"len": len(it["keyword"])} if job["type"] == "keywords"
                         else {"fields": [{"label": f["label"], "len": len(f["text"])} for f in it["fields"]]}
                         for it in locked],
    }


def json_ok(data, status=200):
    return JSONResponse(data, status_code=status, headers={"Cache-Control": "no-store"})


# ── Previews ────────────────────────────────────────────────────────────────

def _preview(request: Request, body: dict, kind: str):
    s, st = settings(), store()
    url, domain = parse_site_url(body.get("url"))
    inp: dict = {"url": url, "domain": domain}
    if kind == "keywords":
        inp["country"] = body.get("country") if body.get("country") in COUNTRIES else "us"
    else:
        plat = body.get("platform")
        if plat not in PLATFORMS:
            raise ApiError("bad platform", 400, "Choose a platform.")
        kinds = PLATFORMS[plat]["kinds"]
        inp.update(platform=plat, kind=body.get("kind") if body.get("kind") in kinds else kinds[0],
                   offer=str(body.get("offer") or "")[:300])

    key = f"{kind}:" + hashlib.sha256(json.dumps({**inp, "url": domain}, sort_keys=True).encode()).hexdigest()
    test_site = domain in s.test_domains
    used = None if test_site else st.free_used(kind, domain)
    limit = s.free_per_site
    exhausted = bool(used) and st.free_count(used) >= limit
    notice = None
    if exhausted:
        what = "keyword preview" if kind == "keywords" else "content preview"
        notice = (f"{domain} has already had its {limit} free {what}s. "
                  f"Each website gets {limit} free previews per tool; unlock the full report to get more.")
        prior = st.get_job(used.get("job_id"))
        cached = st.get_job(st.cached_job_id(key))
        same = cached or (prior if prior and prior["input"] == inp else None)
        if same:
            return json_ok(public_preview({**same, "_notice": notice}))
    else:
        cached = st.get_job(st.cached_job_id(key))
        if cached:
            return json_ok(public_preview(cached))

    if request.headers.get("x-wd-human") != "1":  # the site's proxy already checked it, and a token works only once
        verify_turnstile(s, body.get("turnstile"), client_ip(request))
    # The daily limit per visitor applies to our own test domains too (they skip only the per-website count above):
    # the list is public, and every new preview spends DataForSEO or OpenAI credit.
    if not st.hit(client_ip(request), s.preview_daily_limit):
        raise ApiError("rate limited", 429, f"You've reached today's limit of {s.preview_daily_limit} free previews. "
                                            "Come back tomorrow, or unlock a report you've already previewed.")

    result = generate_keywords(s, **inp) if kind == "keywords" else generate_content(s, **inp)
    job = {"_id": str(uuid.uuid4()), "type": kind, "input": inp, "items": result["items"], "meta": result["meta"],
           "created": now(), "paid": False}
    if exhausted:
        job["free"] = 0  # this website has used all its free previews: everything stays locked until paid
    st.save_job(job)
    st.put_cache(key, job["_id"])
    if not test_site and not exhausted:
        st.mark_free(kind, domain, job["_id"])
    return json_ok(public_preview({**job, "_notice": notice}))


@app.post("/api/tools/keywords/preview", dependencies=[Depends(guard)])
async def keywords_preview(request: Request):
    body = await body_of(request)
    return await run_in_threadpool(_preview, request, body, "keywords")


@app.post("/api/tools/content/preview", dependencies=[Depends(guard)])
async def content_preview(request: Request):
    body = await body_of(request)
    return await run_in_threadpool(_preview, request, body, "content")


@app.get("/api/tools/job", dependencies=[Depends(guard)])
def get_job(id: str = ""):
    job = store().get_job(id)
    if not job:
        raise ApiError("no job", 404, "That preview has expired. Please generate a new one.")
    return json_ok(public_preview(job))


# ── Checkout and orders ─────────────────────────────────────────────────────

@app.post("/api/tools/checkout", dependencies=[Depends(guard)])
async def checkout(request: Request):
    body = await body_of(request)
    return await run_in_threadpool(_checkout, body)


def _checkout(body: dict):
    s, st = settings(), store()
    job = st.get_job(body.get("id"))
    if not job:
        raise ApiError("no job", 404, "That preview has expired. Please generate a new one.")
    fmt = body.get("format") if body.get("format") in FORMATS else "pdf"
    p = PRODUCTS[job["type"]]
    detail = (f"{job['input']['domain']} · {job['meta']['country']}" if job["type"] == "keywords"
              else f"{job['meta']['platform']} {job['meta']['kind']}s for {job['input']['domain']}")
    origin = s.public_origin.rstrip("/")
    session = create_checkout_session(s, {
        "mode": "payment",
        "client_reference_id": job["_id"],
        "success_url": f"{origin}{p['path']}?order={{CHECKOUT_SESSION_ID}}#tool",
        "cancel_url": f"{origin}{p['path']}?preview={job['_id']}#tool",
        "line_items": {"0": {"quantity": 1, "price_data": {
            "currency": "usd", "unit_amount": p["price_cents"], "tax_behavior": s.stripe_tax_behavior,
            "product_data": {"name": p["name"], "description": f"{detail} · {FORMATS[fmt][2]} file"}}}},
        "automatic_tax": {"enabled": s.stripe_automatic_tax},
        "metadata": {"job_id": job["_id"], "format": fmt, "product": job["type"], "domain": job["input"]["domain"]},
        "payment_intent_data": {"description": f"{p['name']} – {job['input']['domain']}",
                                "metadata": {"job_id": job["_id"], "product": job["type"]}},
        "customer_creation": "if_required",
    })
    job["format"] = fmt
    st.save_job(job)
    return json_ok({"url": session["url"]})


_SESSION_RE = re.compile(r"^cs_(test|live)_[A-Za-z0-9]+$")


def paid_job(session_id: str) -> dict:
    s, st = settings(), store()
    if not _SESSION_RE.match(session_id or ""):
        raise ApiError("bad session", 400, "That order link isn't valid.")
    jid = st.paid_job_id(session_id)
    if jid:
        job = st.get_job(jid)
        if job and job.get("paid"):
            return job
    try:
        sess = get_checkout_session(s, session_id)
    except ApiError as e:
        raise ApiError(str(e), 404, "We couldn't find that order. Email support@worlddigital.ai with your receipt "
                                    "and we'll sort it out.") from e
    if sess.get("payment_status") != "paid":
        raise ApiError("unpaid", 402, "We haven't received this payment yet. If you just paid, refresh in a moment.")
    job = st.get_job((sess.get("metadata") or {}).get("job_id"))
    if not job:
        raise ApiError("job gone", 410, "We couldn't find this order's report. Email support@worlddigital.ai with "
                                        "your receipt and we'll send it right away.")
    if not job.get("paid"):
        job.update(paid=True, session_id=session_id, paid_at=now(),
                   email=(sess.get("customer_details") or {}).get("email") or sess.get("customer_email"),
                   format=(sess.get("metadata") or {}).get("format") or job.get("format") or "pdf")
        st.save_job(job)
    st.put_paid(session_id, job["_id"])
    return job


def deliver_email(job: dict) -> None:
    s, st = settings(), store()
    if not job.get("email") or not st.mark_emailed(job["_id"]):
        return
    try:
        data, filename, _ = build_file(job, job.get("format") or "pdf")
        what = "10-keyword research report" if job["type"] == "keywords" else f"{job['meta']['platform']} {job['meta']['kind']} pack"
        link = f"{s.public_origin.rstrip('/')}{PRODUCTS[job['type']]['path']}?order={job['session_id']}#tool"
        d = html.escape(job["input"]["domain"])
        res = send_email(s, to=job["email"], subject=f"Your {what} for {job['input']['domain']}", attachment=(filename, data), html=(
            '<div style="font-family:Arial,sans-serif;color:#0E1A2B;line-height:1.5;max-width:560px">'
            f"<p>Hi,</p><p>Thanks for your purchase. Your <b>{html.escape(what)}</b> for <b>{d}</b> is attached as a "
            f"{FORMATS[job.get('format') or 'pdf'][2]} file.</p>"
            f'<p>You can also download it as PDF, Excel or Word any time from <a href="{html.escape(link)}">your order page</a>.</p>'
            "<p>Questions, or want help putting it to work? Just reply to this email.</p><p>— WorldDigital.ai</p></div>"))
        if res.get("skipped"):
            st.unmark_emailed(job["_id"])
    except Exception as e:  # noqa: BLE001 - never fail the order page because of email
        log.error("delivery email failed: %s", e)
        st.unmark_emailed(job["_id"])


@app.get("/api/tools/order", dependencies=[Depends(guard)])
def order(background: BackgroundTasks, session: str = ""):
    job = paid_job(session)
    background.add_task(deliver_email, job)
    return json_ok({"id": job["_id"], "type": job["type"], "input": {"domain": job["input"]["domain"]}, "meta": job["meta"],
                    "items": job["items"], "format": job.get("format"), "email": job.get("email"),
                    "session": job["session_id"], "paid": True})


@app.get("/api/tools/download", dependencies=[Depends(guard)])
def download(session: str = "", format: str = ""):
    job = paid_job(session)
    data, filename, ctype = build_file(job, format or job.get("format") or "pdf")
    return Response(data, media_type=ctype, headers={
        "Content-Disposition": f'attachment; filename="{filename}"', "Cache-Control": "private, no-store"})


def stripe_signature_ok(secret: str, payload: bytes, header: str, tolerance: int = 300) -> bool:
    """Stripe-Signature check: HMAC-SHA256 of "{t}.{payload}" with the endpoint secret, within 5 minutes."""
    parts = [p.split("=", 1) for p in (header or "").split(",") if "=" in p]
    ts = next((v for k, v in parts if k.strip() == "t"), "")
    sigs = [v.strip() for k, v in parts if k.strip() == "v1"]
    if not (secret and ts.isdigit() and sigs) or abs(time.time() - int(ts)) > tolerance:
        return False
    want = hmac.new(secret.encode(), f"{ts}.".encode() + payload, hashlib.sha256).hexdigest()
    return any(hmac.compare_digest(want, s) for s in sigs)


@app.post("/api/stripe/webhook", dependencies=[Depends(guard)])
async def stripe_webhook(request: Request, background: BackgroundTasks):
    """Paid Checkout sessions are fulfilled even if the buyer never returns to the site. Reached through the site
    worker (which forwards Stripe's signature). The payment is re-checked with Stripe before anything is unlocked."""
    s = settings()
    if not s.stripe_webhook_secret:
        raise ApiError("webhook secret missing", 503, "Webhook not configured.")
    payload = await request.body()
    if not stripe_signature_ok(s.stripe_webhook_secret, payload, request.headers.get("stripe-signature", "")):
        raise ApiError("bad stripe signature", 400, "Bad signature.")
    try:
        event = json.loads(payload)
    except ValueError as e:
        raise ApiError("bad webhook json", 400, "Bad payload.") from e
    obj = ((event.get("data") or {}).get("object")) or {}
    if event.get("type") in ("checkout.session.completed", "checkout.session.async_payment_succeeded") and obj.get("id", "").startswith("cs_"):
        if obj.get("payment_status") == "paid" and (obj.get("metadata") or {}).get("job_id"):
            job = await run_in_threadpool(paid_job, obj["id"])  # verifies with Stripe again, then marks paid
            background.add_task(deliver_email, job)  # emails the file once (shared guard with the order page)
            return json_ok({"ok": True, "fulfilled": job["_id"]})
    return json_ok({"ok": True, "ignored": event.get("type")})


MONGO_USER = "ahmadawwad_db_user"
MONGO_HOST = "worlddigital-ai.dfgex0b.mongodb.net"


# ── Blog editor AI assistant ────────────────────────────────────────────────

def _strs(v, n=6):
    return [str(x)[:40] for x in v if isinstance(x, str) and x.strip()][:n] if isinstance(v, list) else []


@app.post("/api/admin/blog/research", dependencies=[Depends(guard)])
async def blog_research(request: Request):
    b = await body_of(request)
    return json_ok(await run_in_threadpool(blog_ai.research, settings(), topic=str(b.get("topic") or "")[:100],
                                           country=str(b.get("country") or "us"), competitors=_strs(b.get("competitors")),
                                           audience=str(b.get("audience") or "midlarge"), industry=str(b.get("industry") or "")[:60]))


@app.post("/api/admin/blog/draft", dependencies=[Depends(guard)])
async def blog_draft(request: Request):
    b = await body_of(request)
    return json_ok(await run_in_threadpool(
        blog_ai.draft, settings(), title=str(b.get("title") or ""), keyword=str(b.get("keyword") or ""),
        type=str(b.get("type") or "how-to"), competitors=_strs(b.get("competitors"), 5),
        notes=str(b.get("notes") or "")[:1000], country=str(b.get("country") or "us"), words=b.get("words") or 1600,
        audience=str(b.get("audience") or "midlarge"), industry=str(b.get("industry") or "")[:60],
        facts=(await run_in_threadpool(_rag_facts, f"{b.get('title') or ''} {b.get('keyword') or ''}", 6, 900))[0]))


@app.post("/api/admin/blog/social", dependencies=[Depends(guard)])
async def blog_social(request: Request):
    b = await body_of(request)
    return json_ok(await run_in_threadpool(blog_ai.social, settings(), title=str(b.get("title") or ""),
                                           excerpt=str(b.get("excerpt") or "")[:500], url=str(b.get("url") or "")[:300],
                                           keyword=str(b.get("keyword") or "")[:100], category=str(b.get("category") or "")[:60],
                                           audience=str(b.get("audience") or "midlarge")))


@app.post("/api/admin/blog/image", dependencies=[Depends(guard)])
async def blog_image(request: Request):
    b = await body_of(request)
    return json_ok(await run_in_threadpool(blog_ai.cover_image, settings(), title=str(b.get("title") or "")[:140],
                                           keyword=str(b.get("keyword") or "")[:100], idea=str(b.get("idea") or "")[:200]))


@app.post("/api/admin/blog/video", dependencies=[Depends(guard)])
async def blog_video_make(request: Request):
    b = await body_of(request)
    return json_ok(await run_in_threadpool(blog_video.make_video, settings(), title=str(b.get("title") or "")[:140],
                                           excerpt=str(b.get("excerpt") or "")[:500], body=str(b.get("body") or "")[:4000],
                                           cover_url=str(b.get("cover_url") or "")[:300]))


# ── Site audit (our own domains only; admin route: each run spends DataForSEO credit) ──────────

def _run_audit(domain: str) -> None:
    from . import audit
    st = store()
    try:
        result = audit.run(settings(), domain)
        st.db["tool_audit"].update_one({"_id": domain}, {"$set": {"state": "done", "result": result, "finished": now()}})
    except Exception as e:  # noqa: BLE001
        log.exception("audit failed")
        st.db["tool_audit"].update_one({"_id": domain}, {"$set": {"state": "error", "error": str(e)[:500], "finished": now()}})


@app.get("/api/admin/site-audit", dependencies=[Depends(guard)])   # /api/admin/*: never reachable from the public proxy
def site_audit(background: BackgroundTasks, domain: str = "worlddigital.ai", fresh: int = 0):
    s, st = settings(), store()
    domain = domain.lower().removeprefix("www.")
    if domain not in s.test_domains:
        raise ApiError("audit domain", 403, "Audits run only for our own sites.")
    doc = st.db["tool_audit"].find_one({"_id": domain})
    from datetime import timedelta, timezone
    if doc and doc.get("started") and doc["started"].tzinfo is None:
        doc["started"] = doc["started"].replace(tzinfo=timezone.utc)
    stale = not doc or (doc.get("state") != "running" and (now() - doc.get("started", now())).total_seconds() > 6 * 3600)
    stuck = doc and doc.get("state") == "running" and (now() - doc["started"]).total_seconds() > 900
    if stale or stuck or (fresh and doc and doc.get("state") != "running"
                          and (now() - doc.get("started", now())) > timedelta(minutes=30)):
        st.db["tool_audit"].replace_one({"_id": domain}, {"_id": domain, "state": "running", "started": now()}, upsert=True)
        background.add_task(_run_audit, domain)
        return json_ok({"state": "running"})
    doc.pop("_id", None)
    return json_ok({k: (v.isoformat() if hasattr(v, "isoformat") else v) for k, v in doc.items()})


def clean_mongo_uri(raw: str) -> str:
    """Accept a pasted Atlas string as-is: trim quotes/spaces, drop <> around the password, encode user and password."""
    from urllib.parse import quote_plus, unquote_plus
    u = (raw or "").strip().strip("'\"").replace("\n", "").replace("\r", "")
    if not u.startswith(("mongodb://", "mongodb+srv://")):
        # Only the password was saved: build the Atlas address from the known user and cluster.
        u = (f"mongodb+srv://{MONGO_USER}:{u.removeprefix('<').removesuffix('>')}@{MONGO_HOST}"
             "/?retryWrites=true&w=majority&appName=worlddigital-ai")
    if "@" not in u:
        return u
    scheme, rest = u.split("://", 1)
    userinfo, host = rest.rsplit("@", 1)
    user, _, pw = userinfo.partition(":")
    pw = pw.strip().removeprefix("<").removesuffix(">")
    return f"{scheme}://{quote_plus(unquote_plus(user.strip()))}:{quote_plus(unquote_plus(pw))}@{host.strip()}"


# ── RAG: knowledge base (docs/rag.md) ──────────────────────────────────────
# Internal, token-guarded (the public /api/tools proxy never reaches these):
#   GET  /api/admin/rag                  monitoring          POST /api/admin/rag/index    {full, run, batch, trigger}
#   POST /api/admin/rag/index-url        {url}               POST /api/admin/rag/search   {q, k, sources, types, categories, language}
#   POST /api/admin/rag/ask              {q, sources, ...}   POST /api/admin/rag/eval     golden questions
#   GET  /api/admin/rag/questions?days=  chat questions      GET  /api/admin/rag/history  sync runs
#   POST /api/admin/rag/internal         {action: list|add-doc|remove-doc}   private company knowledge
#   POST /api/admin/rag/tenants          {action, ...}       customer knowledge bases
#   POST /api/rag/search                 {query, limit, types, categories, language}   for our own agents
#   POST /api/rag/answer                 {query}   public site knowledge only; the worker exposes it, rate-limited per IP
#   POST /api/rag/site-search            {query}   website search (worlddigital.ai/search): one result per page
#   POST /api/admin/rag/compare          side-by-side embedding test ({action: cleanup} removes it)
#   POST /api/admin/rag/research         {q, model}   web research grounded in Google Search (Gemini; owner only)
def rag() -> Rag:
    return Rag(settings(), store().db)


def _rag_call(fn):
    """Admin and internal endpoints (the owner's tools): report the cause of unexpected errors."""
    try:
        return fn()
    except ApiError:
        raise
    except Exception as e:  # noqa: BLE001
        log.exception("rag error")
        raise ApiError(f"rag {type(e).__name__}: {e}", 500, f"Knowledge base error: {type(e).__name__}: {str(e)[:300]}") from e


def _rag_public(fn):
    """Endpoints whose answers the site relays to visitors (search, answers, the Ask AI widget, chat): the cause of an
    unexpected error is logged, never shown (exception text can name hosts, addresses or a provider's reply)."""
    try:
        return fn()
    except ApiError:
        raise
    except Exception as e:  # noqa: BLE001
        log.exception("rag error (public endpoint)")
        raise ApiError(f"rag {type(e).__name__}: {e}", 500, "The knowledge base is busy right now. Please try again in a minute.") from e


def _rag_facts(query: str, k: int = 5, chars: int = 900):
    """Never lets the knowledge base break chat or drafts: on any problem, answer without it."""
    try:
        return rag().context(query, k, chars)
    except Exception as e:  # noqa: BLE001
        log.warning("rag context skipped: %s", e)
        return "", []


def _rag_filters(b: dict) -> dict:
    return {"types": b.get("types") or b.get("content_types"), "categories": b.get("categories"), "language": b.get("language")}


def _rag_query(b: dict) -> str:
    q = " ".join(str(b.get("q") or b.get("query") or "").split())
    if not q:
        raise ApiError("empty query", 400, "Type a question first.")
    if len(q) > 500:
        raise ApiError("long query", 400, "Please keep the question under 500 characters.")
    return q


@app.get("/api/admin/rag", dependencies=[Depends(guard)])
async def rag_status():
    return json_ok(await run_in_threadpool(_rag_call, lambda: rag().status()))


@app.get("/api/admin/rag/live", dependencies=[Depends(guard)])
async def rag_live(days: int = 30):
    """Usage, AI model mix and visitor-question summary for one window: 0 = today, otherwise the last N days."""
    d = max(0, min(int(days), 180))

    def run():
        r = rag()
        ins = r.insights("ai", max(1, d))
        return {"days": d, "usage": r._usage(d), "ai_usage": r.ai_usage(d),
                "insights": {k: ins.get(k) for k in ("total", "answered", "instant", "up", "down")}}
    return json_ok(await run_in_threadpool(_rag_call, run))


@app.get("/api/admin/rag/providers", dependencies=[Depends(guard)])
async def rag_providers():
    """On/off switches for the answer providers (cerebras, claude, openai)."""
    return json_ok(await run_in_threadpool(_rag_call, lambda: rag().provider_state()))


@app.post("/api/admin/rag/providers", dependencies=[Depends(guard)])
async def rag_providers_set(request: Request):
    """{provider, on} switches one thing on or off; {action: "caps", caps: {cerebras, openai, groq}} sets spending caps in dollars;
    {action: "order", order: [...]} sets which AI provider answers first."""
    b = await body_of(request)
    a = str(b.get("action") or "switch")

    def run():
        r = rag()
        if a == "caps":
            return r.provider_caps(b.get("caps") if isinstance(b.get("caps"), dict) else {})
        if a == "order":
            return r.provider_order(b.get("order") if isinstance(b.get("order"), list) else [])
        return r.provider_set(str(b.get("provider") or ""), b.get("on") is True)
    return json_ok(await run_in_threadpool(_rag_call, run))


@app.post("/api/admin/collect", dependencies=[Depends(guard)])
async def collect_now(request: Request):
    """Collects the numbers of every connected service (all, or {"provider": id}); the site worker calls it every 15 minutes."""
    b = await body_of(request) if (await request.body()).strip() else {}
    only = str(b.get("provider") or "") or None
    if only and only not in {p["id"] for p in collectors.REGISTRY}:
        raise ApiError("unknown provider", 400, "Unknown service.")
    done = await run_in_threadpool(lambda: collectors.run(settings(), store().db, only))
    return json_ok({"collected": done})


@app.get("/api/admin/collect/summary", dependencies=[Depends(guard)])
async def collect_summary(days: int = 30):
    return json_ok(await run_in_threadpool(lambda: collectors.summary(store().db, days)))


@app.get("/api/admin/rag/history", dependencies=[Depends(guard)])
async def rag_history(limit: int = 30):
    return json_ok({"runs": await run_in_threadpool(_rag_call, lambda: rag().sync_history(max(1, min(int(limit), 100))))})


@app.post("/api/admin/rag/index", dependencies=[Depends(guard)])
async def rag_index(request: Request):
    b = await body_of(request)
    if str(b.get("source") or "ai") != "ai":
        raise ApiError("bad source", 400, "Unknown site.")
    trigger = str(b.get("trigger") or "manual")[:20]
    return json_ok(await run_in_threadpool(_rag_call, lambda: rag().index(
        "ai", full=b.get("full") is True, run_id=b.get("run") or None, batch=max(0, min(int(b.get("batch") or 0), 100)), trigger=trigger)))


@app.post("/api/admin/rag/index-url", dependencies=[Depends(guard)])
async def rag_index_url(request: Request):
    b = await body_of(request)
    return json_ok(await run_in_threadpool(_rag_call, lambda: rag().index_url(str(b.get("url") or ""), str(b.get("trigger") or "publish")[:20])))


@app.post("/api/admin/rag/search", dependencies=[Depends(guard)])
async def rag_search(request: Request):
    b = await body_of(request)
    q = _rag_query(b)
    return json_ok({"hits": await run_in_threadpool(_rag_call, lambda: rag().search(
        q, max(1, min(int(b.get("k") or 6), 12)), b.get("sources"), allow_internal=True, **_rag_filters(b)))})


@app.post("/api/admin/rag/ask", dependencies=[Depends(guard)])
async def rag_ask(request: Request):
    b = await body_of(request)
    q = _rag_query(b)
    return json_ok(await run_in_threadpool(_rag_call, lambda: rag().answer(q, sources=b.get("sources"), allow_internal=True, **_rag_filters(b))))


@app.post("/api/admin/rag/eval", dependencies=[Depends(guard)])
async def rag_eval(request: Request):
    """Runs the quality test. {"model": "..."} tries another answer model (allow-listed) without changing the site.
    {"set": "holdout"} runs the unseen questions instead of the main ones (scored apart, see docs/rag.md).
    {"limit": n, "offset": i, "speed": s} asks an even spread of n questions (offset i picks which spread, so the nightly
    sample covers every question over a few nights) with s questions in the speed sample; it is kept apart from the full score."""
    b = await body_of(request) if (await request.body()).strip() else {}

    def num(key: str, lo: int, hi: int) -> int | None:
        v = b.get(key)
        if v is None or v == "":
            return None
        try:
            return max(lo, min(int(v), hi))
        except (TypeError, ValueError):
            raise ApiError(f"bad {key}", 400, f"{key} must be a whole number.") from None

    asked = str(b.get("model") or "").strip()
    default_model = (os.environ.get("RAG_EVAL_MODEL") or "").strip()
    model = asked or default_model or None   # tests use their own model so they do not spend the live provider's allowance
    save = bool(model) and not asked and model == default_model   # only the standard test updates the score shown in the admin
    tier = str(b.get("tier") or "").strip() or None
    if model and model not in EVAL_MODELS:
        raise ApiError("model not allowed", 400, f"Model must be one of: {', '.join(EVAL_MODELS)}")
    if tier and tier not in ("priority", "default", "flex"):
        raise ApiError("tier not allowed", 400, "Tier must be priority, default or flex.")
    limit = num("limit", 5, 124) if b.get("limit") else None
    offset, speed = num("offset", 0, 10**9) or 0, num("speed", 0, 100)
    retrieval = str(b.get("retrieval") or "").strip() or None
    if retrieval and retrieval not in ("text", "hybrid"):
        raise ApiError("retrieval not allowed", 400, "Retrieval must be text or hybrid.")
    which = str(b.get("set") or "golden")[:20]
    return json_ok(await run_in_threadpool(_rag_call, lambda: rag().evaluate(model, tier, limit, retrieval,
                                                                                         request.headers.get("x-claude-token") or None, save, which,
                                                                                         offset=offset, speed=speed)))


EVAL_MODELS = ("groq:openai/gpt-oss-120b", "groq:qwen/qwen3.8-27b", "cerebras:gpt-oss-120b", "cerebras:qwen-3.8-27b",
               # Hugging Face's router (needs HF_API_KEY and the "huggingface" switch on; see docs/rag.md). Without a
               # suffix the router picks the serving provider itself; ":makora" pins the one its price list shows as
               # quickest to the first words (about 0.27 s on 2026-12-10), ":fastest" lets the router pick by speed.
               "huggingface:Qwen/Qwen4-35B-A3B", "huggingface:Qwen/Qwen4-35B-A3B:makora", "huggingface:Qwen/Qwen4-35B-A3B:fastest",
               # Google Gemini (needs GEMINI_API_KEY and the "gemini" switch on, with a cap; see docs/rag.md)
               "gemini:gemini-3.5-flash-lite", "gemini:gemini-3.1-flash-lite", "gemini:gemini-3.8-flash",
               "claude-haiku-5-5", "gpt-5.5", "gpt-5.4", "gpt-5.4-mini", "gpt-5.4-nano", "gpt-5-mini", "gpt-5-nano", "gpt-4.1-mini", "gpt-4.1-nano", "gpt-4o-mini",
               "@cf/google/gemma-4-26b-a4b-it", "@cf/meta/llama-4-scout-17b-16e-instruct", "@cf/meta/llama-3.3-70b-instruct-fp8-fast")


@app.post("/api/admin/rag/warm", dependencies=[Depends(guard)])
async def rag_warm(request: Request):
    """Prepares ready answers (quality-test questions, recent visitor questions and the questions written per page) for
    instant replies. {"action": "questions"} has the AI model write the per-page questions for new or changed pages."""
    b = await body_of(request) if (await request.body()).strip() else {}
    if b.get("action") == "questions":
        return json_ok(await run_in_threadpool(_rag_call, lambda: rag().prepare_questions()))
    return json_ok(await run_in_threadpool(_rag_call, lambda: rag().warm()))


@app.post("/api/admin/rag/compare", dependencies=[Depends(guard)])
async def rag_compare(request: Request):
    """Embedding benchmark: the current model against RAG_COMPARE_MODEL (default BGE-M3 on Workers AI).
    {"set": "golden"|"holdout"|"multilingual"} starts one; pass back {"run": id} until "finished".
    {"action": "cleanup"} removes the test data."""
    b = await body_of(request)
    if b.get("action") == "cleanup":
        return json_ok(await run_in_threadpool(_rag_call, lambda: rag().compare_cleanup()))
    run, which = str(b.get("run") or "")[:20] or None, str(b.get("set") or "golden")[:20]
    return json_ok(await run_in_threadpool(_rag_call, lambda: rag().compare(run, which)))


@app.post("/api/admin/rag/research", dependencies=[Depends(guard)])
async def rag_research(request: Request):
    """Web research for the owner: Gemini grounded in Google Search, with sources. {"q": "...", "model": optional}.
    Off until Gemini is switched on with a spending cap; never used for visitor answers or saved to the knowledge base."""
    b = await body_of(request)
    q, m = str(b.get("q") or ""), b.get("model")
    return json_ok(await run_in_threadpool(_rag_call, lambda: rag().research(q, m if isinstance(m, str) and m else None)))


@app.post("/api/admin/rag/insights", dependencies=[Depends(guard)])
async def rag_insights(request: Request):
    """Visitor questions report and approved answers. action: report (default) | correct | uncorrect | corrections | ready | ready-remove | pages | fix-grammar."""
    b = await body_of(request) if (await request.body()).strip() else {}
    a, src = str(b.get("action") or "report"), str(b.get("source") or "ai")
    ops = {
        "report": lambda r: {**r.insights(src, int(b.get("days") or 30)), "corrections": r.correction_list(src)},
        "correct": lambda r: r.correction_set(b.get("question"), b.get("answer"), src, b.get("url") or ""),
        "uncorrect": lambda r: r.correction_remove(b.get("id")),
        "corrections": lambda r: {"corrections": r.correction_list(src)},
        "ready": lambda r: r.ready_list(),
        "ready-remove": lambda r: r.ready_remove(b.get("id")),
        "pages": lambda r: r.page_options(b.get("q"), b.get("limit") or 40, src),
        "fix-grammar": lambda r: r.fix_grammar(b.get("answer")),
    }
    if a not in ops:
        raise ApiError("bad action", 400, "Unknown action.")
    return json_ok(await run_in_threadpool(_rag_call, lambda: ops[a](rag())))


@app.get("/api/admin/rag/questions", dependencies=[Depends(guard)])
async def rag_questions(days: int = 30):
    return json_ok(await run_in_threadpool(_rag_call, lambda: rag().questions_report(days)))


@app.post("/api/admin/rag/internal", dependencies=[Depends(guard)])
async def rag_internal(request: Request):
    b = await body_of(request)
    ops = {
        "list": lambda r: {"docs": r.internal_docs()},
        "add-doc": lambda r: r.internal_add_doc(b.get("title") or "", b.get("text") or ""),
        "remove-doc": lambda r: r.internal_remove_doc(str(b.get("url") or "")),
    }
    a = str(b.get("action") or "list")
    if a not in ops:
        raise ApiError("bad action", 400, "Unknown action.")
    return json_ok(await run_in_threadpool(_rag_call, lambda: ops[a](rag())))


@app.post("/api/admin/rag/tenants", dependencies=[Depends(guard)])
async def rag_tenants(request: Request):
    b = await body_of(request)
    a, t = str(b.get("action") or "list"), str(b.get("tenant") or "")
    ops = {
        "list": lambda r: {"tenants": r.tenant_list()},
        "create": lambda r: r.tenant_create(b.get("name"), b.get("website") or "", b.get("note") or ""),
        "docs": lambda r: {"docs": r.tenant_docs(t)},
        "add-doc": lambda r: r.tenant_add_doc(t, b.get("title") or "", b.get("text") or ""),
        "remove-doc": lambda r: r.tenant_remove_doc(t, str(b.get("url") or "")),
        "index-site": lambda r: r.tenant_index_site(t),
        "delete": lambda r: r.tenant_delete(t),
        "embed-key": lambda r: r.tenant_embed_key(t, rotate=bool(b.get("rotate"))),
        "ask": lambda r: r.answer(_rag_query(b), sources=[f"tenant:{t}"]),
    }
    if a not in ops:
        raise ApiError("bad action", 400, "Unknown action.")
    return json_ok(await run_in_threadpool(_rag_call, lambda: ops[a](rag())))


@app.post("/api/rag/search", dependencies=[Depends(guard)])
async def rag_api_search(request: Request):
    """Retrieval over the public site for our own agents (spec: POST /api/rag/search)."""
    b = await body_of(request)
    q = _rag_query(b)
    hits = await run_in_threadpool(_rag_call, lambda: rag().search(q, max(1, min(int(b.get("limit") or 5), 12)), ["ai"], **_rag_filters(b)))
    return json_ok({"query": q, "results": [{"url": h["url"], "title": h["title"], "section": h.get("section"),
                                             "content_type": h.get("content_type"), "score": h.get("score"),
                                             "content": h["text"]} for h in hits]})


@app.post("/api/rag/site-search", dependencies=[Depends(guard)])
async def rag_site_search(request: Request):
    """Website search (worlddigital.ai/search, through the site worker). AI search per IP and in total is capped per
    day; past the cap the search answers with exact-word matching, which costs nothing."""
    s = settings()
    b = await body_of(request)
    q = _rag_query(b)[:200]
    ip = client_ip(request)
    semantic = store().hit("search:" + ip, s.rag_search_daily_limit) and store().hit("search:all", s.rag_search_daily_total)
    return json_ok(await run_in_threadpool(_rag_public, lambda: rag().site_search(q, semantic=semantic)))


def _answer_events(request: Request, q: str, sources: list[str], channel: str, filters: dict | None = None):
    """NDJSON events for a streamed public answer: text pieces, then "done" with sources, the question id (for
    ratings and hand-off), whether to offer a hand-off, and follow-up suggestions. Site tests are not logged."""
    is_test = request.headers.get("x-wd-test") == "1"

    def events():
        text = ""
        try:
            r = rag()
            for ev in r.answer_stream(q, None, sources, public=True, **(filters or {})):
                if ev["type"] == "text":
                    text += ev["text"]
                    yield json.dumps(ev) + "\n"
                else:
                    for k in ("hits", "search_ms", "timing", "matched", "facts"):
                        ev.pop(k, None)
                    if not is_test:
                        ev["id"] = r.log_question(q, text, ev["covered"], [{"url": x["url"]} for x in ev["sources"]],
                                                  channel=channel, source=sources[0], cached=bool(ev.get("cached")))
                    ev["handoff"] = r.wants_handoff(q, ev["covered"])
                    yield json.dumps(ev) + "\n"
        except ApiError as e:
            yield json.dumps({"type": "error", "error": e.public or "Could not answer right now."}) + "\n"
        except Exception:  # noqa: BLE001
            log.exception("answer stream failed")
            yield json.dumps({"type": "error", "error": "Could not answer right now. Please try again."}) + "\n"

    return StreamingResponse(events(), media_type="application/x-ndjson",
                             headers={"Cache-Control": "no-store", "X-Accel-Buffering": "no"})


@app.post("/api/rag/answer-stream", dependencies=[Depends(guard)])
async def rag_api_answer_stream(request: Request):
    """Same as /api/rag/answer, written as it is generated: one JSON object per line (NDJSON):
    {"type":"text","text":"..."} pieces, then {"type":"done","sources":[...],"covered":true,"id":...,"related":[...]}."""
    s = settings()
    b = await body_of(request)
    q = _rag_query(b)
    ip = client_ip(request)
    if not store().hit("rag:" + ip, s.rag_api_daily_limit) or not store().hit("rag:all", s.rag_api_daily_total):
        raise ApiError("rate limited", 429, "Daily question limit reached. Please try again tomorrow, or see https://worlddigital.ai/contact.")
    return _answer_events(request, q, ["ai"], "search" if b.get("channel") == "search" else "api", _rag_filters(b))


@app.post("/api/rag/answer-prepare", dependencies=[Depends(guard)])
async def rag_api_answer_prepare(request: Request):
    """Called by the site while a visitor's search results page loads: writes the AI answer for that search ahead of
    time and stores it as a ready answer, so "Get an AI answer" shows it at once. Nothing is logged as a visitor
    question (that happens when the visitor actually asks) and the visitor's own daily question limit is untouched;
    this has its own daily limits. Returns {"prepared": bool}."""
    s = settings()
    q = _rag_query(await body_of(request))
    if len(q) < 6 or request.headers.get("x-wd-test") == "1" or s.rag_prepare_daily_limit <= 0:
        return json_ok({"prepared": False})
    if not store().hit("ragprep:" + client_ip(request), s.rag_prepare_daily_limit) or not store().hit("ragprep:all", s.rag_prepare_daily_total):
        return json_ok({"prepared": False, "limit": True})
    a = await run_in_threadpool(_rag_public, lambda: rag().answer(q, public=True))
    return json_ok({"prepared": True, "cached": bool(a.get("cached"))})


# Client "Ask AI" widget (docs/rag.md): a customer's own knowledge base on the customer's own website.
# The embed key is public by nature; it only allows asking that customer's knowledge base, within daily limits.
@app.post("/api/rag/embed/answer-stream", dependencies=[Depends(guard)])
async def rag_embed_answer(request: Request):
    s = settings()
    b = await body_of(request)
    t = await run_in_threadpool(_rag_public, lambda: rag().tenant_by_key(b.get("key"), str(b.get("origin") or "")))
    q = _rag_query(b)
    ip = client_ip(request)
    if not store().hit(f"emb:{t['_id']}:{ip}", s.rag_api_daily_limit) or not store().hit(f"emb:{t['_id']}:all", s.rag_api_daily_total):
        raise ApiError("rate limited", 429, "Daily question limit reached. Please try again tomorrow.")
    return _answer_events(request, q, [f"tenant:{t['_id']}"], "embed")


@app.post("/api/rag/embed/info", dependencies=[Depends(guard)])
async def rag_embed_info(request: Request):
    b = await body_of(request)
    t = await run_in_threadpool(_rag_public, lambda: rag().tenant_by_key(b.get("key"), str(b.get("origin") or "")))
    return json_ok({"name": t["name"]})


@app.post("/api/rag/feedback", dependencies=[Depends(guard)])
async def rag_feedback(request: Request):
    """Thumbs up / down on an answer ({id, vote: up|down})."""
    b = await body_of(request)
    if not store().hit("fb:" + client_ip(request), 200):
        raise ApiError("rate limited", 429, "Too many ratings today.")
    return json_ok(await run_in_threadpool(_rag_public, lambda: rag().feedback(str(b.get("id") or ""), str(b.get("vote") or ""))))


@app.post("/api/rag/handoff", dependencies=[Depends(guard)])
async def rag_handoff(request: Request):
    """"Want us to email you?": saves the visitor's email with their question ({email, question, id, key?})."""
    b = await body_of(request)
    if not store().hit("ho:" + client_ip(request), 5):
        raise ApiError("rate limited", 429, "Too many requests today. Please use the contact page instead.")

    def save():
        r = rag()
        source = f"tenant:{r.tenant_by_key(b.get('key'), str(b.get('origin') or ''))['_id']}" if b.get("key") else "ai"
        return r.handoff(b.get("email"), b.get("question"), str(b.get("id") or ""), source, b.get("name") or "")
    return json_ok(await run_in_threadpool(_rag_public, save))


@app.post("/api/rag/answer", dependencies=[Depends(guard)])
async def rag_api_answer(request: Request):
    """Grounded answers from the public site only, with source links. Reached through the site worker."""
    s = settings()
    b = await body_of(request)
    q = _rag_query(b)
    ip = client_ip(request)
    if not store().hit("rag:" + ip, s.rag_api_daily_limit) or not store().hit("rag:all", s.rag_api_daily_total):
        raise ApiError("rate limited", 429, "Daily question limit reached. Please try again tomorrow, or see https://worlddigital.ai/contact.")
    out = await run_in_threadpool(_rag_public, lambda: rag().answer(q, 6, ["ai"], public=True, **_rag_filters(b)))
    out.pop("ms", None); out.pop("first_ms", None)
    if request.headers.get("x-wd-test") != "1":
        out["id"] = await run_in_threadpool(lambda: rag().log_question(q, out["answer"], out["covered"],
                                                                       [{"url": x["url"]} for x in out["sources"]], channel="api",
                                                                       cached=bool(out.get("cached"))))
    return json_ok({"query": q, **out})


# ── Site chat (AI Ahmad) ────────────────────────────────────────────────────
@app.post("/api/tools/chat", dependencies=[Depends(guard)])
async def chat_reply(request: Request):
    s, body = settings(), await body_of(request)
    messages = chat.clean_messages(body.get("messages"))
    if not store().hit("chat:" + client_ip(request), s.chat_daily_limit):
        raise ApiError("rate limited", 429, "You've reached today's chat limit. Please use the contact page and we'll reply within one business day.")
    facts, hits = await run_in_threadpool(_rag_facts, messages[-1]["content"], 4, 700)
    try:
        text, covered = await run_in_threadpool(chat.reply, s, messages, facts)
    except ApiError as e:
        # The chat writes its reply with OpenAI alone. When that call fails (key, quota, model access, outage) answer from the
        # site's own provider chain instead (Cerebras, Claude, OpenAI in the admin's order, with their switches and caps).
        log.warning("chat: OpenAI reply failed (%s); answering from the knowledge base chain", str(e)[:200])
        out = await run_in_threadpool(_rag_public, lambda: rag().answer(messages[-1]["content"], 6, ["ai"], public=True))
        text, covered = str(out.get("answer") or "").strip()[:1200], bool(out.get("covered", True))
        if not text:
            raise
        hits = [{"url": x["url"]} for x in out.get("sources") or []]
    if "WorldDigitalSiteTest" not in request.headers.get("user-agent", ""):   # our own site tests are not visitor questions
        await run_in_threadpool(lambda: rag().log_question(messages[-1]["content"], text, covered, hits))
    return json_ok({"reply": text})


@app.get("/api/admin/backup", dependencies=[Depends(guard)])
def admin_backup():
    """Nightly backup (backup.yml). Token-guarded; the public proxy never forwards /api/admin/*."""
    from . import backup
    return Response(backup.export(store().db), media_type="application/json", headers={"Cache-Control": "no-store"})


def _mongo_rights(db) -> tuple[bool, bool | None]:
    """(can this login write and read the app's own database, is it limited to that database). A ping alone passes
    for a login with no rights to the data. The second is None when the server does not say."""
    try:
        db["health_check"].replace_one({"_id": "deploy"}, {"_id": "deploy", "at": now()}, upsert=True)
        rw = db["health_check"].find_one({"_id": "deploy"}) is not None
    except Exception as e:  # noqa: BLE001
        log.warning("mongodb write check failed: %s", type(e).__name__)
        rw = False
    try:
        roles = db.command("connectionStatus")["authInfo"]["authenticatedUserRoles"]
        limited = bool(roles) and all(r.get("db") == db.name for r in roles)
    except Exception:  # noqa: BLE001  (mongomock, or a server that does not report it)
        limited = None
    return rw, limited


@app.get("/api/tools/health")
def health(request: Request):
    s = settings()
    got = (request.headers.get("x-internal-token") or "").strip()
    token_match = bool(got) and hmac.compare_digest(got.encode(), (s.internal_token or "").strip().encode())
    mongo, mongo_error = False, None
    try:
        store().db.command("ping")
        mongo = True
    except Exception as e:  # noqa: BLE001
        log.warning("mongodb ping failed: %s", type(e).__name__)
        # Never echo the message: it can contain the host or credentials.
        mongo_error = "login refused (user name or password)" if type(e).__name__ == "OperationFailure" else type(e).__name__
    if not token_match or request.headers.get("x-wd-public") == "1":
        # Public (or through the site's public proxy): say only whether the service works, never what is configured.
        return {"ok": True, "database": mongo}
    key = s.stripe_secret_key
    rw, limited = _mongo_rights(store().db) if mongo else (False, None)
    return {"ok": True, "site_token_match": token_match, "mongodb_error": mongo_error, "mongodb_limited_user": limited, "configured": {
        "mongodb": mongo, "mongodb_write": rw,
        # True only when the value has the shape of a real key (catches a pasted placeholder name).
        "openai": s.openai_api_key.startswith("sk-"),
        "dataforseo": bool(s.dataforseo_password) and "@" in s.dataforseo_login,
        "stripe": key.startswith(("sk_test_", "sk_live_", "rk_test_", "rk_live_")),
        "stripe_mode": ("live" if key.startswith(("sk_live", "rk_live")) else "test") if key else None,
        "resend": s.resend_api_key.startswith("re_"), "turnstile": bool(s.turnstile_secret),
        "stripe_webhook": s.stripe_webhook_secret.startswith("whsec_"),
        "internal_token": bool(s.internal_token)}}


# ---------------------------------------------------------------------------------------------------------------------
# MCP server (app/mcp_server.py, docs/mcp.md): read-only tools for the owner's AI assistant, with OAuth sign-in.
# Off unless MCP_PUBLIC_URL (this service's public https address) is set.
MCP_PUBLIC_URL = os.environ.get("MCP_PUBLIC_URL", "").strip().rstrip("/")
_mcp = None
if MCP_PUBLIC_URL.startswith("https://") or (MCP_PUBLIC_URL.startswith("http://") and os.environ.get("MCP_ALLOW_HTTP") == "1"):
    from contextlib import asynccontextmanager

    from . import mcp_server

    _mcp_app, _mcp, _mcp_provider = mcp_server.build(settings, rag, lambda: store().db, MCP_PUBLIC_URL)

    @app.post("/api/admin/mcp/consent", dependencies=[Depends(guard)])
    async def mcp_consent(request: Request):
        """Used by the site's admin consent page. {"req"}: what is asking for access. {"req", "email", "allow"}: the
        signed-in admin's answer; returns the address to send the browser to."""
        b = await body_of(request)
        if "allow" not in b:
            p = await run_in_threadpool(lambda: _mcp_provider.pending(b.get("req")))
            if not p:
                raise ApiError("unknown mcp request", 404, "This sign-in request has expired. Start again from your assistant.")
            return json_ok(p)
        email = str(b.get("email") or "").strip().lower()
        if "@" not in email:
            raise ApiError("email missing", 400, "Sign in to the site admin first.")
        return json_ok({"redirect": await run_in_threadpool(lambda: _mcp_provider.approve(b.get("req"), email, bool(b.get("allow"))))})

    @asynccontextmanager
    async def _mcp_lifespan(_app):
        async with _mcp.session_manager.run():
            yield

    app.router.lifespan_context = _mcp_lifespan
    app.mount("/", _mcp_app)   # /mcp, /authorize, /token, /register, /revoke and the /.well-known OAuth documents
