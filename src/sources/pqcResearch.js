import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readStaticJson } from '../util/staticJson.js';
import { getForumNews } from './forumNews.js';
import { getWeb3News } from './web3News.js';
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

// Terms that mark a post as being about post-quantum cryptography: the generic phrases, and the
// standardised and widely used scheme names.
export const PQC_TERMS = /post[- ]?quantum|quantum[- ](?:resist|safe|secure|proof|threat|attack|computing|computer)|\bPQC?\b|\bML-DSA|\bSLH-DSA|\bFN-DSA|\bML-KEM|Dilithium|\bFalcon[- ]?(?:512|1024|signature)|SPHINCS|\bXMSS\b|Kyber|lattice[- ]based|hash[- ]based signature|Winternitz|BIP[- ]?360|P2QRH|Q-Day/i;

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
 * only when asked for by status. Optionally only those using a scheme (matched on its name or
 * family, case-insensitively: "ML-DSA" finds ML-DSA-65).
 */
export function listPqcNetworks({ status, scheme } = {}) {
  const wanted = scheme ? String(scheme).toLowerCase() : null;
  return research.networks
    .filter(n => (status ? n.status === status : n.status !== 'not_supported'))
    .filter(n => !wanted || n.schemes.some(s =>
      String(s.scheme ?? '').toLowerCase().startsWith(wanted) || String(s.family ?? '').toLowerCase() === wanted))
    .sort((a, b) => RANK[a.status] - RANK[b.status] || a.network.localeCompare(b.network))
    .map(copy);
}

const mentionsPqc = it => PQC_TERMS.test(`${it.title ?? ''} ${it.summary ?? ''}`);

/**
 * Recent forum and news posts tied to a chain that are about post-quantum cryptography, newest
 * first: what the feeds say now, beside the reviewed status. A feed that is down only drops its
 * share of the posts.
 */
export async function getRecentPqcPosts(chainId, { limit = 20 } = {}) {
  const id = Number(chainId);
  const [forum, news] = await Promise.allSettled([
    getForumNews({ chainId: id, match: mentionsPqc, limit: 50 }),
    getWeb3News({ chainId: id, match: mentionsPqc, limit: 50 })
  ]);
  const posts = [];
  if (forum.status === 'fulfilled') {
    for (const it of forum.value.news) posts.push({ kind: 'forum', from: it.forum?.name ?? it.forum?.id ?? null, title: it.title, url: it.url, publishedAt: it.publishedAt ?? null });
  } else logger.warn({ err: forum.reason?.message }, 'PQC posts: forum feed unavailable');
  if (news.status === 'fulfilled') {
    for (const it of news.value.news) posts.push({ kind: 'news', from: it.source?.name ?? it.source?.id ?? null, title: it.title, url: it.url, publishedAt: it.publishedAt ?? null });
  } else logger.warn({ err: news.reason?.message }, 'PQC posts: news feed unavailable');
  const at = p => Date.parse(p.publishedAt ?? '') || 0;
  return posts.sort((a, b) => at(b) - at(a)).slice(0, limit);
}
