// Google Search Console via a service account (no dependencies; RS256 JWT with node:crypto).
import { createSign } from 'node:crypto';
import { http, host, addDays, list } from './lib.mjs';

const b64u = (x) => Buffer.from(x).toString('base64url');
export function signJwt(sa, scope, nowSec = Math.floor(Date.now() / 1000)) {
  const head = b64u(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const body = b64u(JSON.stringify({ iss: sa.client_email, scope, aud: sa.token_uri || 'https://oauth2.googleapis.com/token', iat: nowSec, exp: nowSec + 3600 }));
  const sig = createSign('RSA-SHA256').update(head + '.' + body).sign(sa.private_key, 'base64url');
  return `${head}.${body}.${sig}`;
}
export function parseSa(json) {
  let sa; try { sa = JSON.parse(json); } catch { throw new Error('GSC_SERVICE_ACCOUNT_JSON is not valid JSON'); }
  if (!sa.client_email || !sa.private_key) throw new Error('Service account JSON needs client_email and private_key');
  return sa;
}
export async function getToken(sa, f = fetch, nowSec) {
  const jwt = signJwt(sa, 'https://www.googleapis.com/auth/webmasters.readonly', nowSec);
  const j = await http(f, sa.token_uri || 'https://oauth2.googleapis.com/token', {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: jwt }).toString(),
  });
  if (!j?.access_token) throw new Error('Google token response had no access_token');
  return j.access_token;
}
export const gscSite = (b) => (b.sched?.gscSite || '').trim() || (host(b.website) ? 'sc-domain:' + host(b.website) : '');
export async function queryRows({ token, site, today, base = 'https://www.googleapis.com' }, f = fetch) {
  const end = addDays(today, -3), start = addDays(end, -6);
  const j = await http(f, `${base}/webmasters/v3/sites/${encodeURIComponent(site)}/searchAnalytics/query`, {
    method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: JSON.stringify({ startDate: start, endDate: end, dimensions: ['query'], rowLimit: 1000 }),
  });
  return { rows: j?.rows || [], start, end };
}
/** Map tracked keywords (existing rank keys + seed keywords) to average position. */
export function ranksFromRows(rows, b) {
  const tracked = [...new Set([...Object.keys(b.ranks || {}), ...list(b.keywords)])].slice(0, 100);
  const by = new Map(rows.map((r) => [String(r.keys?.[0] || '').toLowerCase(), r]));
  const out = {};
  for (const k of tracked) { const r = by.get(k.toLowerCase()); if (r && typeof r.position === 'number') out[k] = Math.round(r.position * 10) / 10; }
  return out;
}
