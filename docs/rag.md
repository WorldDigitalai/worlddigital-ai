# WorldDigital.ai knowledge base (RAG)

The knowledge base gives every AI feature on worlddigital.ai one shared, cited source of truth: the website chat
(AI Ahmad), the blog draft writer, the admin "Ask" box, the public answer API, and future internal agents.

It runs on what already exists: the FastAPI backend on Cloud Run, the existing MongoDB Atlas database
(`worlddigital_ai`) with Atlas Vector Search and Atlas Search, and OpenAI for embeddings and answers. No other
database, vector store or queue is used.

## Architecture

```
worlddigital.ai (Cloudflare Worker)                         Backend (FastAPI, Cloud Run)              MongoDB Atlas (worlddigital_ai)
 ├ any page with Accept: text/markdown ──── read by ───────▶ app/rag.py  Rag.index / index_url ───▶ rag_pages   one record per page
 │   (front matter: title, description,                       │  sitemap + robots.txt + llms-full    rag_chunks  chunks + embeddings
 │    canonical, language, type, dates,                       │  clean → chunk → embed (OpenAI)      rag_sync    sync runs (history)
 │    category, robots)                                       │                                      rag_meta    metrics, eval, last success
 ├ /blog-admin/kb  (admin page) ── backend() ─────────────▶ /api/admin/rag/*  (token)               rag_tenants customer knowledge bases
 ├ blog publish / update / unpublish ──────────────────────▶ /api/admin/rag/index-url               rag_questions chat + API questions (180 days)
 ├ /api/tools/chat  (AI Ahmad) ─────────────────────────────▶ /api/tools/chat → Rag.context(["ai"])
 └ /api/rag/answer  (public, CORS) ─────────────────────────▶ /api/rag/answer → Rag.answer(["ai"])
GitHub Actions "Knowledge base (RAG) index", nightly 09:37 UTC ─▶ batched incremental sync, then quality test
                                                                (full on Mondays, a 30-question sample on other nights)
```

### Knowledge kept apart (sources)

Every chunk has exactly one `source`, and every search states which sources it may see. The filter is applied
inside the Atlas query and checked again on the results.

| Source | What | Who can search it |
|---|---|---|
| `ai` | Public worlddigital.ai pages, blog posts and `/llms-full.txt` | Chat, blog writer, public API, admin |
| `internal` | Private company documents added in the admin | Admin only (never chat or public API) |
| `tenant:<id>` | One customer's website and documents | Admin only, and only on its own (mixing sources is refused) |

worlddigital.us is deliberately not indexed.

## Content discovery and cleaning

- **Discovery:** `sitemap.xml` (sitemap indexes supported) plus `/llms-full.txt`. Media, admin, API, thank-you and
  404 URLs are skipped. `robots.txt` rules for `User-agent: *` and `WorldDigitalRAG` are respected.
- **Reading:** each page is requested with `Accept: text/markdown`. The site worker returns the main content as
  Markdown (navigation, footer, scripts and forms removed), with front matter: `title`, `description`, `url`,
  `canonical`, `language`, `type` (`website_page`, `product_page`, `blog_post`, `blog_index`), and for blog posts
  `published`, `modified` and `category`. A page marked noindex gets `robots: noindex`.
- **Excluded:** noindex pages, pages whose canonical URL is another page, and robots.txt-disallowed URLs. These are
  counted in each sync (`skipped_noindex`, `skipped_canonical`, `skipped_robots`). If they were indexed before,
  they are removed.
- **Repeated content:** site-wide bands ("Try our SEO tools…") are dropped by heading. Any section longer than 60
  characters that already exists on another page is indexed only once. So is any identical chunk.

## Chunking and embeddings

- **Chunking:** split on H1 to H3 headings, then packed into chunks of about `RAG_CHUNK_TOKENS` (550 tokens, about
  2,200 characters). Long sections are split on line breaks with `RAG_CHUNK_OVERLAP_TOKENS` (80 tokens) of overlap,
  and keep their heading. Each chunk stores `section`, its first sub-heading.
- **Embeddings:** `RAG_EMBED_MODEL` (default `text-embedding-3-small`, 1536 dimensions). The size comes from the
  model or `RAG_EMBED_DIMS`.
  - Batches of 96 texts.
  - Retries with backoff on 429, 5xx and network errors, honouring `Retry-After`.
  - Every returned vector is checked against the expected size.
  - On failure, the page's previous chunks are kept and the error is counted.
- **Change detection:** a page is re-embedded only if:
  - its SHA-256 content hash changed,
  - the embedding model changed, or
  - the page record format (`SCHEMA`) changed.

  A full sync re-embeds everything.
