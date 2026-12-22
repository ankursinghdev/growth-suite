# Growth Suite

Free, single-file SEO · AEO · GEO · AIO · PPC · SMM toolkit for managing many businesses. No backend, no build step, no cost. Open `index.html` or host it on GitHub Pages / Netlify.

## Modules
Overview scorecards · SEO (keywords, meta, on-page analyzer, schema, sitemap) · AEO (FAQ → FAQPage schema) · GEO (AI-bot robots.txt, llms.txt, entity sheet, visibility log + auto-check) · AIO (AI Overview briefs) · PPC (RSA copy, structure, ROI calculator) · SMM (30-day calendar, posts, hashtags) · Publish queue · Local SEO (citations, NAP check, multi-location) · Reviews · Backlink pipeline · Rank tracker · Competitor compare · Data (PageSpeed, Search Console) · Tasks · Languages (hreflang, AI translate) · AI provider settings · White-label PDF report · Supabase sync.

## AI providers
Gemini, Groq, OpenRouter, Mistral, Cerebras, Perplexity, Ollama (local), OpenAI, Anthropic, or any OpenAI-compatible URL. Keys live only in your browser's localStorage and are never exported or synced.

## Cloud sync (optional)
Create a free Supabase project, run `supabase.sql`, then enter URL + anon key on the **Sync** tab.

## Scheduler (optional, free): the self-working part
A GitHub Actions job (`.github/workflows/scheduler.yml`, code in `scheduler/`, zero dependencies) signs in to **your** Supabase row, runs whatever is due for each business, and writes the results back. Open the app → **Sync → Pull** to see them. Everything it produces is a **draft or a suggestion**; nothing is posted, published or replied on your behalf.

Per business, in the **Automation** tab (daily / weekly / monthly):

| Module | What it does | Needs |
|---|---|---|
| AI visibility | Asks your AI provider the test prompts, logs mentioned / cited / competitors | `AI_PROVIDER`, `AI_API_KEY` |
| PageSpeed | Mobile Core Web Vitals | optional `PSI_API_KEY` |
| Site health monitor | Fetches up to 7 pages: title, meta, H1, canonical, viewport, schema validity, noindex, robots.txt (incl. which AI crawlers are blocked), sitemap, llms.txt, https, broken homepage links; scores 0–100 | nothing |
| Competitor watch | Snapshots up to 10 URLs (title, description, H1, prices, length) and reports changes | nothing |
| Search Console rankings | Fills the **Ranks** tab from real impressions-weighted positions of your tracked keywords | `GSC_SERVICE_ACCOUNT_JSON` |
| Review monitor | Pulls the latest Google reviews (the API returns at most 5), drafts a reply for each new one | `GOOGLE_PLACES_API_KEY`, Place ID |
| Content drafts | 1–7 social post drafts per run, saved to **Publish** as "auto-draft" | AI key |
| Alerts | Mention-rate drop (default 15 points), new competitor in answers, PageSpeed drop/poor, new high site issue, site score drop, competitor page change, review of 3★ or less, run failure | optional `ALERT_WEBHOOK_URL`, `TELEGRAM_*`, `RESEND_*` |
| Auto-tasks | Turns alerts into de-duplicated tasks (🤖 auto) in the **Tasks** tab | nothing |
| PDF report | Renders the white-label report with headless Chromium and attaches it to the email | repo variable `REPORT_PDF=1`, `RESEND_*`, optional `REPORT_BRAND_JSON` |
| Retention | Log entries older than 90 days are compacted into monthly totals; PageSpeed/alerts/ranks capped, so the single cloud document does not grow forever | built in |
| Failure alert | A failed run opens (or comments on) a GitHub issue; a monthly keepalive commit stops GitHub pausing the schedule | built in |

Setup (one time):
1. Turn on cloud sync, push once, tick *Auto-push*. Set each business's schedule in **Automation** and push again.
2. GitHub repo → Settings → Secrets and variables → Actions → add secrets:

| Secret | Required | Notes |
|---|---|---|
| `SB_URL`, `SB_KEY` | yes | Supabase project URL and anon/publishable key |
| `SB_EMAIL`, `SB_PASSWORD` | yes | your Growth Suite login (row-level security keeps it to your own row) |
| `AI_PROVIDER`, `AI_API_KEY` | for AI modules | `gemini`, `openai`, `anthropic`, `groq`, `openrouter`, `mistral`, `cerebras`, `perplexity`, or `custom` + `AI_BASE_URL` |
| `AI_MODEL`, `PSI_API_KEY` | no | |
| `RESEND_API_KEY`, `RESEND_FROM` | for email | `RESEND_FROM` must be a sender you verified at Resend |
| `ALERT_WEBHOOK_URL` | no | Discord, Slack or n8n incoming webhook (receives `{content, text}`) |
| `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID` | no | |
| `GSC_SERVICE_ACCOUNT_JSON` | for rankings | whole JSON key of a Google Cloud service account; add its `client_email` as a (restricted) user on the Search Console property |
| `GOOGLE_PLACES_API_KEY` | for reviews | Places API (New) must be enabled; Google bills this API |
| `TZ_NAME`, `REPORT_BRAND_JSON` | no | e.g. `Asia/Kolkata`; `{"name":"…","color":"#hex"}` for the PDF |

3. Actions tab → *Growth Suite scheduler* → **Run workflow** (dry run is ticked by default), read the log and job summary, then run once more with it unticked.

Behaviour you should know:
- The AI key you give GitHub is a *second* copy; the browser's copy stays in your browser only. Use a key with a spend limit.
- Each run reads the latest cloud copy, merges only its own additions and writes with an optimistic `updated_at` check, retrying on conflicts, so edits you make in the app meanwhile are not overwritten. If the scheduler wrote while the app had unsynced edits, the app's auto-push refuses ("Cloud copy is newer") until you Pull; the Sync tab has *Check for newer cloud copy*.
- A business whose modules all fail is *not* marked done, so it retries next run. Exit code 2 = finished with some failures (the workflow turns red and files an issue).
- Secrets are masked in logs and error text (including partial service-account key material) and are never written to the cloud document.
- The site monitor and competitor watch only fetch `http(s)` URLs on public hosts; localhost, private ranges, link-local/metadata addresses and redirects into them are refused.
- AI answers via an API are **not** the same as consumer ChatGPT / Google AI Overviews with live search: treat the numbers as a trend, not a ranking.
- GitHub cron is best-effort and can be delayed. Private repos have a monthly free Actions-minutes quota (public repos are free).

Local dry run: `SB_URL=… SB_KEY=… SB_EMAIL=… SB_PASSWORD=… AI_PROVIDER=gemini AI_API_KEY=… DRY_RUN=1 node scheduler/run.mjs`

## Tests
`npm test` runs 56 scheduler tests (unit + end-to-end against mock Supabase / AI / PageSpeed / Resend / webhook / Telegram / Google token + Search Console + Places servers and a mock customer website, including concurrent edits, partial failures, SSRF attempts and a real headless-Chromium PDF) and the Playwright UI suite (`npm install` first). These use mocks: nothing has been verified against real Supabase, real AI providers' browser CORS (except Gemini/Anthropic preflight), the real PageSpeed, Search Console or Places response shapes, Resend, Discord/Slack/Telegram delivery, or the GitHub Actions workflows themselves.

## Known limits
- No live rankings, volumes or AI citations without paid APIs; rank tracking is manual or via Search Console.
- Search Console needs your own Google OAuth client ID and a hosted (non-`file://`) origin.
- Scheduled checks and emailed reports can't run in a browser: they run in the optional GitHub Actions scheduler below.
- Some AI providers may block direct browser requests (CORS). The **Test** button in the AI tab reports this.
- Sync is one document per account, last-write-wins; not real-time team editing.
