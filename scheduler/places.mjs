// Google reviews via the Places API (New). Returns the most recent reviews (the API caps this at 5).
import { http } from './lib.mjs';

export async function fetchPlace({ placeId, key, base = 'https://places.googleapis.com/v1' }, f = fetch) {
  if (!/^[A-Za-z0-9_-]{10,}$/.test(placeId || '')) throw new Error('Place ID looks invalid');
  const j = await http(f, `${base}/places/${placeId}`, { headers: { 'X-Goog-Api-Key': key, 'X-Goog-FieldMask': 'rating,userRatingCount,reviews' } });
  return {
    rating: j?.rating ?? null, count: j?.userRatingCount ?? null,
    reviews: (j?.reviews || []).map((r) => ({
      key: 'g:' + (r.name || (r.authorAttribution?.displayName || '') + (r.publishTime || '')),
      date: String(r.publishTime || '').slice(0, 10), platform: 'Google', stars: String(Math.min(5, Math.max(1, Math.round(r.rating || 0)))),
      author: r.authorAttribution?.displayName || '', text: r.text?.text || r.originalText?.text || '', reply: '', auto: true,
    })).filter((r) => r.date),
  };
}