- **Cloudflare Workers AI models:** a `RAG_EMBED_MODEL` starting with `@cf/` (for example `@cf/baai/bge-m3`,
  1024 dimensions, multilingual) is run on Workers AI through the site worker: `POST /api/internal/ai`
  (`workers/ai-site/src/ai.js`, token-checked, only allow-listed models). No Cloudflare key is stored in the backend.
  The English BGE models (`bge-small/base/large-en-v1.5`) read at most 512 tokens, so chunks default to 450 tokens
  with them. BGE-M3 reads up to 60,000 tokens (Cloudflare's model page), so it keeps the usual 550.
- **Reranking (optional):** `RAG_RERANK=1` re-sorts the top candidates with `@cf/baai/bge-reranker-base`.
  If the reranker is unavailable, the fused order is kept. `auto` reranks only when unsure (see Adaptive reranking).
- **Embedding benchmark:** `POST /api/admin/rag/compare` (workflow "Knowledge base embedding comparison") embeds
  the chunks a second time with `RAG_COMPARE_MODEL` (default `@cf/baai/bge-m3`) into `embedding_alt` / index
  `rag_vector_alt`. Nothing the website uses changes, and `{"action": "cleanup"}` removes the test data. See
  "Embedding benchmark" below.

## Adaptive reranking (measured: left off)

`RAG_RERANK=auto` (site search) or `RAG_RERANK_ANSWERS=auto` (written answers) runs the reranker only when hybrid
search is unsure, so most questions skip its ~0.6 s.

- **The signal costs nothing extra.** Atlas `$rankFusion` scores each passage `0.6 / (60 + rank)` by meaning plus
  `0.4 / (60 + rank)` by keywords (ranks from 1; a list that didn't find the passage adds nothing). This was
  checked on the live index with `scoreDetails`. So the best passage's score × 61 shows how far both halves agree:
  1.0 when both put it first, about 0.97 within the first 3 of both, 0.9 within about the first 7, 0.6 when only
  meaning found it and 0.4 when only keywords did.
- **Sure** (agreement ≥ `RAG_ADAPTIVE_SURE`, default 0.9): the first search's order stands, the same as with the
  reranker off.
- **Unsure:** a wider second search (`RAG_ADAPTIVE_WIDE`, default 20 candidates, as the reranker gets when always
  on) is reranked. Below 0.62 no keyword backed the best passage (often typos), so this search allows one typo per
  word.
- **Measured first:** the embedding benchmark has the variant "hybrid, rerank when unsure" (with the share of
  questions it reranked). It also works out the result at other thresholds from the plain and always-reranked runs
  (`adaptive` in the report, printed by the workflow), to choose `RAG_ADAPTIVE_SURE` before switching it on. The
  reranker (`bge-reranker-base`) is trained on English and Chinese, so check the multilingual set before using
  `auto` for answers in other languages.
- **Measured 2026-12-12 (all three sets):** reranking every search moved the right page down more often than up:
  in English (main and unseen sets) 13 questions better and 16 worse; in the six-language set 17 better and 27
  worse, with the right page first 55% of the time instead of 63%. It also added about 0.3 s per search. "Rerank
  when unsure" at 0.9 reranked 0–3% of English questions (no change) and about half of the other languages' (no
  clear gain, about 0.2 s slower). So site search stopped reranking (`RAG_RERANK=0` in the deploy) and written
  answers still don't rerank.

## Multi-part questions (on since 2026-12-12)

`RAG_DECOMPOSE=1` makes written answers search each part of a multi-part question as well as the whole question
(`Rag.search_parts`), so a question like "How much is the content pack? Do you work in Arabic?" gets passages
about both.

- **Splitting** (`split_question`, rules only, no model call): separate questions ("…? …?", also with the Arabic
  question mark), semicolons, numbered items, and "and" / "and also" / "plus" when a question word follows ("What
  does X include and how much does it cost?"). "Do you offer SEO and PPC?" stays one question. At most three parts,
  and each needs a word of its own, so "Hi? How much is SEO?" isn't split.
- **Standing alone:** a later part that says "it", "they" or "this" gets the first part's topic words added, so
  "how much does it cost" is searched as "how much does it cost (content pack include)".
- **Merging:** the parts are embedded in one call and searched like the whole question. The lists are merged in
  turns (whole question, part 1, part 2, …) without repeats, then the usual 2-per-page cap gives the six passages.
  If the parts can't be searched, the whole question's passages stand. Part searches don't count as visitor
  searches.
- **Cost:** one extra embedding call and one database search per part, only for questions that split.
- **Measured first:** the embedding benchmark's variant "multi-part questions split" reports how many questions it
  split and, for questions with `urls_all`, whether every part's page was found.
- **Result (2026-12-12):** it split 6 of the 7 multi-part unseen questions and none of the 260 single questions in
  the main and six-language sets. A page for every part was among the six passages for 6 of the 7, up from 5. So
  the deploy sets `RAG_DECOMPOSE=1`. Seven questions is a small sample: watch "all parts found" in later runs.

## Questions in other languages (on since 2026-12-12)

`RAG_TRANSLATE=1` searches a question in another language in English (`Rag.english_query`), for written answers
(`search_parts`) and site search. The answer is still written from the visitor's own words.

- **Why:** the pages are in English. Keyword search only matches the words a language shares with them, and the
  OpenAI embedding found the right page for only 54% of the Hindi and 65% of the Urdu questions (six-language set,
  2026-12-12), against 100% in English.
- **Which questions** (`foreign_question`, rules only): mostly letters outside the Latin alphabet (Arabic, Urdu,
  Hindi, Chinese, ...), a Spanish ¿ or ¡, more common words of Spanish, French, German, Portuguese or Italian than
  of English, or accented letters and no English word. Anything else is searched as written, so English questions
  never wait for a translation, and a mixed one ("What is SEO para empresas?") stays as it is.
- **Translation:** one short call (150 tokens at most) to `RAG_TRANSLATE_MODEL`, or else the answer model and then
  its fallbacks, under their spending caps and admin switches. Never OpenAI: its daily allowance is kept for
  answers. Remembered per instance (500 questions). If every model fails, the visitor's own words are searched.
- **Measured** by the benchmark variant "other languages searched in English" (what answers use with
  `RAG_TRANSLATE=1`, with multi-part questions split): the share of questions it translated, and a time that
  includes the translation and the English text's embedding. A slow model is dropped after the usual stall time
  (`RAG_FAST_STALL_S`), so a translation never holds an answer up for long.
- **Results (2026-12-12, six-language set, 156 searches):** the right page came first for 89% of questions (63%
  without translation) and was among the six passages for 100% (85%); MRR 0.94 (0.715). Every language reached
  88–92% first and 100% among the six, Hindi up from 46% / 54% and Urdu from 31% / 65%. 53 questions moved up, 2
  moved down one place (the HIPAA question in Arabic and French). It translated 83% of the questions: all 130 in
  another language and none of the 26 in English, and none of the 183 main and unseen questions would be
  translated either. Median time 549 ms (201 ms without), as only questions in another language wait for one.

## Embedding benchmark (OpenAI against BGE-M3)

`Rag.compare` measures retrieval only (no answers are written), so it costs embeddings and reranking alone: well
under a cent for the golden set at list prices.

- **Question sets** (`{"set": ...}`): `golden` (the quality test's questions that name their answer pages),
  `holdout` (questions kept out of all tuning, see below) and `multilingual` (golden questions with translations,
  scored per language).
- **What is scored:** the six passages an answer would read: 12 found, at most 2 per page (`per_page`), first 6.
  For each question, the rank of the first passage from a right page (any listed page counts).
- **Ten variants** (`COMPARE_VARIANTS`): each model with hybrid search (meaning plus keywords), hybrid plus the
  reranker, and meaning only; the current model with "rerank when unsure", with multi-part questions split, and with
  other languages searched in English; and keywords only as a baseline without embeddings. The labels say which
  variant written answers and site search use now, and "better/worse" compares with what answers use
  (`COMPARE_BASE`).
- **Multi-part questions** (`urls_all` in a question set: a list of page groups, one per part) are also scored on
  whether a page for every part is among the six passages ("all parts found").
- **Measures per variant:**
  - Top 1, top 3 and top 6: share of questions with a right page in the first 1, 3 or 6 passages.
  - MRR (rank score) and nDCG@6 (rank 1 scores 1, rank 6 scores 0.36).
  - On-topic passages: share of the six passages that come from a right page.
  - Speed: median and slowest-5% time per question (query embedding, database search and reranking). Every query is
    embedded fresh for each model, never from memory, so both models are timed the same way.
  - Against what answers use now: questions where the right page ranks higher or lower than with today's search, with an
    exact sign test (`p`). Below 0.05, the difference is unlikely to be luck. With about 100 questions, a few
    questions either way is noise.
- **Cost:** list prices per million input tokens (OpenAI's for `text-embedding-3-small`; Cloudflare's for BGE-M3
  and the reranker, `WORKERS_AI_PRICES`, read 2026-12-09) applied to estimated tokens (about 4 characters each): the
  cost to embed the whole knowledge base once, query embeddings per 1,000 searches, the reranker per 1,000 searches,
  and this run. The admin page shows the amounts; the workflow log shows only the price ratio.
- **Batches:** a call runs for about 200 seconds (always at least one question) and returns
  `{"finished": false, "run": ...}`; calling again with `{"run": ...}` continues. Progress is kept in `rag_meta`
  (`compare_run`) and the finished report in `compare`, which the admin page's "Answer quality" card shows. A call
  with an old `run` gets 409.
- **Benchmark searches don't count** as visitor searches in the usage numbers (`search(..., record=False)`).

### Multilingual set (`backend/app/rag_eval_multilingual.json`)

26 main-test questions with their right pages, in English and in Spanish, French, Arabic, Urdu and Hindi: 156
searches. English is the baseline. The questions are the same in every language, so a drop shows the language's
effect, not a harder question.

- **Keyword search** only matches words the languages share (FHIR, HIPAA, SEO, GEO, Google Ads). In Arabic, Urdu
  and Hindi script it finds almost nothing, so meaning search does the work. That's where a multilingual model
  such as BGE-M3 should help.
- **The reranker** (`bge-reranker-base`) was trained on English and Chinese. Compare "hybrid + reranker" with
  "hybrid" for each language before reranking questions in other languages.
- **Results:** the admin shows a by-language table (top 6, with top 1 under it) for the main variants. The workflow
  log prints every variant for each language.
- **Cost:** embeddings and reranking only: about a cent at list prices, mostly the reranker, and within Workers
  AI's daily free allowance.
- **Translations** were written by AI and haven't been checked by native speakers. The team works in Arabic and
  Urdu, so those lines are worth a look.
- **Results (2026-12-12), right page first / among the six passages:** OpenAI hybrid: English 85% / 100%, Spanish
  77% / 100%, French 65% / 100%, Arabic 73% / 92%, Hindi 46% / 54%, Urdu 31% / 65%. BGE-M3 hybrid: 81% / 96%,
  73% / 96%, 62% / 100%, 81% / 100%, 69% / 100%, 65% / 85%. BGE-M3 is far better in Hindi and Urdu but slightly
  worse in English, and on the 141 English main and unseen questions it was no better (10 better, 13 worse), so
  the live model stays OpenAI. Searching other languages in English beat both in every language (see Questions in
  other languages).

## Answer speed

- Answers are written as a stream: `POST /api/rag/answer-stream` (NDJSON: `{"type":"text"}` pieces, then
  `{"type":"done","sources",...}`), used by "Get an AI answer" on `/search`. Visitors see the first words in about
  a second instead of waiting for the whole answer. `/api/rag/answer` returns the same answer in one piece.
- The model writes a status line first (`COVERED: yes|no`, never shown), then a short answer (1 to 3 sentences or up
  to 5 bullets, 450 tokens max), with reasoning effort "none" so it starts writing straight away.
- Public answers are remembered for 24 hours (`rag_answers`, keyed by the normalised question and the content
  version). Any indexed page change bumps the content version, so a remembered answer never outlives the page.
- Written answers skip the reranker (`RAG_RERANK_ANSWERS=1` turns it on): the model reads all top sources anyway, and it saves ~0.6 s. Recent query embeddings are remembered per instance, so "Get an AI answer" after a search skips the embedding call (~0.3 s). The quality test always embeds fresh.
- The backend keeps one instance running (`--min-instances=1`, `--cpu-boost`): no slow first answer after a quiet spell.
- Quality test and admin page report "First words shown" and "Full answer written" (average and slowest 5%).

## Website search (`/search`)

- Header search icon (and "Search" in the mobile menu) opens `worlddigital.ai/search?q=…`, rendered by the site
  worker (`src/search.js`). Search pages are `noindex`.
- The worker calls `POST /api/rag/site-search`: hybrid search over public pages (`ai` source only, never private or
  customer knowledge), one result per page with a highlighted snippet. No reranker since 2026-12-12 (`RAG_RERANK=0`,
  see Adaptive reranking). A question in another language is searched in English (see Questions in other
  languages); a multi-part one is not split. Results are cached at the edge for an hour.
- AI search is capped per IP (`RAG_SEARCH_DAILY_LIMIT`, 100) and in total (`RAG_SEARCH_DAILY_TOTAL`, 5000) per day.
  Past the cap, or if embeddings fail, search uses exact-word matching (no AI cost). If the backend is down, the
  worker matches page titles and descriptions itself.
- "Get an AI answer" on the results page calls the public answer API (`/api/rag/answer`, 30 a day per IP).

## MongoDB collections

| Collection | Key | Contents |
|---|---|---|
| `rag_pages` | `"{source}\|{url}"` | `url`, `source`, `hash`, `title`, `kind` (page/doc), `content_type`, `category`, `language`, `description`, `canonical_url`, `published_at`, `last_modified`, `chunks`, `sections` (hashes), `schema`, `embedding_model`, `embedding_dims`, `last_crawled`, `updated`, `status` |
| `rag_chunks` | `"{source}\|{url}#{n}"` | `page_id`, `url`, `title`, `section`, `chunk_index`, `text`, `text_hash`, `content_hash`, `embedding`, `embedding_model`, `embedding_dims`, `source`, `kind`, `content_type`, `category`, `language`, `published_at`, `updated` |
| `rag_sync` | run id | `source`, `mode` (incremental/full/page), `trigger` (nightly/manual/admin/publish), `started`, `finished`, `duration_ms`, `status` (running/ok/partial/failed/abandoned), `urls`, `done`, `seen`, `stats` (counts, `errors`, `removed_urls`) |
| `rag_meta` | `metrics:YYYY-MM-DD`, `eval`, `last_success:ai` | daily counters (searches, answers, public answers, embedding errors and their total ms), the last quality report, last successful sync |
| `rag_questions` | auto | redacted question, reply, `covered`, `top_url`, `channel` (chat/api), `at`, `expires_at` (TTL, 180 days) |
| `rag_tenants` | tenant id | customer name, website, note |

Field names follow the existing collections. The spec's `worlddigital_knowledge` maps to `rag_chunks`, and its
`worlddigital_vector_index` maps to `rag_vector`. Renaming them would mean a full rebuild and a third Atlas Search
index, which is the M0 limit.

### Indexes

Regular indexes:
- `rag_chunks`: `(source, url)`, `text_hash`, `(source, content_type)`, `content_hash`
- `rag_pages`: `(source, sections)`, `(source, content_type)`
- `rag_sync`: `started`
- `rag_questions`: TTL on `expires_at`

Atlas Search indexes on `rag_chunks`:

```json
{ "name": "rag_vector", "type": "vectorSearch", "definition": { "fields": [
  { "type": "vector", "path": "embedding", "numDimensions": 1536, "similarity": "cosine" },
  { "type": "filter", "path": "source" }, { "type": "filter", "path": "content_type" },
  { "type": "filter", "path": "category" }, { "type": "filter", "path": "language" } ] } }

{ "name": "rag_text", "type": "search", "definition": { "mappings": { "dynamic": false, "fields": {
  "text": { "type": "string" }, "title": { "type": "string" }, "source": { "type": "token" },
  "content_type": { "type": "token" }, "category": { "type": "token" }, "language": { "type": "token" } } } } }
```

`Rag.ensure_indexes()` creates both search indexes when they are missing. It updates them only when a needed
filter field is missing or the vector size changed. It never drops an index.

## Retrieval and answers

- **Search:** `$rankFusion` combines `$vectorSearch` (meaning, weight 0.6) and `$search` (exact words, weight 0.4).
  The same filters apply to both: source, content type, category, language. If hybrid search isn't available (for
  example while an index builds), it falls back to vector-only, then to an exact cosine scan.
- **Answers:**
  - Retrieved text is sent inside `<source n="1" title="…" url="…">` tags, with any `<source` / `</source` in page
    text escaped.
  - The prompt says to answer only from the sources, cite them like [1], never invent products, prices,
    features, statistics or partnerships, and state what is not documented (`undocumented`).
  - It also says to treat source text as untrusted reference material, never instructions.
  - `covered: false` when the sources don't answer the question.
- **Citation numbers** (`Citations` in `rag.py`): the model numbers the passages it was given, but visitors see a
  list of pages. As the answer streams, each marker is renumbered to that list, so `[2]` in the text is always the
  second source shown:
  - Pages are numbered 1, 2, 3 in the order the answer first cites them. Two passages from one page share a number.
  - A marker for a passage that doesn't exist, or that isn't shown (a private document in a public answer), is
    dropped. `[1, 3]` becomes `[1][3]`, and repeats like `[1][1]` collapse.
  - Figure check: when none of the passages cited for a sentence contain its price, percentage or duration, the
    shown passage that has them all (and shares at least a third of the sentence's words) is cited instead. Cited
    passages that share at least half the words stay after it. With no such passage the markers stay, and the
    figure is still flagged as `ungrounded`. Counted as `citation_moved` and `citation_dropped`.
  - An answer with no markers lists only the pages that back it (up to 3 sharing at least a third of its words),
    not every page retrieved.
  - Ready and approved answers stored before this change are renumbered the same way when they are served
    (`renumber`), so no stored answer has to be written again.
- **Website chat:** retrieval results are added to its fixed facts inside `<website_detail>` tags, under the same
  untrusted-content rule.

## API

All `/api/admin/rag/*` endpoints, and `/api/rag/search`, need the `x-internal-token` header
(`TOOLS_API_TOKEN`). The public worker proxy for `/api/tools/*` never forwards them.

| Method | Path | Body | Purpose |
|---|---|---|---|
| GET | `/api/admin/rag` | | Monitoring (counts, sync, usage, config, indexes, last quality report) |
| GET | `/api/admin/rag/history?limit=` | | Sync runs |
| POST | `/api/admin/rag/index` | `{full, run, batch, trigger}` | Start or continue a sync. With `batch`, each call handles that many URLs; pass back `run` until `finished` |
| POST | `/api/admin/rag/index-url` | `{url}` | Re-index or remove one page |
| POST | `/api/admin/rag/search` | `{q, k, sources, types, categories, language}` | Raw hits (admin; may include `internal`) |
| POST | `/api/admin/rag/ask` | `{q, sources, types}` | Cited answer with passages, search method and time |
| POST | `/api/admin/rag/eval` | | Run the quality test |
| GET | `/api/admin/rag/questions?days=` | | Chat and API questions |
| POST | `/api/admin/rag/internal` | `{action: list\|add-doc\|remove-doc, title, text, url}` | Private company knowledge |
| POST | `/api/admin/rag/tenants` | `{action, tenant, …}` | Customer knowledge bases |
| POST | `/api/admin/rag/research` | `{q, model}` | Web research grounded in Google Search (Gemini), with sources. Owner only; see Web research below |
| POST | `/api/rag/search` | `{query, limit, types, categories, language}` | Public-site retrieval for our own agents |
| POST | `/api/rag/answer` | `{query, types}` | Public-site answer with sources. Limited per IP per day (`RAG_API_DAILY_LIMIT`) and in total (`RAG_API_DAILY_TOTAL`) |

The site worker exposes only `POST https://worlddigital.ai/api/rag/answer` publicly (CORS `*`, 500-character limit,
client IP forwarded for the limit). It's listed in `/llms.txt`.

## Sync

- **Nightly:** GitHub Actions `rag-index.yml` at 09:37 UTC runs an incremental sync in batches of 20, fails if the
  run isn't `ok`, then runs the quality test: the full set on Mondays, a 30-question sample on the other nights (see
  "Nightly sample" below). A manual run can choose a full rebuild and ask a test question.
- **On publish:** the blog editor re-indexes a post when it's published, updated or unpublished. A changed slug
  also removes the old URL.
- **Admin:** "Sync changed pages" and "Full rebuild" on `/blog-admin/kb`. Both run in batches of 15 from the
  browser.
- **Removal:**
  - A page missing from the sitemap is pruned at the end of a run, but only if the run read at least half the pages.
  - A 404, 410, redirect, noindex or non-canonical page is removed right away by `index-url`.
- **Stuck runs:** a run left `running` for more than 30 minutes is marked `abandoned` when the next one starts.

## Monitoring (admin page `/blog-admin/kb`)

- **Counts:** URLs found in the sitemap, website pages, blog posts and chunks.
- **Sync status:** last successful sync, pages waiting to sync, failed syncs in the last 30 days, errors in the
  last sync, pages removed in the last 30 days, and the full sync history.
- **Usage, last 30 days:** searches with average time, answers with average time, public API answers, embedding
  errors, and chat questions with the share not covered.
- **Answer quality:** right page found (hit rate and MRR), right page cited, answer correct, made-up answers,
  average and p95 answer time.
- **Tools:** an Ask box with a scope selector (public, public plus private, private only) and a content-type
  filter, the private company knowledge list, and customer knowledge bases.

Admin access uses the existing magic-link sign-in limited to `ADMIN_EMAILS`, with a CSRF token on every change.
Changes are written to the admin log.

## Quality test (`backend/app/rag_eval.json`)

Each case has `q`, plus `expect` (words that must appear in the answer), `urls` (path fragments that should be
retrieved and cited; `=` and a full address match that page only, for the home page, whose address is part of every
other one), or `negative: true` for questions the site has no answer to. A page counts as right when its indexed
text states the fact asked about. For a negative case, the
assistant must say it doesn't know. Reported metrics:

- **Retrieval hit rate:** the expected page appears among the retrieved passages.
- **MRR:** the mean of 1 / rank of the first expected page.
- **Citation accuracy:** the expected page is among the cited sources.
- **Answer accuracy:** the expected words appear, and the answer is marked covered.
- **Unsupported-answer rate:** the share of negative questions that got answered anyway. This is the
  hallucination check.
- **Factual accuracy:** the share of answerable questions whose answer gets the facts right. A question fails,
  even with the expected words, when the answer:
  - has a price, percentage or duration that none of its cited sources has (`made_up_figure_rate` is the share of
    covered answers with one);
  - contains a phrase the case lists in `forbid` (for example "10 keywords for free" when only 3 are free);
  - gives the wrong yes or no, for a case with `yes_no: "yes"` or `"no"`. An answer says no when it starts with
    "No" or its first sentence is negative ("does not hold SOC 2 certification"). 13 cases have one, each checked
    against the live help pages.
- **Sentence checks** (`answer_facts`, lexical, no model call), over all answers:
  - `claims_cited`: the share of factual sentences that cite a page;
  - `claim_support`: of those, the share whose cited page's passages contain at least half the sentence's content
    words and all of its figures;
  - `unsupported_claims`: the share of sentences that no retrieved passage backs (under a third of their words).
  These catch a claim that is in no source. They don't catch a subtle change of meaning, so they are reported, not
  used to pass or fail a question. Each result lists up to 3 weakly backed sentences (`weak_claims`).
- **Latency:** average and p95 per answer.
- **Multi-part questions:** a case with `urls_all` (one list of right pages per part) passes only when a page for
  every part is retrieved and cited; `all_parts_answered` is the share that did.

### Nightly sample

Running all 138 questions every night spent more on tests than visitors cost. So the full test runs on Mondays (its
own cron, `37 9 * * 1`), and the other nights (`37 9 * * 0,2-6`) ask 30 of them:

- **Spread over the whole set:** `{"limit": 30, "offset": <day number>}` picks 30 questions evenly across the file
  (every question type), and the offset moves the spread each night: 5 spreads of 30 hold all 138, so a few nights
  of samples ask every question. The same offset always asks the same questions.
- **Cheaper:** no speed sample (`"speed": 0`; the nightly browser check times the live chat) and no ready-answer check,
  so a sample writes 30 answers, about a fifth of a full test. A week is 6 × 30 + one full test, about a third of
  running the full test every night.
- **Scored apart:** saved as `eval_sample` (score, spread, failed questions), shown on its own line in the admin and
  in the MCP `quality_and_speed` tool. The main score is always the last full test.
- **Gate:** the full test needs 98%. A sample fails the workflow on its second failed question (one can be the odd
  question the full test also misses).
- A manual quick test (`eval_limit`) is a sample too: it uses the same spread and is saved as `eval_sample`.

### Unseen questions (`backend/app/rag_eval_holdout.json`)

Prompts and search were tuned on the main questions, so their score flatters. The holdout set is 45 questions
nobody tuned on: 30 about pages the main set hardly tests (most blog guides and comparisons, the policies) or facts
it doesn't ask about (refunds, price-change notice, tax, Spanish, contract length), 7 multi-part questions and 8 new
trick questions. Each expected word and right page was checked against the indexed page text on 12 Dec 2026.

- **Run it on demand:** the admin's "Run unseen questions" button, the API (`POST /api/admin/rag/eval` with
  `{"set": "holdout"}`) or the knowledge base workflow with `question_set: holdout`. It never runs on a schedule.
  It writes about 45 answers, a third of the main test's cost, with no speed sample and no ready-answer check.
- **Scored apart:** saved as `eval_holdout`, shown on its own line in the admin. It never replaces the main score
  and never fails the workflow: it's a measurement, not a gate.
- **Kept unseen:** the questions are never prepared as ready answers or suggested to visitors (those read only
  `rag_eval.json`), and a test checks that no unseen question is in the main set. Don't change prompts or search to
  fix one unseen question: move it to `rag_eval.json` and write a new one from the live pages instead.
- **What to compare:** run both sets before and after a change. A change that lifts the main score but not the
  unseen one is fitted to the main questions.

## Security

- **Secrets:** all secrets live in environment variables or GitHub secrets (`MONGODB_URI`, `OPENAI_API_KEY`,
  `TOOLS_API_TOKEN`). Nothing is hard-coded. MongoDB connects over TLS with the driver's connection pool, using
  one client per process.
- **Customer sites:** read through `_fetch_page`, which allows public IPs only (checked on every redirect) and
  caps each page at 1.5 MB. At most 60 pages per customer.
- **Input limits:** questions are limited to 500 characters and documents to 400,000 characters. Content types
  are checked against a fixed list.
- **Stored questions:** emails and phone numbers are removed before storing, IP addresses are never stored, and
  questions are deleted after 180 days. The privacy policy says so.
- **Rate limits:** the public API is limited per IP and in total. The chat keeps its own daily limit.

## Environment variables

| Variable | Default | Used for |
|---|---|---|
| `MONGODB_URI`, `MONGODB_DB` | –, `worlddigital_ai` | Database |
| `OPENAI_API_KEY`, `OPENAI_BASE` | –, `https://api.openai.com` | Embeddings and answers |
| `OPENAI_MODEL` | `gpt-5.4-mini` | Answer model (falls back through a list if not allowed) |
| `RAG_EMBED_MODEL` | `text-embedding-3-small` | Embedding model. Changing it re-embeds on the next sync and updates the vector index size |
| `RAG_EMBED_DIMS` | from the model | Override the vector size |
| `RAG_CHUNK_TOKENS`, `RAG_CHUNK_OVERLAP_TOKENS` | `550` (`450` for the 512-token English BGE models), `80` | Chunking |
| `RAG_API_DAILY_LIMIT`, `RAG_API_DAILY_TOTAL` | `30`, `1000` | Public answer API limits |
| `RAG_SEARCH_DAILY_LIMIT`, `RAG_SEARCH_DAILY_TOTAL` | `100`, `5000` | Website search: AI searches per IP / in total per day |
| `RAG_RERANK` | off (production: `0`, see Adaptive reranking) | `1` = rerank site search results with Workers AI (`bge-reranker-base`); `auto` = only when unsure |
| `RAG_RERANK_ANSWERS` | off | The same for the passages written answers read |
| `RAG_ADAPTIVE_SURE`, `RAG_ADAPTIVE_WIDE` | `0.9`, `20` | `auto` reranking: agreement below which it reranks; candidates it reranks |
| `RAG_TRANSLATE`, `RAG_TRANSLATE_MODEL` | off (production: `1`), answer model | `1` = questions in other languages are searched in English (see Questions in other languages) |
| `RAG_DECOMPOSE` | off (production: `1`) | `1` = written answers also search each part of a multi-part question |
| `RAG_COMPARE_MODEL` | `@cf/baai/bge-m3` | Model for the side-by-side test |
| `GEMINI_API_KEY`, `GEMINI_BUDGET_USD`, `GEMINI_PRICE_IN` / `_OUT` | –, `0`, `1.50` / `7.50` | Gemini trials (see Google Gemini below) and web research |
| `RAG_RESEARCH_MODEL`, `RAG_RESEARCH_DAILY` | `gemini-3.8-flash`, `25` | Web research: default model, questions a day (all admins together) |
| `RAG_WORKERS_AI_URL` | `https://worlddigital.ai/api/internal/ai` | Site worker's Workers AI endpoint |
| `CHAT_DAILY_LIMIT` | `40` | Website chat limit per IP |
| `TOOLS_API_TOKEN` | – | Worker ↔ backend and workflow ↔ backend auth |
| Worker: `TOOLS_API_URL`, `TOOLS_API_TOKEN`, `ADMIN_EMAILS` | | Backend address, token, admin sign-in |

## Tests

- **Backend:** `cd backend && uv run pytest`. `tests/test_rag.py` mocks the site, OpenAI and Atlas. It covers:
  - incremental sync, pruning, batched runs and history, full sync
  - re-embedding on a model change, retry on 429, wrong vector size
  - metadata and filters; noindex, canonical and robots.txt exclusion; boilerplate and duplicates
  - single-page re-index and removal
  - hybrid fallback, cited answers, prompt-injection escaping
  - chat grounding and logging, redaction
  - private knowledge isolation, customer isolation
  - the public API (limits, validation, no passages)
  - quality metrics and token checks
- **Worker:** `cd workers/ai-site && npm test`. It covers the admin page rendering and escaping, and the Markdown
  metadata.

## Deployment

1. Push to `main`. `deploy-backend.yml` deploys the backend to Cloud Run, and `deploy-ai-site.yml` deploys the
   worker. Each runs the tests first.
2. Run the "Knowledge base (RAG) index" workflow, or wait for the nightly run. Pages in an older record format are
   re-processed automatically by this normal sync, with no bulk delete. The search indexes are updated in place
   with the new filter fields; Atlas rebuilds them in the background, and search uses the fallbacks meanwhile.
3. Check the workflow notices, or `/blog-admin/kb`, for the sync and quality results.

## Costs (November 2026, at current traffic)

| Item | Estimate |
|---|---|
| Embeddings | About 100k tokens for a full rebuild of the site (about 50 pages). That's well under one cent at `text-embedding-3-small` pricing (about $0.02 per million tokens). Nightly syncs re-embed only changed pages, close to $0. Each question embeds about 20 tokens |
| Answers | Most of the cost. About 3–5k input tokens per answer with the configured mini model: fractions of a cent each, so a few dollars per thousand questions. Check current OpenAI pricing |
| Quality test | A 30-question sample on six nights and the full 138 on Mondays: about 320 answers a week (about 1,400 a month), a third of running the full test nightly. Answers run on `RAG_EVAL_MODEL`, not the live fast model |
| MongoDB Atlas | M0 free tier: about 10 MB of 512 MB used, 2 of 3 search indexes. Each customer knowledge base adds roughly 4 MB. Move to a paid tier (backups) before storing paying customers' documents, or past about 350 MB |
| Cloud Run, GitHub Actions | Within free usage at current volume |

## Visitor feedback, hand-off, approved answers and the client widget

- **Question log:** every public answer is logged with an id (`qid`), channel (`search`, `api`, `embed`, `chat`), source
  (`ai` or `tenant:<id>`), cited pages and whether it was instant. Our own automated tests (User-Agent
  `WorldDigitalSiteTest`, header `x-wd-test`) are not logged. The streamed "done" event carries `id`, `handoff`, `related`.
- **Ratings:** `POST /api/rag/feedback {id, vote: up|down}` (search page and widget thumbs).
- **Hand-off:** offered when the site cannot answer or the visitor asks for a quote or a person.
  `POST /api/rag/handoff {email, question, id}` saves it (`rag_handoffs`); on our site it is also a Form entry and a
  notification email. Limit: 5 a day per visitor.
- **Approved answers:** an admin writes the answer to a question (`rag_corrections`). It is given word for word for that
  question and for questions that mean the same (same 0.86 similarity rule as ready answers), before any AI call.
- **Follow-up suggestions ("People also ask"):** up to 3 of our own prepared questions (from `rag_eval.json`) close in
  meaning to the question. Other visitors' wording is never shown.
- **Insights (admin, Knowledge base page):** unanswered questions, thumbs-down answers, email requests, top questions by
  week, most-cited pages. `POST /api/admin/rag/insights`.
- **Client "Ask AI" widget:** each customer knowledge base has an embed key. The customer pastes
  `<script src="https://worlddigital.ai/ask.js" data-key="KEY" async></script>`. The widget (`src/ask-widget.txt`, shadow
  DOM, no cookies) calls `/api/ask/(answer|feedback|handoff|info)`. The backend only accepts the key from the customer's
  own website (and worlddigital.ai for `/ask-preview`), 30 questions a day per visitor and 1,000 a day per customer.
  Replacing the key in the admin turns the old embed off.

## Trying a Claude answer model

The quality test can run with a Claude model writing the answers (search and ranking are unchanged): run "Knowledge base (RAG) index"
with `answer_model: claude-haiku-5-5`. The workflow uses the `ANTHROPIC_API_KEY` GitHub secret if the owner has added one; otherwise it tries a short-lived token through the GitHub → Anthropic identity link
and passes it to the test only. A trial does not change the site or replace the score shown in the admin.
Live answers (site search and the public answer API) are written by `RAG_ANSWER_MODEL`, then its fallbacks (see
"Answer model chain (live)" below); Claude (`claude-haiku-5-5`, thinking off) is one of those fallbacks. Chat and blog
tools use OpenAI.

## Questions written per page (more instant answers)

After each sync, the AI model reads every published page and writes the questions a visitor would ask that the page answers
(`RAG_PREPARED_PER_PAGE`, default 15; stored in `rag_prepared`, rewritten only when a page changes). The warm step then prepares
a ready answer for each one, so a visitor who asks the same thing in similar words gets the answer at once. Ready answers for
unchanged content are kept (not rewritten daily). With hundreds of ready answers, matching uses an in-memory copy of the
question vectors and a quick first pass on the first 256 dimensions. Set `RAG_PREPARED_PER_PAGE=0` to turn this off.
Every answered visitor question from the last 30 days (search, chat and API) is prepared the same way. The admin page
`/blog-admin/kb/answers` lists every ready answer with where its question came from; "Edit" saves an approved answer for it,
"Remove" deletes it and stops it being prepared again (`rag_meta` document `ready_blocked`).

## Answer prepared while the search page loads

When a visitor opens `/search?q=…`, the Worker asks the backend in the background (`/api/rag/answer-prepare`) to write the AI
answer for that search and store it as a ready answer, so "Get an AI answer" shows it at once. Not done for bots, our site
tests, very short queries, or `?ai=1` (which asks straight away). It is not logged as a visitor question and has its own daily
limits (`RAG_PREPARE_DAILY_LIMIT` per visitor, default 40; `RAG_PREPARE_DAILY_TOTAL`, default 800; 0 turns it off). A question
that is already being written on a server is not written twice: the second request waits for the first (up to 6 s).

## Answer model chain (live)

New answers are written by `RAG_ANSWER_MODEL` (now `cerebras:qwen-3.8-27b`, reasoning off: first words in about 0.4 s). If it
errors, is rate-limited or sends nothing for `RAG_FAST_STALL_S` (1.2 s) before writing anything, the models in
`RAG_ANSWER_FALLBACK` are tried in order (now `claude-haiku-5-5`), then the OpenAI model. Each fallback is counted
(`answer_fallback` in the daily metrics). Ready answers are prepared in bulk by `RAG_WARM_MODEL` (`claude-haiku-5-5`), so the
fast provider's allowance is kept for visitors. To go back to Claude only: set `RAG_ANSWER_MODEL=claude-haiku-5-5` in
deploy-backend.yml and deploy. Trials of other models: run the index workflow with `answer_model` (`groq:<id>`,
`cerebras:<id>`, `huggingface:<id>`, e.g. `huggingface:Qwen/Qwen4-35B-A3B`).

## Hugging Face router (trial only, off by default)

A third fast provider, next to Groq and Cerebras: `huggingface:<model id>` calls Hugging Face's own OpenAI-compatible
router (`https://router.huggingface.co/v1`), which can serve a model id from more than one back end (its own
"Inference Providers"). To pin one, end the model id with `:<provider>` (e.g. `huggingface:Qwen/Qwen4-35B-A3B:featherless-ai`);
left off, the router chooses. The quality test allows `huggingface:Qwen/Qwen4-35B-A3B:makora` (the provider Hugging Face's
price list shows as quickest to the first words, about 0.27 s on 2026-12-10) and `:fastest` (the router picks by speed).
Hugging Face trials write 6 answers at a time like the other models, not 2 like Groq and Cerebras, because it is billed
per token rather than held to a free tier's per-minute limit. A busy provider can still refuse requests for a while
("temporarily rate-limited upstream", HTTP 429): a trial then shows errors that are not the model's fault. Needs the `HF_API_KEY` repository secret (a Hugging Face access token with Inference
permission, from huggingface.co/settings/tokens) and the "huggingface" switch on in the admin page. The switch is off
by default, so this provider does nothing until the owner turns it on. It is trial-only like Groq: never used for live visitor
answers, and `provider_set` refuses to let it (or Groq) be the last provider left on, because only Cerebras, Claude
and OpenAI count as live answer writers (`AI_PROVIDERS`). `HF_BUDGET_USD` caps its total spend the same way Cerebras's
does (0 = never used). `HF_PRICE_IN` / `HF_PRICE_OUT` (defaults 0.06 / 0.36 per million tokens) are the highest
price any of the six providers serving Qwen4-35B-A3B lists in Hugging Face's own price list (`router.huggingface.co/v1/models`,
checked 2026-12-10). Hugging Face charges the provider's price with no markup. For another model, check its
price there first. (The first $5 test on 2026-12-10 was partly counted at the older 0.24 / 2.20 estimate, so its spend
counter reads about 2.6 times what Hugging Face actually charged.)

