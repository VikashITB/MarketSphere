import { z } from 'zod';
import { pool } from '../db/client';
import { env } from '../config/env';

type History = { product_id: string; category: string; quantity: number };
type Candidate = { product_id: string; category: string; price: number; popularity_count: number; active: boolean; available: boolean };
const recommendationResponse = z.object({ recommendations: z.array(z.object({ product_id: z.string(), score: z.coerce.number(), reason: z.string() })), strategy: z.string(), fallback_explanation: z.string().nullable().optional() });

function rankFallback(history: History[], candidates: Candidate[], limit: number) {
  const purchased = new Set(history.map((item) => item.product_id));
  const eligible = candidates.filter((candidate) => candidate.active && candidate.available && !purchased.has(candidate.product_id));
  const affinity = new Map<string, number>();
  for (const item of history) affinity.set(item.category, (affinity.get(item.category) ?? 0) + item.quantity);
  if (affinity.size) {
    const ranked = [...eligible].sort((a, b) => {
      const scoreA = (affinity.get(a.category) ?? 0) * 100 + a.popularity_count;
      const scoreB = (affinity.get(b.category) ?? 0) * 100 + b.popularity_count;
      return scoreB - scoreA || a.product_id.localeCompare(b.product_id);
    });
    return { recommendations: ranked.slice(0, limit).map((candidate) => ({ product_id: candidate.product_id, score: (affinity.get(candidate.category) ?? 0) * 100 + candidate.popularity_count, reason: `Matches purchased category '${candidate.category}' with popularity signal ${candidate.popularity_count}.` })), strategy: 'database_category_affinity', fallback_explanation: null };
  }
  const allZero = eligible.every((candidate) => candidate.popularity_count === 0);
  const ranked = [...eligible].sort((a, b) => b.popularity_count - a.popularity_count || a.product_id.localeCompare(b.product_id));
  return { recommendations: ranked.slice(0, limit).map((candidate) => ({ product_id: candidate.product_id, score: candidate.popularity_count, reason: allZero ? 'Cold-start catalog fallback; popularity is unproven.' : `Popular-item fallback based on ${candidate.popularity_count} purchase units.` })), strategy: allZero ? 'database_cold_start_catalog_fallback' : 'database_popular_item_fallback', fallback_explanation: allZero ? 'No purchase history or proven sales popularity was available; active available catalog items are shown deterministically.' : 'No purchase history was available; active available products are ranked by observed purchase counts.' };
}

async function fetchRecommendations(history: History[], candidates: Candidate[], limit: number, serviceUrl = env.RECOMMENDATION_SERVICE_URL) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), env.RECOMMENDATION_SERVICE_TIMEOUT_MS);
  try {
    const headers: Record<string, string> = { 'content-type': 'application/json' };
    if (env.ANALYTICS_API_KEY) headers['x-analytics-key'] = env.ANALYTICS_API_KEY;
    const response = await fetch(`${serviceUrl}/recommendations`, { method: 'POST', headers, body: JSON.stringify({ purchase_history: history, candidates, limit }), signal: controller.signal });
    if (!response.ok) throw new Error('recommendation service unavailable');
    return recommendationResponse.parse(await response.json());
  } finally { clearTimeout(timeout); }
}

export async function getRecommendations(customerId: string | undefined, limit: number, serviceUrl = env.RECOMMENDATION_SERVICE_URL) {
  const history: History[] = customerId ? (await pool.query<History>(
    `SELECT oi.product_id, p.category, sum(oi.quantity)::int AS quantity
     FROM orders o JOIN order_items oi ON oi.order_id=o.id JOIN products p ON p.id=oi.product_id
     WHERE o.customer_id=$1 AND o.status IN ('paid','shipped','delivered') GROUP BY oi.product_id, p.category`, [customerId]
  )).rows : [];
  const candidates = (await pool.query<Candidate>(
    `WITH availability AS (
       SELECT product_id, sum(stock_on_hand - reserved_qty)::int AS available FROM skus GROUP BY product_id
     ), popularity AS (
       SELECT oi.product_id, sum(oi.quantity)::int AS popularity_count
       FROM order_items oi JOIN orders o ON o.id=oi.order_id WHERE o.status IN ('paid','shipped','delivered') GROUP BY oi.product_id
     )
     SELECT p.id AS product_id, p.category, COALESCE((SELECT min(price) FROM skus k WHERE k.product_id=p.id), 0)::float AS price,
            COALESCE(popularity.popularity_count, 0)::int AS popularity_count, true AS active, (availability.available > 0) AS available
     FROM products p JOIN sellers s ON s.id=p.seller_id JOIN users u ON u.id=s.user_id
     JOIN availability ON availability.product_id=p.id LEFT JOIN popularity ON popularity.product_id=p.id
     WHERE p.status='active' AND s.status='active' AND u.is_active=true AND availability.available > 0`,
  )).rows;
  try { return await fetchRecommendations(history, candidates, limit, serviceUrl); } catch { return rankFallback(history, candidates, limit); }
}
