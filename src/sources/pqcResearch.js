import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readStaticJson } from '../util/staticJson.js';
import { getForumTopicPosts } from './forumNews.js';
import { getWeb3TopicPosts } from './web3News.js';
import { PQC_TERMS } from './topicNews.js';
import { logger } from '../util/logger.js';

const __dir = dirname(fileURLToPath(import.meta.url));
const PQC_RESEARCH_PATH = join(__dir, '..', '..', 'data', 'pqc-research.json');

/**
 * Post-quantum cryptography (PQC) readiness per network, from the reviewed research in
 * data/pqc-research.json (classified from the forum, news and client-release archives plus the
 * networks' own docs, proposals and release notes):
 * - `supported`: post-quantum signatures usable for user accounts or transactions on mainnet;
 * - `partial`: a post-quantum component live on mainnet that is not user accounts (a verification
 *   precompile, validator keys, a light client, node key exchange), or anything live on a testnet only;
 * - `planned`: on the official roadmap, in an improvement proposal, or funded core-team work;
 * - `discussed`: researcher or community discussion only;
 * - `not_supported`: reviewed, and no post-quantum work found (a network entry saying why, or the
 *   website screen of scripts/pqc-screen.mjs: `screened`);
 * - `unknown`: not reviewed, or its website could not be read.
 * Each network lists its schemes with the family, what they protect and how far each has got.
 * The research covers networks without an EVM chain id too (Bitcoin, Solana, ...): /pqc lists them.
 */
export const PQC_STATUSES = ['supported', 'partial', 'planned', 'discussed', 'not_supported', 'unknown'];
export const PQC_STAGES = ['mainnet', 'testnet', 'planned', 'discussed'];
const STATUSES = new Set(PQC_STATUSES);
const RANK = Object.fromEntries(PQC_STATUSES.map((s, i) => [s, i]));

// Terms that mark a post as being about post-quantum cryptography (shared with the feed topic
// filter, src/sources/topicNews.js).
export { PQC_TERMS };

let research = load();

function load(path = PQC_RESEARCH_PATH) {
  const parsed = readStaticJson(path, 'PQC research dataset');
  const networks = [];
  const byChainId = new Map();
  for (const entry of Array.isArray(parsed?.networks) ? parsed.networks : []) {
    if (!entry?.network || !STATUSES.has(entry.status) || entry.status === 'unknown') continue;
    const chainIds = (Array.isArray(entry.chainIds) ? entry.chainIds : [])
      .map(Number).filter(Number.isSafeInteger);
    const network = { ...entry, chainIds, schemes: Array.isArray(entry.schemes) ? entry.schemes : [] };
    networks.push(network);
    // One chain id belongs to one network; were two to claim it, the stronger status wins.
    for (const id of chainIds) {
      const held = byChainId.get(id);
      if (!held || RANK[network.status] < RANK[held.status]) byChainId.set(id, network);
    }
  }
  // Chains whose website the screen read and found nothing on, unless a network claims them.
  const screened = parsed?.screened;
  const screenedEntry = {
    network: null, chainIds: [], status: 'not_supported', summary: screened?.basis ?? null,
    schemes: [], since: null, evidence: [], checkedAt: screened?.checkedAt ?? null
  };
  for (const id of Array.isArray(screened?.chainIds) ? screened.chainIds : []) {
    const n = Number(id);
    if (Number.isSafeInteger(n) && !byChainId.has(n)) byChainId.set(n, screenedEntry);
  }
  return { updatedAt: parsed?.updatedAt ?? null, networks, byChainId };
}

/** Test-only: swap the research (a path, or nothing to reload the checked-in file). */
export function _setPqcResearchForTests(path) {
  research = load(path);
}

/** Dataset date and size, for /health and /sources. */
export function getPqcResearchInfo() {
  const counts = {};
  for (const n of research.byChainId.values()) counts[n.status] = (counts[n.status] ?? 0) + 1;
  return { loaded: research.networks.length > 0, updatedAt: research.updatedAt, networks: research.networks.length, chains: counts };
}

/** Changes whenever a PQC status can change: part of the chain list's memo key. */
export function pqcStatusVersion() {
  return research.updatedAt;
}

const copy = n => ({
  network: n.network,
  chainIds: [...n.chainIds],
  status: n.status,
  summary: n.summary ?? null,
  schemes: n.schemes.map(s => ({ ...s })),
  since: n.since ?? null,
  evidence: (Array.isArray(n.evidence) ? n.evidence : []).map(e => ({ ...e }))
});

/** A chain's PQC block: its network's research, or `unknown` with nothing else. */
export function getPqcStatus(chainId) {
  const n = research.byChainId.get(Number(chainId));
  if (!n) return { status: 'unknown', network: null, summary: null, schemes: [], since: null, evidence: [], checkedAt: null };
  return { ...copy(n), checkedAt: n.checkedAt ?? research.updatedAt };
}