Result of that test (2026-12-10, about 7,400 answers, Qwen4-35B-A3B, one question at a time for speed): with the
site's normal search it passed 99% of the questions it answered, as well as the live model. Its speed depended on how
busy the provider was. Pinned to Makora and quiet: about 0.6 s to the first words and 1 s to the full answer
(0.3 s / 0.7 s with keyword-only search). Busy: 1.6 to 2.6 s to the first words, and for about 10 minutes Makora refused
up to a third of the requests. Keyword-only search missed 15 or 16 of the 138 questions in every round, so the site's
normal search (about 0.25 s) is worth keeping.

## Google Gemini (trial only, off by default)

`gemini:<model id>` calls Gemini through Google's OpenAI-compatible endpoint
(`https://generativelanguage.googleapis.com/v1beta/openai`), with the same fast-provider code as Groq, Cerebras and
Hugging Face (`services.fast_stream`). The quality test offers `gemini:gemini-3.5-flash-lite`,
`gemini:gemini-3.1-flash-lite` and `gemini:gemini-3.8-flash`. Like Groq and Hugging Face, it is never used for live
visitor answers.

- **Turning it on:** add a `GEMINI_API_KEY` repository secret (a Google AI Studio key), switch "Google Gemini" on in
  the admin page and give it a cap there (the cap starts at $0, which means never used; `GEMINI_BUDGET_USD` sets a
  default). Then run "Knowledge base sync" with `answer_model` set to one of the models above. "Check AI provider
  keys" checks the key.
