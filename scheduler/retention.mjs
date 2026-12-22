// Keep the single cloud/localStorage document from growing forever.
import { addDays } from './lib.mjs';

export const sizeKB = (o) => Math.round(Buffer.byteLength(JSON.stringify(o)) / 1024);

/** Compact log entries older than keepDays into monthly totals; cap other append-only arrays. */
export function trim(b, today, { keepDays = 90, psiKeep = 60, alertKeep = 60, ratePoints = 400 } = {}) {
  const cutoff = addDays(today, -keepDays);
  if (Array.isArray(b.log)) {
    const old = b.log.filter((e) => e.d && e.d < cutoff);
    if (old.length) {
      b.logArchive = b.logArchive && typeof b.logArchive === 'object' ? b.logArchive : {};
      for (const e of old) { const m = e.d.slice(0, 7), a = (b.logArchive[m] ||= { n: 0, m: 0, c: 0 }); a.n++; if (e.m) a.m++; if (e.c) a.c++; }
      b.log = b.log.filter((e) => !(e.d && e.d < cutoff));
    }
  }
  if (Array.isArray(b.psi) && b.psi.length > psiKeep) b.psi = b.psi.slice(-psiKeep);
  if (Array.isArray(b.alerts) && b.alerts.length > alertKeep) b.alerts = b.alerts.slice(-alertKeep);
  if (b.ranks && typeof b.ranks === 'object') for (const k of Object.keys(b.ranks)) if (Array.isArray(b.ranks[k]) && b.ranks[k].length > ratePoints) b.ranks[k] = b.ranks[k].slice(-ratePoints);
  return b;
}