/**
 * Every researched network with post-quantum work, strongest status first; `not_supported` ones
 * only when asked for by status or with `includeNotSupported`. Optionally only those using a scheme (matched on its name or
 * family, case-insensitively: "ML-DSA" finds ML-DSA-65).
 */
export function listPqcNetworks({ status, scheme, includeNotSupported = false } = {}) {
  const wanted = scheme ? String(scheme).toLowerCase() : null;
  return research.networks
    .filter(n => (status ? n.status === status : includeNotSupported || n.status !== 'not_supported'))
    .filter(n => !wanted || n.schemes.some(s =>
      String(s.scheme ?? '').toLowerCase().startsWith(wanted) || String(s.family ?? '').toLowerCase() === wanted))
    .sort((a, b) => RANK[a.status] - RANK[b.status] || a.network.localeCompare(b.network))
    .map(copy);
}

const forumPost = it => ({ kind: 'forum', from: it.forum?.name ?? it.forum?.id ?? null, title: it.title, url: it.url, publishedAt: it.publishedAt ?? null, chains: it.chains ?? [] });
const newsPost = it => ({ kind: 'news', from: it.source?.name ?? it.source?.id ?? null, title: it.title, url: it.url, publishedAt: it.publishedAt ?? null, chains: it.chains ?? [] });
const at = p => Date.parse(p.publishedAt ?? '') || 0;

/**
 * Every forum and news post about post-quantum cryptography the feeds have archived (their
 * `topic=pqc` filter), newest first, optionally for one chain. A feed that is down only drops its
 * share of the posts. `complete` holds only when both feeds answered from their whole archive
 * with every match: a feed that is down, lacks the topic filter or truncated its answer clears it.
 */
async function pqcPosts(chainId) {
  const [forum, news] = await Promise.allSettled([
    getForumTopicPosts({ topic: 'pqc', chainId }),
    getWeb3TopicPosts({ topic: 'pqc', chainId })
  ]);
  const posts = [];
  if (forum.status === 'fulfilled') posts.push(...forum.value.items.map(forumPost));
  else logger.warn({ err: forum.reason?.message }, 'PQC posts: forum feed unavailable');
  if (news.status === 'fulfilled') posts.push(...news.value.items.map(newsPost));
  else logger.warn({ err: news.reason?.message }, 'PQC posts: news feed unavailable');
  return { posts: posts.sort((a, b) => at(b) - at(a)), complete: [forum, news].every(r => r.status === 'fulfilled' && r.value.complete) };
}

/** A chain's most recent forum and news posts about post-quantum cryptography, newest first. */
export async function getRecentPqcPosts(chainId, { limit = 20 } = {}) {
  const { posts } = await pqcPosts(Number(chainId));
  return posts.slice(0, limit).map(({ chains: _chains, ...p }) => p);
}

/**
 * Who is discussing post-quantum cryptography: every archived forum and news post about it,
 * grouped by the chain it is tied to (with that chain's reviewed status), busiest first. Posts
 * tied to no chain (Bitcoin, Solana and the market press) are counted under `unattributed`.
 * `since` keeps only posts published at or after it; `limit` caps the posts listed per chain.
 */
export async function getPqcDiscussions({ since, limit = 5 } = {}) {
  const sinceMs = since ? Date.parse(since) : null;
  const { posts, complete } = await pqcPosts();
  const kept = Number.isFinite(sinceMs) ? posts.filter(p => at(p) >= sinceMs) : posts;
  const byChain = new Map();
  let unattributed = 0;
  for (const p of kept) {
    if (!p.chains.length) { unattributed += 1; continue; }
    for (const c of p.chains) {
      if (!byChain.has(c.chainId)) byChain.set(c.chainId, { chainId: c.chainId, name: c.name ?? null, forum: 0, news: 0, posts: [] });
      const entry = byChain.get(c.chainId);
      entry[p.kind] += 1;
      entry.posts.push(p);
    }
  }
  const chains = [...byChain.values()].map(e => ({
    chainId: e.chainId,
    name: e.name,
    pqcStatus: getPqcStatus(e.chainId).status,
    total: e.forum + e.news,
    forum: e.forum,
    news: e.news,
    latestAt: e.posts[0]?.publishedAt ?? null,
    posts: e.posts.slice(0, limit).map(({ chains: _chains, ...p }) => p)
  })).sort((a, b) => b.total - a.total || at({ publishedAt: b.latestAt }) - at({ publishedAt: a.latestAt }));
  return { since: since ?? null, complete, totalPosts: kept.length, unattributed, count: chains.length, chains };
}