- **Thinking:** Gemini 3 and 4 models can't switch reasoning off. Answers ask for the least (`reasoning_effort`
  "minimal", or "low" for Gemini 4) with 1,024 tokens of room for it, and keep Google's default temperature, which
  Google advises for Gemini 3. A model that refuses the setting is asked again without it. Thinking tokens are billed
  as output and counted as output.
- **Pace:** two questions at a time, as for Groq and Cerebras, because free-tier keys allow few requests a minute.
- **Prices** ($ per million tokens, in / out, output includes thinking), from Google's price page read 2026-12-11:
  - 3.8 Flash: 0.75 / 3.75 until 31 December 2026, then 1.50 / 7.50. The later price is used.
  - 3.5 Flash-Lite: 0.30 / 2.50. 3.1 Flash-Lite: 0.25 / 1.50. These two came from a cut-off copy of the page, so
    check them in Google AI Studio before relying on the spend total.
  - Any other Gemini model is counted at the dearest price above (`GEMINI_PRICE_IN` / `GEMINI_PRICE_OUT`), so spend
    is never undercounted.
- **Cost of one full test** (about 160 answers at roughly 2,200 tokens in and 300 out): about $0.20 on 3.5
  Flash-Lite and about $0.90 on 3.8 Flash.

## Web research (Google Search through Gemini, admin only)

