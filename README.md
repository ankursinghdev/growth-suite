# Growth Suite

Free, single-file SEO · AEO · GEO · AIO · PPC · SMM toolkit for managing many businesses. No backend, no build step, no cost. Open `index.html` or host it on GitHub Pages / Netlify.

## Modules
Overview scorecards · SEO (keywords, meta, on-page analyzer, schema, sitemap) · AEO (FAQ → FAQPage schema) · GEO (AI-bot robots.txt, llms.txt, entity sheet, visibility log + auto-check) · AIO (AI Overview briefs) · PPC (RSA copy, structure, ROI calculator) · SMM (30-day calendar, posts, hashtags) · Publish queue · Local SEO (citations, NAP check, multi-location) · Reviews · Backlink pipeline · Rank tracker · Competitor compare · Data (PageSpeed, Search Console) · Tasks · Languages (hreflang, AI translate) · AI provider settings · White-label PDF report · Supabase sync.

## AI providers
Gemini, Groq, OpenRouter, Mistral, Cerebras, Perplexity, Ollama (local), OpenAI, Anthropic, or any OpenAI-compatible URL. Keys live only in your browser's localStorage and are never exported or synced.

## Cloud sync (optional)
Create a free Supabase project, run `supabase.sql`, then enter URL + anon key on the **Sync** tab.

## Known limits
- No live rankings, volumes or AI citations without paid APIs; rank tracking is manual or via Search Console.
- Search Console needs your own Google OAuth client ID and a hosted (non-`file://`) origin.
- Scheduled/automatic checks and emailed reports need a server; this app offers run-now buttons and a calendar reminder instead.
- Some AI providers may block direct browser requests (CORS). The **Test** button in the AI tab reports this.
- Sync is one document per account, last-write-wins; not real-time team editing.
