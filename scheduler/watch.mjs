// Competitor page watcher: snapshot title/description/H1/prices/word count and report what changed.
import { createHash } from 'node:crypto';
import { get, stripTags, meta } from './site.mjs';

export function snapshot(html) {
  const text = stripTags(html);
  const prices = [...new Set((text.match(/(?:[$€£₹]|USD|EUR|GBP|INR)\s?\d[\d,]*(?:\.\d{1,2})?/g) || []).map((x) => x.replace(/\s+/g, '')))].sort().slice(0, 12);
  const h1 = stripTags((String(html).match(/<h1[^>]*>([\s\S]*?)<\/h1>/i) || [])[1] || '');
  return {
    title: stripTags((String(html).match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1] || ''),
    desc: meta(html, 'description'), h1, prices, words: text ? text.split(' ').length : 0,
    hash: createHash('sha1').update(text.toLowerCase()).digest('hex').slice(0, 12),
  };
}
export function diff(prev, cur) {
  if (!prev) return [];
  const ch = [];
  for (const f of ['title', 'desc', 'h1']) if ((prev[f] || '') !== (cur[f] || '')) ch.push({ field: f, from: prev[f] || '', to: cur[f] || '' });
  const pa = new Set(prev.prices || []), ca = new Set(cur.prices || []);
  const added = [...ca].filter((x) => !pa.has(x)), removed = [...pa].filter((x) => !ca.has(x));
  if (added.length || removed.length) ch.push({ field: 'prices', from: removed.join(', '), to: added.join(', ') });
  if (!ch.length && prev.hash !== cur.hash && prev.words && Math.abs(cur.words - prev.words) / prev.words > 0.2) ch.push({ field: 'content', from: `${prev.words} words`, to: `${cur.words} words` });
  return ch;
}
export const watchUrls = (b) => String(b.sched?.watch || '').split(/[\n,]+/).map((x) => x.trim()).filter(Boolean).slice(0, 10);

/** Returns { [url]: snapshotWithHistory } and flat change list. */
export async function runWatch(b, today, f = fetch, opt = {}) {
  const out = {}, changes = [], errors = [];
  for (const u of watchUrls(b)) {
    const r = await get(u, f, opt);
    if (r.status !== 200) { errors.push(`${u}: ${r.status || r.error}`); continue; }
    const cur = snapshot(r.text), prev = b.watch?.[u];
    const ch = diff(prev, cur).map((c) => ({ d: today, ...c }));
    out[u] = { ...cur, d: today, changes: [...(prev?.changes || []), ...ch].slice(-20) };
    ch.forEach((c) => changes.push({ url: u, ...c }));
  }
  return { watch: out, changes, errors, fetched: Object.keys(out).length };
}