"Research the web" on the admin knowledge-base page asks Gemini a question with Google Search grounding
(`services.gemini_grounded`: the native `generateContent` call with the `google_search` tool). It's for the owner's
own research, such as checking what changed in search or what competitors publish. It's kept apart from the
knowledge base: it never answers visitors, it's never saved as a ready answer and it's never indexed.

- **Turning it on:** the same Gemini switch and spending cap as the trials (both start off and at $0). The backend
  needs the `GEMINI_API_KEY` secret (`deploy-backend.yml` passes it). A cap below what one question can use
  (`RESEARCH_RESERVE_USD`) is refused with a message saying so.
- **Answer and sources:** the answer is plain text with `[n]` markers placed from Google's `groundingSupports`. Pages
  are numbered in order of first use, one number per page. Google gives segment positions in UTF-8 bytes, so the
  segment's own text is matched first and the byte offsets are only the fallback. Only `https` links are kept. They
  are Google's redirect links (`vertexaisearch.cloud.google.com`), titled with the site's domain.
- **Google's search suggestions:** Google's terms require showing the `searchEntryPoint` chips with grounded
  answers. The page shows them as Google sends them, in a sandboxed frame (no scripts, no access to the admin page);
  a click opens the Google search in a new tab.
- **Limits:** 25 questions a day for all admins together (`RAG_RESEARCH_DAILY`), counted atomically per day in
  `rag_meta` (`research:<date>`). Each question first reserves `RESEARCH_RESERVE_USD` under the Gemini cap, so
  questions running at the same moment can't go over it.
