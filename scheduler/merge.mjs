// Merge scheduler output into a FRESH copy of the cloud document. Only additions are applied.
import { rate } from './lib.mjs';
import { trim } from './retention.mjs';
import { previousRun } from './alerts.mjs';

const arr = (o, k) => (Array.isArray(o[k]) ? o[k] : (o[k] = []));

export function applyResults(state, results, today, nowIso = new Date().toISOString()) {
  let n = 0;
  for (const r of results) {
    const b = (state.businesses || []).find((x) => x.id === r.id);
    if (!b) continue; // deleted while we ran
    arr(b, 'log').push(...(r.log || []));
    if (r.psi) { arr(b, 'psi').push({ d: today, ...r.psi }); b.psiLast = { d: today, ...r.psi }; }
    if (r.site) b.site = { ...r.site, d: today };
    if (r.watch && Object.keys(r.watch).length) b.watch = { ...(b.watch && typeof b.watch === 'object' ? b.watch : {}), ...r.watch };
    if (r.ranks && Object.keys(r.ranks).length) {
      b.ranks = b.ranks && typeof b.ranks === 'object' ? b.ranks : {};
      for (const [k, p] of Object.entries(r.ranks)) { const a = (b.ranks[k] = Array.isArray(b.ranks[k]) ? b.ranks[k] : []); const e = a.find((x) => x.d === today); if (e) e.p = p; else a.push({ d: today, p }); }
    }
    for (const p of r.posts || []) if (!arr(b, 'posts').some((x) => x.key === p.key)) b.posts.push(p);
    for (const v of r.newReviews || []) if (!arr(b, 'reviews').some((x) => x.key === v.key)) b.reviews.push({ id: 'r' + Math.random().toString(36).slice(2, 8), ...v });
    for (const a of r.alerts || []) if (!arr(b, 'alerts').some((x) => x.key === a.key && x.d === a.d)) b.alerts.push(a);
    for (const t of r.tasks || []) if (!arr(b, 'tasks').some((x) => x.akey === t.akey && x.s !== 'done')) b.tasks.push(t);
    const ok = r.attempted === 0 || r.succeeded > 0;
    b.sched = {
      ...b.sched, ...(ok ? { last: today } : {}),
      lastResult: {
        at: nowIso, n: (r.log || []).length, failed: r.failed, mention: rate(r.log || [], 'm'), cite: rate(r.log || [], 'c'), psi: !!r.psi,
        site: r.site ? r.site.score : null, alerts: (r.alerts || []).length, tasks: (r.tasks || []).length, drafts: (r.posts || []).length,
        reviews: (r.newReviews || []).length, ranks: Object.keys(r.ranks || {}).length, watch: (r.watchChanges || []).length, error: (r.errors || [])[0] || '',
      },
    };
    trim(b, today);
    n++;
  }
  return n;
}

export function digest(b, r, today) {
  const L = r.log || [], prev = previousRun(b, today), comp = {};
  L.forEach((e) => e.k && e.k.split(', ').forEach((c) => (comp[c] = (comp[c] || 0) + 1)));
  const lines = [`Growth Suite scheduled check: ${b.name} (${today})`, ''];
  if ((r.alerts || []).length) lines.push('ALERTS', ...r.alerts.map((a) => ` ! [${a.sev}] ${a.msg}`), '');
  if (r.ranAI) {
    lines.push(`AI visibility: ${L.length} prompts tested · mentioned ${rate(L, 'm')}% · cited with a link ${rate(L, 'c')}%`);
    if (prev) lines.push(`Previous run (${prev.d}): mentioned ${rate(prev.entries, 'm')}% · cited ${rate(prev.entries, 'c')}%`);
    const cs = Object.entries(comp).sort((x, y) => y[1] - x[1]);
    if (cs.length) lines.push('Competitors appearing: ' + cs.map(([k, v]) => `${k} (${v})`).join(', '));
    const miss = L.filter((e) => !e.m).slice(0, 5);
    if (miss.length) lines.push('', 'Prompts where you were not mentioned:', ...miss.map((e) => ' - ' + e.p));
  }
  if (r.psi) lines.push('', `PageSpeed (${r.psi.st}): performance ${r.psi.perf} · SEO ${r.psi.seo} · accessibility ${r.psi.a11y} · best practices ${r.psi.bp} · LCP ${r.psi.lcp || '–'}`);
  if (r.site) lines.push('', `Site health: ${r.site.score}/100 · ${r.site.counts.high} high, ${r.site.counts.med} medium, ${r.site.counts.low} low issues`);
  if ((r.posts || []).length) lines.push('', `${r.posts.length} new post draft(s) are waiting for your review in the Publish tab.`);
  if ((r.newReviews || []).length) lines.push('', `${r.newReviews.length} new Google review(s) with reply drafts in the Reviews tab.`);
  if ((r.tasks || []).length) lines.push('', 'New tasks:', ...r.tasks.map((t) => ` - ${t.title}`));
  if ((r.errors || []).length) lines.push('', `Problems (${r.failed} failed): ${r.errors[0]}`);
  lines.push('', 'Open Growth Suite → Sync → Pull to see everything.');
  return lines.join('\n');
}
