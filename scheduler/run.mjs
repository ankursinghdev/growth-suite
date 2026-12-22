#!/usr/bin/env node
// Growth Suite scheduler: reads your cloud data (Supabase), runs due modules per business, writes results back.
// Exit codes: 0 ok (or nothing due) · 1 fatal (config/auth/save) · 2 finished with some failed checks.
import { pathToFileURL } from 'node:url';
import fs from 'node:fs';
import {
  Supa, callAI, runPSI, withRetry, sleep, isDue, localDate, customPrompts, detect, sendEmail, validEmail,
} from './lib.mjs';
import { auditSite } from './site.mjs';
import { runWatch, watchUrls } from './watch.mjs';
import { parseSa, getToken, queryRows, ranksFromRows, gscSite } from './gsc.mjs';
import { fetchPlace } from './places.mjs';
import { draftPosts, draftReply } from './drafts.mjs';
import { computeAlerts, autoTasks, alertText, sendWebhook, sendTelegram } from './alerts.mjs';
import { applyResults, digest } from './merge.mjs';
import { sizeKB } from './retention.mjs';
import { makePdf } from './pdf.mjs';

const SECRET_KEYS = ['SB_KEY', 'SB_PASSWORD', 'AI_API_KEY', 'PSI_API_KEY', 'RESEND_API_KEY', 'ALERT_WEBHOOK_URL', 'TELEGRAM_BOT_TOKEN', 'GOOGLE_PLACES_API_KEY', 'GSC_SERVICE_ACCOUNT_JSON'];
function secretsIn(env) {
  const out = SECRET_KEYS.map((k) => env[k]).filter((v) => v && v.length > 5);
  try { const sa = JSON.parse(env.GSC_SERVICE_ACCOUNT_JSON || ''); if (sa.private_key) { out.push(sa.private_key); sa.private_key.split(/\r?\n/).filter((l) => l.length >= 20).forEach((l) => out.push(l)); } } catch { /* not JSON: ignore */ }
  return out;
}