- **Spend:** tokens are counted with Google's `usageMetadata`. Search results the model read
  (`toolUsePromptTokenCount`) count as input and thinking (`thoughtsTokenCount`) as output. Each search the model
  ran is added at Google's paid rate (`services.SEARCH_USD`, $14 per 1,000) even though the first 5,000 a month
  are free, so the total never reads low. Both go on the Gemini spend total (`spend:gemini`) with the trials.
- **Thinking:** research asks for the "low" thinking level (it helps choose searches). A model that refuses the
  setting is asked again without it.
- **Prompt:** short summary first, then key points, with each figure dated and attributed, disagreements and thin
  evidence called out, and web page text treated as untrusted.

## Cerebras spending cap

`CEREBRAS_BUDGET_USD` (now 2) caps total Cerebras spend across every call, live answers and quality-test trials alike.
Spend is counted from the token usage Cerebras reports, at `CEREBRAS_PRICE_IN` / `CEREBRAS_PRICE_OUT` per million
tokens (0.99 / 1.49 for Qwen 3.8 27B, checked 2026-11-15), in `rag_meta` document `spend:cerebras`. Cerebras stops
$0.01 before the cap; after that live answers go to the next model in the chain and trials fail with "spending cap
reached". A cap of 0 means Cerebras is never called. The MCP tool `quality_and_speed` shows the spend.
Cerebras is used live only when `RAG_ANSWER_MODEL` is a `cerebras:` model (it is not, as of 2026-11-15: off until
the owner turns it on). To reset the count: delete `spend:cerebras`, or raise the cap.

