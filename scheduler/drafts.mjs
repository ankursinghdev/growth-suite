// AI content drafts and review-reply drafts. Output is always a DRAFT for a human to approve.
import { callAI, list, svc, addDays } from './lib.mjs';

export const PLATS = ['Instagram', 'Facebook', 'LinkedIn', 'X', 'TikTok', 'YouTube', 'Google Business'];
const SYS = 'You are a careful social media copywriter. Follow the brief exactly. Never invent facts, prices, awards or statistics not given in the context.';
export const ctx = (b) => `BUSINESS CONTEXT\nName: ${b.name || ''}\nWebsite: ${b.website || ''}\nIndustry: ${b.industry || ''}\nLocation: ${b.city || ''}\nServices: ${svc(b).join('; ')}\nAudience: ${b.audience || ''}\nUSP: ${b.usp || ''}\nDescription: ${b.description || ''}\nBrand voice: ${b.voice || 'professional, friendly'}`;

export function parseDrafts(text) {
  let t = String(text).trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '');
  const a = t.indexOf('['), z = t.lastIndexOf(']');
  if (a < 0 || z < a) throw new Error('AI did not return a JSON array');
  const arr = JSON.parse(t.slice(a, z + 1));
  if (!Array.isArray(arr)) throw new Error('AI JSON was not an array');
  return arr.map((x) => ({ platform: PLATS.includes(x?.platform) ? x.platform : PLATS[2], text: String(x?.text || '').trim().slice(0, 2200) })).filter((x) => x.text);
}
export async function draftPosts(b, ai, n, today, f = fetch) {
  n = Math.min(7, Math.max(1, n | 0));
  const r = await callAI(ai, `${ctx(b)}\n\nWrite ${n} different ready-to-post social captions for this business (mix of: helpful tip, FAQ answer, service spotlight, local angle). Platforms must be chosen from: ${PLATS.join(', ')}. Return ONLY a JSON array like [{"platform":"LinkedIn","text":"..."}] with exactly ${n} items.`, SYS, f);
  return parseDrafts(r.text).slice(0, n).map((p, i) => ({ id: `a${today.replace(/-/g, '')}${i}`, key: `auto:${today}:${i}`, date: addDays(today, i + 1), platform: p.platform, idea: 'Auto-draft: needs your review', text: p.text, status: 'draft', auto: true }));
}
export async function draftReply(b, review, ai, f = fetch) {
  const r = await callAI(ai, `${ctx(b)}\n\nWrite a short, polite public reply (max 70 words) to this ${review.stars}-star ${review.platform} review from ${review.author || 'a customer'}:\n"${review.text}"\nFor negative reviews: apologise, do not argue, offer to resolve offline${b.phone ? ' at ' + b.phone : ''}. Never offer incentives. Return only the reply.`, SYS, f);
  return r.text.slice(0, 700);
}
