import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DATA_SOURCE_SUPERCHAIN_REGISTRY_CHAINLIST, SUPERCHAIN_REGISTRY_FETCH_TIMEOUT_MS, SUPERCHAIN_REGISTRY_REFRESH_MS
} from '../../config.js';
import { proxyFetch } from '../../fetchUtil.js';
import { logger } from '../util/logger.js';

const __dir = dirname(fileURLToPath(import.meta.url));
const FALLBACK_PATH = join(__dir, '..', '..', 'data', 'superchain-registry-fallback.json');

export const SUPERCHAIN_REGISTRY_REPO = 'ethereum-optimism/superchain-registry';
const REPO_URL = `https://github.com/${SUPERCHAIN_REGISTRY_REPO}`;
// A link to the repository, by URL: the repository itself or any path in it (research names it
// for Ethernity by its config file, with no `repo`).
const REPO_LINK = /^https?:\/\/(?:www\.)?github\.com\/ethereum-optimism\/superchain-registry(?:\.git)?(?:[/?#]|$)/i;
// `mainnet/bob`: a config file's network directory and name, which becomes a URL path.
const IDENTIFIER = /^[a-z0-9][a-z0-9-]*\/[a-z0-9][a-z0-9_-]*$/;

/**
 * The OP superchain-registry's chain list. Each chain it lists has its own config file in the
 * repository (`superchain/configs/<network>/<chain>.toml`) holding its `[hardforks]` activation
 * times, so a chain's fork schedule is in code there even when its own client repositories hold
 * none: OP Stack forks activate per chain from that file. GET /repositories links the repository
 * to every listed chain, which is how chains-client-feed's fork-source search finds a node-reported
 * activation time (BOB, Soneium Minato, HashKey) the chain's op-geth fork does not contain.
 *
 * The list comes from the registry itself (chainList.json), never a list kept here: served from
 * the checked-in snapshot (data/superchain-registry-fallback.json) until the first live read, and
 * read again every SUPERCHAIN_REGISTRY_REFRESH_MS. A failed read keeps the last list.
 */
const state = { chains: [], source: 'unavailable', fetchedAt: null, version: 0, timer: null, refreshing: null };
loadFallback();

function loadFallback() {
  try {
    const data = JSON.parse(readFileSync(FALLBACK_PATH, 'utf8'));
    const chains = normalizeChainList(data?.chains);
    if (chains.length) setChains(chains, 'fallback', data?.fetchedAt ?? null);
  } catch (err) {
    logger.warn({ err: err.message }, 'superchain-registry fallback unavailable');
  }
}

function setChains(chains, source, fetchedAt) {
  const changed = JSON.stringify(chains) !== JSON.stringify(state.chains);
  Object.assign(state, { chains, source, fetchedAt });
  if (changed) state.version += 1;
}

/**
 * chainList.json -> `[{chainId, identifier, name}]`, by chain ID. An entry without a positive
 * integer chain ID or a `network/chain` identifier is dropped; a chain ID listed twice keeps its
 * first entry.
 */
export function normalizeChainList(json) {
  if (!Array.isArray(json)) return [];
  const byId = new Map();
  for (const entry of json) {
    const chainId = entry?.chainId;
    const identifier = typeof entry?.identifier === 'string' ? entry.identifier.trim().toLowerCase() : '';
    if (!Number.isSafeInteger(chainId) || chainId <= 0 || !IDENTIFIER.test(identifier) || byId.has(chainId)) continue;
    byId.set(chainId, { chainId, identifier, name: typeof entry.name === 'string' ? entry.name : null });
  }
  return [...byId.values()].sort((a, b) => a.chainId - b.chainId);
}

/** Read the live chain list; keeps the current one on any failure. Never throws. */
export function refreshSuperchainRegistry() {
  if (state.refreshing) return state.refreshing;
  state.refreshing = (async () => {
    try {
      const response = await proxyFetch(DATA_SOURCE_SUPERCHAIN_REGISTRY_CHAINLIST, {
        headers: { accept: 'application/json' },
        signal: AbortSignal.timeout(SUPERCHAIN_REGISTRY_FETCH_TIMEOUT_MS)
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const chains = normalizeChainList(await response.json());
      if (!chains.length) throw new Error('no usable chains');
      setChains(chains, 'live', new Date().toISOString());
    } catch (err) {
      logger.warn({ err: err.message, keeping: state.source }, 'superchain-registry chain list read failed');
    } finally {
      state.refreshing = null;
    }
  })();
  return state.refreshing;
}

export function startSuperchainRegistryRefresh() {
  if (state.timer || SUPERCHAIN_REGISTRY_REFRESH_MS <= 0) return;
  refreshSuperchainRegistry();
  state.timer = setInterval(refreshSuperchainRegistry, SUPERCHAIN_REGISTRY_REFRESH_MS);
  state.timer.unref?.();
}

export function stopSuperchainRegistryRefresh() {
  if (state.timer) clearInterval(state.timer);
  state.timer = null;
}

/** Changes whenever the listed chains change: part of GET /repositories' cache key. */
export function superchainRegistryVersion() {
  return state.version;
}

/** Whether the registry lists the chain: its chain configuration is public there. */
export function listsSuperchainChain(chainId) {
  return state.chains.some(c => c.chainId === chainId);
}

export function getSuperchainRegistryStatus() {
  return { source: state.source, fetchedAt: state.fetchedAt, chains: state.chains.length };
}

/** Whether a research row already names the repository, by `repo` or by URL. */
function linksRegistry(row) {
  return (typeof row?.repo === 'string' && row.repo.toLowerCase() === SUPERCHAIN_REGISTRY_REPO)
    || (typeof row?.url === 'string' && REPO_LINK.test(row.url.trim()));
}

/** One chain's link: the repository, with its own config file as the evidence. */
function linkFor(chain) {
  return {
    url: REPO_URL,
    repo: SUPERCHAIN_REGISTRY_REPO,
    kind: 'other',
    kindLabel: 'chain configuration',
    status: 'checked',
    audit: 'confirmed',
    evidence: [`${REPO_URL}/blob/main/superchain/configs/${chain.identifier}.toml`],
    source: 'superchain-registry'
  };
}

/**
 * Link the registry to every listed chain in GET /repositories' `networks` (sorted by chain ID).
 * A chain the research already links it to keeps that row; a listed chain with no research row
 * is added when the chain registry names it (`nameFor`), so devnets nothing else knows are skipped.
 */
export function linkSuperchainRegistry(networks, nameFor = () => null) {
  const byId = new Map(networks.map(n => [n.chainId, n]));
  for (const chain of state.chains) {
    let network = byId.get(chain.chainId);
    if (!network) {
      const name = nameFor(chain.chainId);
      if (!name) continue;
      network = { chainId: chain.chainId, name, repositories: [], hardware: { status: null, identityStatus: null, sources: [], profiles: [] } };
      byId.set(chain.chainId, network);
      networks.push(network);
    }
    if (network.repositories.some(linksRegistry)) continue;
    network.repositories.push(linkFor(chain));
  }
  networks.sort((a, b) => a.chainId - b.chainId);
  return networks;
}

/** Test-only: replace the list. */
export function _setSuperchainChainsForTests(chains, source = 'test') {
  setChains(normalizeChainList(chains), source, null);
}