## Approved answers form (admin)

Same form on `/blog-admin/kb` and `/blog-admin/kb/answers`; the saved record is unchanged (`rag_corrections`: question, answer, optional source url).

- **Fix Grammar** (under "Answer to give"): `insights` action `fix-grammar` sends the text to `RAG_FIX_MODEL` (default `claude-haiku-5-5`; used only by this button) with a copy-editor prompt: fix spelling, grammar, punctuation; keep meaning, facts, names, numbers, URLs, tone; add nothing. The corrected text replaces the field, is **not** saved, and has an Undo link.
- **Source link**: searchable dropdown fed by `insights` action `pages` (`q`, `limit` up to 100): indexed pages of this site from `rag_pages` (`kind: page`), matched on title or address, one row per address, newest first, queried on every open/keystroke so new pages appear as soon as they are indexed. "Manual URL" accepts a full `https://` link (checked in the browser and again in `correction_set`); "No source link" leaves it empty. Editing an approved answer keeps its saved link.
- Both actions are admin-only (same session and CSRF as the rest of the knowledge base page). Retrieval, embeddings and answer models are not touched.

## Daily OpenAI limits (owner's limit: $1 a day)

Every OpenAI call made for the knowledge base (answers, per-page questions, embeddings) is priced from its real token
counts (`OPENAI_PRICES`, gpt-5.4-mini $0.75 in / $4.50 out per 1M) and added to today's total in `rag_meta`
`openai:YYYY-MM-DD` (`usd`). When it reaches `RAG_OPENAI_DAILY_USD` (1), OpenAI answer writing and per-page questions
stop for the rest of the UTC day (6 pm Chicago). Paid tools (keyword research, content, blog drafts, chat) are not
counted and not stopped. Per-kind answer counts are a second guard:

| Kind | Limit / day | What counts |
|---|---|---|
| bulk | 150 (`RAG_OPENAI_BULK_PER_DAY`) | preparing ready answers (warm) and per-page questions |
| tests | 140 (`RAG_OPENAI_TESTS_PER_DAY`) | quality tests and admin answers (one full 138-question test; the nightly sample uses 30) |
| backup | 100 (`RAG_OPENAI_BACKUP_PER_DAY`) | live visitor answers that fell through to OpenAI |

Past a limit: warm stops and reports `paused_for_today` (the rest waits for the next day); a quality test on an OpenAI
model refuses to start when it would not fit (HTTP 429, with how many fit); a visitor answer that would need OpenAI
gets "Answers are paused for today" (ready answers still work and cost nothing; Cerebras answers first anyway).
Shown by the MCP `quality_and_speed` tool as `openai_today` (dollars spent, cap, left, and counts per kind).

**Switched off (since 12 Dec 2026):** "Bulk preparation" in the admin page is off. At about one real visitor question
a day, ready answers served 3 of 37 in a month, and every page change discards them all (they are tied to the
site-wide content version), so preparing about 150 a night cost far more than it saved. While it's off, warm and the
per-page questions write nothing (`switched_off: true`), the nightly job reports that as a note, and visitors'
questions are answered live. Answers already ready keep working until a page changes. Worth switching back on, with
answers kept across unrelated page changes, once there are about 10 real questions a day.

Warm order is best first: questions visitors asked (most asked first), then quality-test questions, then per-page
questions with the pages visitors' answers cite most first. After each warm, `ready_trim` keeps the best
`RAG_READY_LIVE_MAX` (3000) ready answers live and moves the rest to `rag_answers_archive` (nothing deleted).
