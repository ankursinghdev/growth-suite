# Growth Suite

Free, single-file SEO · AEO · GEO · AIO · PPC · SMM toolkit for managing many businesses. No backend, no build step, no cost. Open `index.html` or host it on GitHub Pages / Netlify.

## Modules
Overview scorecards · SEO (keywords, meta, on-page analyzer, schema, sitemap) · AEO (FAQ → FAQPage schema) · GEO (AI-bot robots.txt, llms.txt, entity sheet, visibility log + auto-check) · AIO (AI Overview briefs) · PPC (RSA copy, structure, ROI calculator) · SMM (30-day calendar, posts, hashtags) · Publish queue · Local SEO (citations, NAP check, multi-location) · Reviews · Backlink pipeline · Rank tracker · Competitor compare · Data (PageSpeed, Search Console) · Tasks · Languages (hreflang, AI translate) · AI provider settings · White-label PDF report · Supabase sync.

## AI providers
Gemini, Groq, OpenRouter, Mistral, Cerebras, Perplexity, Ollama (local), OpenAI, Anthropic, or any OpenAI-compatible URL. Keys live only in your browser's localStorage and are never exported or synced.

## Cloud sync (optional)
Create a free Supabase project, run `supabase.sql`, then enter URL + anon key on the **Sync** tab.

## Scheduler (optional, free): automatic AI-visibility checks + emailed reports
A GitHub Actions job (`.github/workflows/scheduler.yml`, code in `scheduler/`, zero dependencies) signs in to **your** Supabase row, runs the due checks and writes the results back. Open the app → **Pull** to see them.

What it does for each business with *Automation → Run scheduled checks* ticked: asks your AI provider the test prompts (auto-generated, or your custom list), logs mentioned / cited / competitors, optionally runs PageSpeed, optionally emails a summary (Resend). Per business: daily / weekly / monthly.

Setup (one time):
1. Turn on cloud sync, push once, tick *Auto-push*. Set each business's schedule in the **Automation** tab and push again.
2. In your GitHub repo: Settings → Secrets and variables → Actions → add:

| Secret | Required | Notes |
|---|---|---|
| `SB_URL`, `SB_KEY` | yes | Supabase project URL and anon/publishable key |
| `SB_EMAIL`, `SB_PASSWORD` | yes | your Growth Suite login (row-level security keeps it to your own row) |
| `AI_PROVIDER`, `AI_API_KEY` | for AI checks | `gemini`, `openai`, `anthropic`, `groq`, `openrouter`, `mistral`, `cerebras`, `perplexity`, or `custom` + `AI_BASE_URL` |
| `AI_MODEL` | no | overrides the default model |
| `PSI_API_KEY` | no | PageSpeed key (the shared quota often returns 429) |
| `RESEND_API_KEY`, `RESEND_FROM` | for email | `RESEND_FROM` must be a sender you verified at Resend |
| `TZ_NAME` | no | e.g. `Asia/Kolkata`; decides what "today" means (default UTC) |

3. Actions tab → *Growth Suite scheduler* → **Run workflow** (dry run is ticked by default), read the log, then run once more with it unticked.

Behaviour you should know:
- The AI key you give GitHub is a *second* copy; the browser's copy stays in your browser only. Use a key with a spend limit.
- Each run reads the latest cloud copy, merges only its own additions (log entries, PageSpeed results, `sched.last`) and writes with an optimistic `updated_at` check, retrying on conflicts, so edits you make in the app meanwhile are not overwritten. If the scheduler wrote while the app had unsynced edits, the app's auto-push refuses ("Cloud copy is newer") until you Pull; the Sync tab has *Check for newer cloud copy*.
- A business whose checks all fail is *not* marked done, so it retries on the next run. Exit code 2 = finished with some failures (the workflow shows red).
- Secrets are masked in logs and never written to the cloud document.
- GitHub disables scheduled workflows after 60 days without repo activity and runs cron on a best-effort schedule (can be delayed). Private repos have a monthly free Actions-minutes quota; a daily run uses about a minute.

Local dry run: `SB_URL=… SB_KEY=… SB_EMAIL=… SB_PASSWORD=… AI_PROVIDER=gemini AI_API_KEY=… DRY_RUN=1 node scheduler/run.mjs`

## Tests
`npm test` runs 26 scheduler tests (unit + end-to-end against a mock Supabase/AI/PageSpeed/Resend server, including concurrent edits and failures) and the Playwright UI suite (`npm install` first). These use mocks: nothing has been verified against real Supabase, real AI providers' browser CORS (except Gemini/Anthropic preflight), the real PageSpeed response shape, or Search Console.

## Known limits
- No live rankings, volumes or AI citations without paid APIs; rank tracking is manual or via Search Console.
- Search Console needs your own Google OAuth client ID and a hosted (non-`file://`) origin.
- Scheduled checks and emailed reports can't run in a browser: they run in the optional GitHub Actions scheduler below.
- Some AI providers may block direct browser requests (CORS). The **Test** button in the AI tab reports this.
- Sync is one document per account, last-write-wins; not real-time team editing.