export async function main(env = process.env, deps = {}) {
  const f = deps.fetch || fetch, sleepFn = deps.sleep || sleep;
  const redactors = secretsIn(env);
  const redact = (m) => { let s = String(m); for (const r of redactors) s = s.split(r).join('***'); return s; };
  const log = (m) => (deps.log || console.log)(redact(m));

  const miss = ['SB_URL', 'SB_KEY', 'SB_EMAIL', 'SB_PASSWORD'].filter((k) => !env[k]);
  if (miss.length) { log(`ERROR missing settings: ${miss.join(', ')}`); return 1; }

  const today = localDate(env.TZ_NAME || 'UTC', deps.now ? deps.now() : new Date());
  const sb = new Supa({ url: env.SB_URL, key: env.SB_KEY }, f);
  try { await withRetry(() => sb.signIn(env.SB_EMAIL, env.SB_PASSWORD), { sleepFn }); } catch (e) { log('ERROR sign-in failed: ' + e.message); return 1; }
  let row;
  try { row = await sb.getRow(); } catch (e) { log('ERROR reading cloud data: ' + e.message); return 1; }
  if (!row) { log('No cloud data for this account yet. Push from the app (Sync tab) first.'); return 0; }

  const all = Array.isArray(row.data?.businesses) ? row.data.businesses : [];
  const force = env.FORCE === '1' || env.FORCE === 'true';
  const due = all.filter((b) => b.sched?.enabled && (force || isDue(b.sched, today)));
  log(`${due.length} of ${all.length} businesses due on ${today}${force ? ' (forced)' : ''} · cloud data ${sizeKB(row.data)} KB`);
  if (sizeKB(row.data) > 3500) log('WARNING: cloud document is large (browser storage limit is about 5 MB). Old log entries are compacted automatically after 90 days.');
  if (!due.length) return 0;

  const ai = { provider: env.AI_PROVIDER || 'gemini', key: env.AI_API_KEY, model: env.AI_MODEL, baseUrl: env.AI_BASE_URL };
  const delay = env.DELAY_MS !== undefined ? Number(env.DELAY_MS) : 1500;
  const net = { allowPrivate: !!deps.allowPrivate };
  const th = { drop: Number(env.ALERT_DROP) || 15, psiDrop: Number(env.ALERT_PSI_DROP) || 10 };
  const results = []; let failures = 0, gscTok = null;

  for (const b of due) {
    const S = b.sched;
    const r = { id: b.id, name: b.name, log: [], psi: null, site: null, watch: {}, watchChanges: [], ranks: {}, posts: [], newReviews: [], alerts: [], tasks: [], failed: 0, errors: [], ranAI: false, attempted: 0, succeeded: 0 };
    const fail = (m) => { r.failed++; r.errors.push(redact(m)); log('  ✖ ' + redact(m).slice(0, 200)); };
    const mod = async (name, fn) => { r.attempted++; try { if ((await fn()) !== false) r.succeeded++; } catch (e) { fail(`${name}: ${e.message}`); } };
    log(`▶ ${b.name}`);

    if (!ai.key) log('  AI_API_KEY not set: skipping AI visibility and AI drafts');
    else await mod('AI visibility', async () => {
      r.ranAI = true; let streak = 0;
      for (const p of customPrompts(b, Math.min(25, Math.max(1, Number(S.max) || Number(env.MAX_PROMPTS) || 10)))) {
        try {
          const a = await withRetry(() => callAI(ai, p, undefined, f), { sleepFn }); const d = detect(b, a.text, a.cites);
          r.log.push({ d: today, e: `${ai.provider} (API, scheduled)`, p, m: d.m, c: d.c, k: d.k }); streak = 0;
        } catch (e) { r.failed++; streak++; r.errors.push(redact(`${p}: ${e.message}`)); log(`  ✖ ${redact(e.message).slice(0, 160)}`); if (streak >= 3) { log('  3 failures in a row: stopping AI checks for this business'); break; } }
        if (delay) await sleepFn(delay);
      }
      log(`  AI: ${r.log.length} ok, ${r.failed} failed`); return r.log.length > 0;
    });
    if (S.psi && b.website) await mod('PageSpeed', async () => { r.psi = await withRetry(() => runPSI({ url: b.website, key: env.PSI_API_KEY, base: env.PSI_URL || undefined }, f), { tries: 2, sleepFn }); log(`  PageSpeed: perf ${r.psi.perf}, SEO ${r.psi.seo}`); });
    if (S.site && b.website) await mod('Site audit', async () => { r.site = await auditSite(b, f, { ...net, today }); log(`  Site: score ${r.site.score}, ${r.site.counts.high} high / ${r.site.counts.med} med / ${r.site.counts.low} low`); });
    if (watchUrls(b).length) await mod('Competitor watch', async () => {
      const w = await runWatch(b, today, f, net); r.watch = w.watch; r.watchChanges = w.changes; w.errors.forEach((e) => fail('Competitor watch: ' + e));
      log(`  Watch: ${w.fetched} page(s), ${w.changes.length} change(s)`); return w.fetched > 0;
    });
    if (S.gsc) {
      if (!env.GSC_SERVICE_ACCOUNT_JSON) log('  GSC_SERVICE_ACCOUNT_JSON not set: skipping Search Console');
      else await mod('Search Console', async () => {
        const sa = parseSa(env.GSC_SERVICE_ACCOUNT_JSON); gscTok ||= await getToken(sa, f); const site = gscSite(b);
        if (!site) throw new Error('No Search Console site (set one in Automation or add a website)');
        const q = await withRetry(() => queryRows({ token: gscTok, site, today, base: env.GSC_API_URL || undefined }, f), { sleepFn });
        r.ranks = ranksFromRows(q.rows, b); log(`  Search Console: ${q.rows.length} queries, ${Object.keys(r.ranks).length} tracked keyword(s) updated`); return true;
      });
    }
    if (S.reviews && b.placeId) {
      if (!env.GOOGLE_PLACES_API_KEY) log('  GOOGLE_PLACES_API_KEY not set: skipping reviews');
      else await mod('Reviews', async () => {
        const p = await withRetry(() => fetchPlace({ placeId: b.placeId, key: env.GOOGLE_PLACES_API_KEY, base: env.PLACES_URL || undefined }, f), { sleepFn });
        const have = new Set((b.reviews || []).map((x) => x.key).filter(Boolean));
        r.newReviews = p.reviews.filter((x) => !have.has(x.key)).slice(0, 10);
        if (ai.key) for (const v of r.newReviews.slice(0, 5)) { try { v.replyDraft = await withRetry(() => draftReply(b, v, ai, f), { sleepFn }); } catch (e) { fail('Reply draft: ' + e.message); } }
        log(`  Reviews: ${r.newReviews.length} new`); return true;
      });
    }
    if (Number(S.drafts) > 0 && ai.key && !(b.posts || []).some((p) => String(p.key || '').startsWith('auto:' + today))) {
      await mod('Content drafts', async () => { r.posts = await withRetry(() => draftPosts(b, ai, Number(S.drafts), today, f), { sleepFn }); log(`  Drafts: ${r.posts.length} post(s)`); });
    }
    r.alerts = computeAlerts(b, r, today, th);
    if (S.autoTasks !== false) r.tasks = autoTasks(b, r.alerts, today);
    if (r.alerts.length) log(`  Alerts: ${r.alerts.length} · new tasks: ${r.tasks.length}`);
    failures += r.failed; results.push(r);
  }

  if (env.DRY_RUN === '1') { log('DRY_RUN: not saving, not emailing, not notifying'); return failures ? 2 : 0; }

  let saved = false, merged = null;
  for (let i = 0; i < 5 && !saved; i++) {
    let cur = row;
    if (i > 0) { try { cur = await sb.getRow(); } catch (e) { log('ERROR re-reading cloud data: ' + e.message); return 1; } }
    if (!cur) { log('ERROR cloud row disappeared'); return 1; }
    const data = structuredClone(cur.data);
    if (!applyResults(data, results, today)) { log('Nothing to save (businesses were deleted while running)'); saved = true; break; }
    try { saved = await sb.saveIfUnchanged(cur.updated_at, data); } catch (e) { log('ERROR saving: ' + e.message); return 1; }
    if (saved) merged = data; else { log('Data changed while running; merging and retrying'); await sleepFn(500); }
  }
  if (!saved) { log('ERROR could not save after 5 attempts'); return 1; }
  log('Saved results to the cloud copy' + (merged ? ` (${sizeKB(merged)} KB)` : ''));

  // notifications (after data is safely saved)
  for (const r of results) {
    if (!r.alerts.length) continue;
    const txt = alertText(r.name, r.alerts, today);
    if (env.ALERT_WEBHOOK_URL) { try { await withRetry(() => sendWebhook(env.ALERT_WEBHOOK_URL, txt, f), { sleepFn }); log(`  🔔 webhook sent for ${r.name}`); } catch (e) { failures++; log(`  ✖ webhook for ${r.name}: ${e.message.slice(0, 160)}`); } }
    if (env.TELEGRAM_BOT_TOKEN && env.TELEGRAM_CHAT_ID) { try { await withRetry(() => sendTelegram({ token: env.TELEGRAM_BOT_TOKEN, chat: env.TELEGRAM_CHAT_ID, text: txt, base: env.TELEGRAM_URL || undefined }, f), { sleepFn }); log(`  🔔 telegram sent for ${r.name}`); } catch (e) { failures++; log(`  ✖ telegram for ${r.name}: ${e.message.slice(0, 160)}`); } }
  }

  if (env.RESEND_API_KEY) {
    for (const r of results) {
      const b = due.find((x) => x.id === r.id), to = b.sched.email;
      if (!to) continue;
      if (!validEmail(to)) { log(`  ✖ invalid report email for ${b.name}`); failures++; continue; }
      let attachments;
      if (b.sched.pdf && merged) {
        try { const buf = await (deps.makePdf || makePdf)(merged, b.id, { brand: env.REPORT_BRAND_JSON, chromePath: env.CHROME_PATH }); attachments = [{ filename: `${(b.name || 'report').replace(/[^\w.-]+/g, '_')}-${today}.pdf`, content: Buffer.from(buf).toString('base64') }]; log(`  📄 PDF report built (${Math.round(buf.length / 1024)} KB)`); }
        catch (e) { failures++; log(`  ✖ PDF for ${b.name}: ${e.message.slice(0, 160)} (sending email without it)`); }
      }
      try {
        await withRetry(() => sendEmail({ key: env.RESEND_API_KEY, from: env.RESEND_FROM || 'Growth Suite <onboarding@resend.dev>', to, subject: `Growth Suite: ${b.name} check (${today})${r.alerts.length ? ' — ' + r.alerts.length + ' alert(s)' : ''}`, text: digest(b, r, today), attachments, base: env.RESEND_URL || undefined }, f), { sleepFn });
        log(`  ✉ report sent for ${b.name}`);
      } catch (e) { failures++; log(`  ✖ email for ${b.name}: ${e.message.slice(0, 160)}`); }
    }
  } else if (due.some((b) => b.sched.email)) log('RESEND_API_KEY not set: report emails skipped');

  if (env.GITHUB_STEP_SUMMARY) {
    try {
      fs.appendFileSync(env.GITHUB_STEP_SUMMARY, `## Growth Suite scheduler · ${today}\n\n| Business | AI prompts | Failed | Mention % | Site score | Alerts | New tasks |\n|---|---|---|---|---|---|---|\n` +
        results.map((r) => `| ${r.name} | ${r.log.length} | ${r.failed} | ${r.log.length ? Math.round(r.log.filter((e) => e.m).length / r.log.length * 100) : '–'} | ${r.site ? r.site.score : '–'} | ${r.alerts.length} | ${r.tasks.length} |`).join('\n') + '\n');
    } catch { /* summary is optional */ }
  }
  return failures ? 2 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().then((c) => process.exit(c), (e) => { console.error('FATAL', e?.message || e); process.exit(1); });
}
