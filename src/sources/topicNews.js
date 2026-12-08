import {
  FORUM_NEWS_URL,
  FORUM_NEWS_FETCH_TIMEOUT_MS,
  WEB3_NEWS_URL,
  WEB3_NEWS_FETCH_TIMEOUT_MS
} from '../../config.js';
import { proxyFetch } from '../../fetchUtil.js';

/**
 * Topic search over the forum and news feeds. chains-forum-news and chains-news answer
 * `/news?topic=` from their whole MariaDB archive (their src/topics.js holds the same patterns),
 * so a topic reaches every post ever archived instead of the recent window this process keeps.
 * A feed that does not know the topic yet (an older deployment) answers 400: the caller then
 * matches its in-memory items with the local pattern instead.
 */

// Post-quantum cryptography: the generic phrases and the standardised and widely used scheme
// names. "Kyber" alone is also a DEX (KyberSwap, Kyber Network), so those are excluded.
export const PQC_TERMS = /post[- ]?quantum|quantum[- ](?:resist|safe|secure|proof|threat|attack|comput|ready)|\bPQC\b|\bML-DSA|\bSLH-DSA|\bFN-DSA|\bML-KEM|dilithium|\bfalcon[- ]?(?:512|1024)\b|falcon signature|sphincs|\bXMSS\b|\bkyber(?![ -]?(?:swap|network|dao))|lattice[- ]based|hash[- ]based signature|winternitz|\bBIP[- ]?360\b|\bP2QRH\b|\bQ-Day\b/i;

const TOPICS = { pqc: PQC_TERMS };
export const TOPIC_IDS = Object.keys(TOPICS);

/** Whether an item's title or summary is about the topic. */
export function matchesTopic(item, topic) {
  const re = TOPICS[topic];
  return Boolean(re) && re.test(`${item?.title ?? ''} ${item?.summary ?? ''}`);
}

const FEEDS = {
  forum: { url: () => FORUM_NEWS_URL, timeout: () => FORUM_NEWS_FETCH_TIMEOUT_MS },
  news: { url: () => WEB3_NEWS_URL, timeout: () => WEB3_NEWS_FETCH_TIMEOUT_MS }
};
const CACHE_TTL_MS = 5 * 60 * 1000;
const MAX_CACHE = 200;
const cache = new Map();

export function _resetTopicNewsForTests() {
  cache.clear();
}

/**
 * The raw items a feed archives about a topic, newest first (at most 500), optionally for one
 * chain, as `{ items, complete }`: `complete` is false when the feed matched more posts than it
 * returned. Null when the feed does not support the topic filter; throws when it is unreachable.
 * Cached five minutes per query: the archive changes slowly and the search scans it.
 */
export async function fetchTopicItems(feed, { topic, chainId } = {}) {
  const f = FEEDS[feed];
  if (!f || !TOPICS[topic]) return null;
  const params = new URLSearchParams({ topic, limit: '500' });
  if (chainId != null) params.set('chainId', String(chainId));
  const url = `${f.url()}/news?${params}`;
  const hit = cache.get(url);
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.result;
  const response = await proxyFetch(url, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(f.timeout()) });
  if (response.status === 400) return null;
  if (!response.ok) throw new Error(`Feed responded ${response.status}`);
  const body = await response.json();
  const items = Array.isArray(body?.news) ? body.news : [];
  const total = Number(body?.totalMatched);
  const complete = body?.truncated !== true && !(Number.isFinite(total) && total > items.length);
  const result = { items, complete };
  if (cache.size >= MAX_CACHE) cache.delete(cache.keys().next().value);
  cache.set(url, { at: Date.now(), result });
  return result;
}
