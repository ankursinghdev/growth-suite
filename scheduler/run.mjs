#!/usr/bin/env node
// Growth Suite scheduler: reads your cloud data (Supabase), runs due checks, writes results back.
// Exit codes: 0 ok (or nothing due) · 1 fatal (config/auth/save) · 2 finished with some failed checks.
import { pathToFileURL } from 'node:url';
import {
  Supa, callAI, runPSI, withRetry, sleep, isDue, localDate, customPrompts, detect, applyResults, digest,
  sendEmail, validEmail, host,
} from './lib.mjs';

const secretsIn = (env) => ['SB_KEY', 'SB_PASSWORD', 'AI_API_KEY', 'PSI_API_KEY', 'RESEND_API_KEY'].map((k) => env[k]).filter((v) => v && v.length > 5);

export async function main(env = process.env, deps = {}) {
  const f = deps.fetch || fetch;
  const sleepFn = deps.sleep || sleep;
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
  log(`${due.length} of ${all.length} businesses due on ${today}${force ? ' (forced)' : ''}`);
  if (!due.length) return 0;

  const ai = { provider: env.AI_PROVIDER || 'gemini', key: env.AI_API_KEY, model: env.AI_MODEL, baseUrl: env.AI_BASE_URL };
  const delay = env.DELAY_MS !== undefined ? Number(env.DELAY_MS) : 1500;
  const results = [];
  let failures = 0;

  for (const b of due) {
    const r = { id: b.id, name: b.name, log: [], psi: null, failed: 0, errors: [], ranAI: false, ranPsi: false };
    const max = Math.min(25, Math.max(1, Number(b.sched.max) || Number(env.MAX_PROMPTS) || 10));
    log(`▶ ${b.name}`);
    if (!ai.key) {
      log('  AI_API_KEY not set: skipping AI visibility check');
    } else {
      r.ranAI = true;
      let streak = 0;
      for (const p of customPrompts(b, max)) {
        try {
          const a = await withRetry(() => callAI(ai, p, undefined, f), { sleepFn });
          const d = detect(b, a.text, a.cites);
          r.log.push({ d: today, e: `${ai.provider} (API, scheduled)`, p, m: d.m, c: d.c, k: d.k });
          streak = 0;
        } catch (e) {
          r.failed++; streak++; r.errors.push(redact(`${p}: ${e.message}`));
          log(`  ✖ ${e.message.slice(0, 160)}`);
          if (streak >= 3) { log('  3 failures in a row: stopping AI checks for this business'); break; }
        }
        if (delay) await sleepFn(delay);
      }
      log(`  AI: ${r.log.length} ok, ${r.failed} failed`);
    }
    if (b.sched.psi && b.website) {
      r.ranPsi = true;
      try {
        r.psi = await withRetry(() => runPSI({ url: b.website, key: env.PSI_API_KEY, base: env.PSI_URL || undefined }, f), { tries: 2, sleepFn });
        log(`  PageSpeed: perf ${r.psi.perf}, SEO ${r.psi.seo}`);
      } catch (e) { r.failed++; r.errors.push(redact('PageSpeed: ' + e.message)); log('  ✖ PageSpeed: ' + e.message.slice(0, 160)); }
    }
    failures += r.failed;
    results.push(r);
  }

  if (env.DRY_RUN === '1') { log('DRY_RUN: not saving, not emailing'); return failures ? 2 : 0; }

  let saved = false;
  for (let i = 0; i < 5 && !saved; i++) {
    let cur = row;
    if (i > 0) { try { cur = await sb.getRow(); } catch (e) { log('ERROR re-reading cloud data: ' + e.message); return 1; } }
    if (!cur) { log('ERROR cloud row disappeared'); return 1; }
    const data = structuredClone(cur.data);
    if (!applyResults(data, results, today)) { log('Nothing to save (businesses were deleted while running)'); saved = true; break; }
    try { saved = await sb.saveIfUnchanged(cur.updated_at, data); } catch (e) { log('ERROR saving: ' + e.message); return 1; }
    if (!saved) { log('Data changed while running; merging and retrying'); await sleepFn(500); }
  }
  if (!saved) { log('ERROR could not save after 5 attempts'); return 1; }
  log('Saved results to the cloud copy');

  if (env.RESEND_API_KEY) {
    for (const r of results) {
      const b = due.find((x) => x.id === r.id);
      const to = b.sched.email;
      if (!to) continue;
      if (!validEmail(to)) { log(`  ✖ invalid report email for ${b.name}`); failures++; continue; }
      try {
        await withRetry(() => sendEmail({
          key: env.RESEND_API_KEY, from: env.RESEND_FROM || 'Growth Suite <onboarding@resend.dev>', to,
          subject: `Growth Suite: ${b.name} check (${today})`, text: digest(b, r, today), base: env.RESEND_URL || undefined,
        }, f), { sleepFn });
        log(`  ✉ report sent for ${b.name}`);
      } catch (e) { failures++; log(`  ✖ email for ${b.name}: ${e.message.slice(0, 160)}`); }
    }
  } else if (due.some((b) => b.sched.email)) log('RESEND_API_KEY not set: report emails skipped');

  return failures ? 2 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().then((c) => process.exit(c), (e) => { console.error('FATAL', e?.message || e); process.exit(1); });
}
