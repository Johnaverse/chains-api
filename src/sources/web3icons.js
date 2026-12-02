import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DATA_SOURCE_WEB3ICONS_NETWORKS, WEB3ICONS_FETCH_TIMEOUT_MS, WEB3ICONS_SVG_BASE_URL } from '../../config.js';
import { proxyFetch } from '../../fetchUtil.js';
import { logger } from '../util/logger.js';

const __dir = dirname(fileURLToPath(import.meta.url));
const FALLBACK_PATH = join(__dir, '..', '..', 'data', 'web3icons-fallback.json');

// The file name of an icon: it becomes a URL path segment, so nothing else is let through.
const SLUG = /^[a-z0-9][a-z0-9-]{0,63}$/;
// The three renderings web3icons draws of a network icon, each its own directory of SVGs.
export const ICON_VARIANTS = ['branded', 'mono', 'background'];

/** Where one icon file is served from, per variant: `<base>/<variant>/<file>.svg`. */
export function iconUrls(icon, variants) {
  const base = WEB3ICONS_SVG_BASE_URL.replace(/\/+$/, '');
  return Object.fromEntries(variants.map(v => [v, `${base}/${v}/${icon}.svg`]));
}

/**
 * Network icons from web3icons (MIT, github.com/0xa3k5/web3icons): its network metadata lists,
 * per network, the EVM chain ID and which icon file draws it. Falls back to a checked-in
 * snapshot when the live file is unreachable, the same contract as DefiLlama.
 *
 * Returns: { source: 'live'|'fallback'|'unavailable', fetchedAt, networks: [] }
 */
export async function fetchWeb3Icons() {
  const live = await fetchLive();
  if (live) return live;
  return loadFallback();
}

async function fetchLive() {
  try {
    const response = await proxyFetch(DATA_SOURCE_WEB3ICONS_NETWORKS, {
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(WEB3ICONS_FETCH_TIMEOUT_MS)
    });
    if (!response.ok) {
      logger.warn({ status: response.status }, 'web3icons live fetch failed; falling back to static snapshot');
      return null;
    }
    const networks = normalizeWeb3Icons(await response.json());
    if (networks.length === 0) {
      logger.warn('web3icons live fetch returned 0 usable networks; falling back to static snapshot');
      return null;
    }
    return { source: 'live', fetchedAt: new Date().toISOString(), networks };
  } catch (err) {
    logger.warn({ reason: err.message }, 'web3icons live fetch failed; falling back to static snapshot');
    return null;
  }
}

async function loadFallback() {
  try {
    const data = JSON.parse(await readFile(FALLBACK_PATH, 'utf8'));
    const networks = Array.isArray(data?.networks) ? data.networks : [];
    return { source: 'fallback', fetchedAt: data?.fetchedAt ?? null, networks };
  } catch (err) {
    logger.warn({ err: err.message }, 'web3icons fallback unavailable');
    return { source: 'unavailable', fetchedAt: null, networks: [] };
  }
}

/**
 * Keep the networks that carry an EVM chain ID and a drawable icon. The icon file is named by
 * `filePath` ("network:ethereum"), not by the network's own id: Sepolia and Holesky are listed
 * as their own networks and drawn with Ethereum's file. Networks without a chain ID (Bitcoin,
 * Solana, the Cosmos chains) are dropped: the index is keyed by chain ID.
 *
 * A chain ID listed twice (a network under its old and new name) keeps every entry, in order:
 * the indexer takes the one whose name agrees with the chain's.
 */
export function normalizeWeb3Icons(json) {
  if (!Array.isArray(json)) return [];
  const networks = [];
  for (const entry of json) {
    if (!entry || typeof entry !== 'object') continue;
    const chainId = coerceChainId(entry.chainId);
    const icon = iconFile(entry);
    const variants = Array.isArray(entry.variants) ? ICON_VARIANTS.filter(v => entry.variants.includes(v)) : [];
    if (chainId === null || !icon || variants.length === 0) continue;
    networks.push({
      chainId,
      id: typeof entry.id === 'string' ? entry.id : icon,
      icon,
      name: typeof entry.name === 'string' ? entry.name : null,
      shortName: typeof entry.shortName === 'string' ? entry.shortName : null,
      variants
    });
  }
  return networks;
}

function iconFile(entry) {
  const [kind, file] = typeof entry.filePath === 'string' ? entry.filePath.split(':') : [];
  const slug = (kind === 'network' ? file : entry.id);
  return typeof slug === 'string' && SLUG.test(slug) ? slug : null;
}

function coerceChainId(value) {
  if (typeof value === 'number') return Number.isSafeInteger(value) && value > 0 ? value : null;
  if (typeof value === 'string' && /^\d+$/.test(value)) {
    const n = Number(value);
    return Number.isSafeInteger(n) && n > 0 ? n : null;
  }
  return null;
}
