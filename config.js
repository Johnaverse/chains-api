// Environment configuration with validation
// All configurable constants are centralized here
import { trimEndOf } from './src/util/text.js';

function parseIntEnv(name, defaultValue) {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return defaultValue;
  const parsed = Number.parseInt(raw, 10);
  if (Number.isNaN(parsed)) {
    console.error(`Invalid value for ${name}: "${raw}" (expected integer). Using default: ${defaultValue}`);
    process.exit(1);
  }
  return parsed;
}

function parseStringEnv(name, defaultValue) {
  return process.env[name] || defaultValue;
}

function parseBooleanEnv(name, defaultValue) {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return defaultValue;

  const normalized = raw.trim().toLowerCase();
  if (['true', '1', 'yes', 'on'].includes(normalized)) return true;
  if (['false', '0', 'no', 'off'].includes(normalized)) return false;

  console.error(`Invalid value for ${name}: "${raw}" (expected boolean). Using default: ${defaultValue}`);
  process.exit(1);
}

// Server
export const PORT = parseIntEnv('PORT', 3000);
export const HOST = parseStringEnv('HOST', '0.0.0.0');
export const MCP_PORT = parseIntEnv('MCP_PORT', 3001);
export const MCP_HOST = parseStringEnv('MCP_HOST', '0.0.0.0');
// The admin listener (src/http/adminApp.js). 0 = none: /reload, /export and /metrics stay on
// PORT. Set, they are served on this port alone and PORT answers 404 for them, so the routes
// for operators are opened by a network rule on a port, not by a path rule at the edge.
// A value that cannot be used (a typo, -1, 70000, the REST or MCP port) stops the start: read
// as "no admin port" it would quietly leave the operator's routes on the public port.
function parseAdminPort() {
  const raw = (process.env.ADMIN_PORT ?? '').trim();
  if (raw === '' || raw === '0') return 0;
  const port = /^\d+$/.test(raw) ? Number(raw) : Number.NaN;
  const taken = { [PORT]: 'PORT', [MCP_PORT]: 'MCP_PORT' }[port];
  if (!(port >= 1 && port <= 65535) || taken) {
    console.error(`Invalid value for ADMIN_PORT: "${raw}" (expected a port from 1 to 65535${taken ? `, not the one ${taken} uses` : ''}; 0 or unset for none).`);
    process.exit(1);
  }
  return port;
}
export const ADMIN_PORT = parseAdminPort();
export const ADMIN_HOST = parseStringEnv('ADMIN_HOST', '0.0.0.0');
// What POST /reload asks for in the x-admin-token header. On the admin port the route is 404
// until this is set (SERVICE-CONTRACT §10: closed by default). Never logged.
export const ADMIN_TOKEN = parseStringEnv('ADMIN_TOKEN', '');

// Request limits
export const BODY_LIMIT = parseIntEnv('BODY_LIMIT', 1048576); // 1 MB
export const MAX_PARAM_LENGTH = parseIntEnv('MAX_PARAM_LENGTH', 200);

// Rate limiting
export const RATE_LIMIT_MAX = parseIntEnv('RATE_LIMIT_MAX', 100);
export const RATE_LIMIT_WINDOW_MS = parseIntEnv('RATE_LIMIT_WINDOW_MS', 60000); // 1 minute
// The header carrying the visitor's address behind Cloudflare and the gateway; rate limits key on
// it (src/http/clientKey.js). Empty: key on the TCP peer.
// Read directly: parseStringEnv treats an empty value as unset, and empty here means "off".
export const RATE_LIMIT_CLIENT_IP_HEADER = (process.env.RATE_LIMIT_CLIENT_IP_HEADER ?? 'cf-connecting-ip').trim().toLowerCase();
// The MCP HTTP endpoint: requests per client per RATE_LIMIT_WINDOW_MS, open sessions, and how long
// an unused session is kept.
export const MCP_RATE_LIMIT_MAX = parseIntEnv('MCP_RATE_LIMIT_MAX', 120);
export const MCP_MAX_SESSIONS = parseIntEnv('MCP_MAX_SESSIONS', 200);
export const MCP_SESSION_IDLE_MS = parseIntEnv('MCP_SESSION_IDLE_MS', 30 * 60 * 1000);
export const RELOAD_RATE_LIMIT_MAX = parseIntEnv('RELOAD_RATE_LIMIT_MAX', 5);
export const FEEDBACK_RATE_LIMIT_MAX = parseIntEnv('FEEDBACK_RATE_LIMIT_MAX', 5);
export const SEARCH_RATE_LIMIT_MAX = parseIntEnv('SEARCH_RATE_LIMIT_MAX', 30);

// RPC health check
export const RPC_CHECK_TIMEOUT_MS = parseIntEnv('RPC_CHECK_TIMEOUT_MS', 8000);
/**
 * @deprecated Unused since the unified rolling refresher (services/chainRefresher.js).
 * The new loop processes one chain per tick; each chain's RPC endpoints are
 * checked in parallel inside that chain's job. There is no global concurrency
 * cap. Kept for backwards-compatible env parsing; safe to remove in v2.
 */
export const RPC_CHECK_CONCURRENCY = parseIntEnv('RPC_CHECK_CONCURRENCY', 8);
export const MAX_ENDPOINTS_PER_CHAIN = parseIntEnv('MAX_ENDPOINTS_PER_CHAIN', 5);
// An open incident whose provider has posted nothing about it for this long is stale: listed
// as such, not counted as ongoing, and charged as downtime only until its last update.
export const PROVIDER_INCIDENT_STALE_MS = parseIntEnv('PROVIDER_INCIDENT_STALE_MS', 72 * 60 * 60 * 1000);
// How often a chain's node fork schedule (eth_config, EIP-7910) is re-read from a working RPC,
// and how long a chain none of whose RPCs answers it waits before it is asked again.
export const NODE_FORK_SCHEDULE_REFRESH_MS = parseIntEnv('NODE_FORK_SCHEDULE_REFRESH_MS', 6 * 60 * 60 * 1000);
export const NODE_FORK_SCHEDULE_RETRY_MS = parseIntEnv('NODE_FORK_SCHEDULE_RETRY_MS', 24 * 60 * 60 * 1000);
// Working endpoints asked for eth_config per check, until one answers.
export const NODE_FORK_SCHEDULE_MAX_URLS = parseIntEnv('NODE_FORK_SCHEDULE_MAX_URLS', 3);
// A node fork further ahead than this is a placeholder, not a schedule: clients park a fork they
// have not scheduled at a far date (NetX at 2030-01-01, LUKSO at 2050-01-01).
export const NODE_FORK_SCHEDULE_MAX_AHEAD_MS = parseIntEnv('NODE_FORK_SCHEDULE_MAX_AHEAD_MS', 365 * 24 * 60 * 60 * 1000);
// The earliest a fork can really have activated: the EVM's own start, Ethereum's genesis block
// (2015-07-30T15:26:13Z, unix seconds). A node reporting a fork active since 1970-01-04 has it
// configured from genesis at a tiny timestamp; that is not a dated event.
export const NODE_FORK_SCHEDULE_MIN_TIME = parseIntEnv('NODE_FORK_SCHEDULE_MIN_TIME', 1438269973);

// Search
export const MAX_SEARCH_QUERY_LENGTH = parseIntEnv('MAX_SEARCH_QUERY_LENGTH', 200);

// Data source URLs
export const DATA_SOURCE_THE_GRAPH = parseStringEnv(
  'DATA_SOURCE_THE_GRAPH',
  'https://networks-registry.thegraph.com/TheGraphNetworksRegistry.json'
);
export const DATA_SOURCE_CHAINLIST = parseStringEnv(
  'DATA_SOURCE_CHAINLIST',
  'https://chainlist.org/rpcs.json'
);
export const DATA_SOURCE_CHAINS = parseStringEnv(
  'DATA_SOURCE_CHAINS',
  'https://chainid.network/chains.json'
);
export const DATA_SOURCE_SLIP44 = parseStringEnv(
  'DATA_SOURCE_SLIP44',
  'https://raw.githubusercontent.com/satoshilabs/slips/master/slip-0044.md'
);
export const DATA_SOURCE_L2BEAT_API = parseStringEnv(
  'DATA_SOURCE_L2BEAT_API',
  'https://api.ethbeat.org/v1/projects?isArchived=false'
);
export const L2BEAT_FETCH_TIMEOUT_MS = parseIntEnv('L2BEAT_FETCH_TIMEOUT_MS', 10000);
// The rest of L2BEAT's API (now named ETHBEAT): value and activity history, tokens, contracts,
// transfers between chains, DeFi and CROPS reviews. Collected by src/sources/l2beatData.js on its
// own schedule, one request every L2BEAT_COLLECT_INTERVAL_MS (their limit is unpublished), and
// served from our copy: a visitor's request never reaches L2BEAT. The copy is also written to
// L2BEAT_COLLECT_DIR (when DATA_CACHE_ENABLED), so a restart reads only what has come due.
export const L2BEAT_COLLECT_ENABLED = parseBooleanEnv('L2BEAT_COLLECT_ENABLED', true);
export const L2BEAT_API_URL = parseStringEnv('L2BEAT_API_URL', 'https://api.ethbeat.org/v1');
export const L2BEAT_COLLECT_INTERVAL_MS = Math.max(250, parseIntEnv('L2BEAT_COLLECT_INTERVAL_MS', 2000));
export const L2BEAT_COLLECT_TIMEOUT_MS = parseIntEnv('L2BEAT_COLLECT_TIMEOUT_MS', 30000);
export const L2BEAT_COLLECT_DIR = parseStringEnv('L2BEAT_COLLECT_DIR', '.cache/l2beat');

// DefiLlama's public config (no API key). Only its chain map is kept; the
// payload is ~8MB because it also carries every protocol, hence the longer timeout.
export const DATA_SOURCE_DEFILLAMA_CONFIG = parseStringEnv(
  'DATA_SOURCE_DEFILLAMA_CONFIG',
  'https://api.llama.fi/config'
);
export const DEFILLAMA_FETCH_TIMEOUT_MS = parseIntEnv('DEFILLAMA_FETCH_TIMEOUT_MS', 30000);

// web3icons (MIT): network metadata naming, per EVM chain ID, the icon file that draws it, and
// the directory the SVGs are served from (`<base>/<networks|tokens>/<variant>/<file>.svg`).
export const DATA_SOURCE_WEB3ICONS_NETWORKS = parseStringEnv(
  'DATA_SOURCE_WEB3ICONS_NETWORKS',
  'https://raw.githubusercontent.com/0xa3k5/web3icons/main/packages/common/src/metadata/networks.json'
);
export const WEB3ICONS_SVG_BASE_URL = parseStringEnv(
  'WEB3ICONS_SVG_BASE_URL',
  'https://cdn.jsdelivr.net/gh/0xa3k5/web3icons@main/packages/core/src/svgs'
);
export const WEB3ICONS_FETCH_TIMEOUT_MS = parseIntEnv('WEB3ICONS_FETCH_TIMEOUT_MS', 15000);

// OP superchain-registry: the chains it lists (chainList.json) each have a config file there
// (`superchain/configs/<network>/<chain>.toml`) with their [hardforks] times, so the repository is
// linked to them for chains-client-feed's fork-source search (src/sources/superchainRegistry.js).
export const DATA_SOURCE_SUPERCHAIN_REGISTRY_CHAINLIST = parseStringEnv(
  'DATA_SOURCE_SUPERCHAIN_REGISTRY_CHAINLIST',
  'https://raw.githubusercontent.com/ethereum-optimism/superchain-registry/main/chainList.json'
);
export const SUPERCHAIN_REGISTRY_FETCH_TIMEOUT_MS = parseIntEnv('SUPERCHAIN_REGISTRY_FETCH_TIMEOUT_MS', 15000);
// How often the chain list is read again (0 disables the timer; the snapshot is then served).
export const SUPERCHAIN_REGISTRY_REFRESH_MS = parseIntEnv('SUPERCHAIN_REGISTRY_REFRESH_MS', 6 * 60 * 60 * 1000);

// How long L2BEAT data may go without a successful refresh before /health
// flags it stale. L2BEAT refreshes once per full rolling sweep
// (CHAIN_REFRESHER_TICK_MS × chain count ≈ tens of minutes for ~3k chains),
// so this bound must be generous — a tight value (e.g. the old 2× refresh
// interval) reads as permanently "degraded" even though the refresher is
// healthy. Default 6h catches a genuinely stuck refresher without false alarms.
export const L2BEAT_STALE_AFTER_MS = parseIntEnv('L2BEAT_STALE_AFTER_MS', 6 * 60 * 60 * 1000);

// How old the L2BEAT data being served may be before /health reports "degraded". A refresh that
// falls back to the checked-in snapshot still counts as a refresh, so the bound above cannot see
// that months-old data is served. Default 14 days: a recent snapshot is a fine stand-in.
export const L2BEAT_DATA_MAX_AGE_MS = parseIntEnv('L2BEAT_DATA_MAX_AGE_MS', 14 * 24 * 60 * 60 * 1000);

// Source fetch resilience. A source fetch is retried with exponential backoff
// before being treated as failed, so a transient blip at startup doesn't leave
// a registry permanently empty until a manual reload.
export const SOURCE_FETCH_MAX_RETRIES = parseIntEnv('SOURCE_FETCH_MAX_RETRIES', 3);
export const SOURCE_FETCH_RETRY_BASE_MS = parseIntEnv('SOURCE_FETCH_RETRY_BASE_MS', 500);
// Background self-heal: every interval, if any core/supplementary source is
// currently missing (e.g. failed at boot), re-fetch all sources. Set to 0 to
// disable. Default 15 min.
export const SOURCE_REFRESH_INTERVAL_MS = parseIntEnv('SOURCE_REFRESH_INTERVAL_MS', 900000);
// The registries change upstream (new chains, statuses, aliases) and everything learned from them
// (network words, fork names) follows only on a reload. The same timer reloads them once they are
// this old, even when nothing failed. Set to 0 to reload only on failure. Default 6 h.
// How long every endpoint of a chain must have failed before validation calls the chain
// unreachable (rule 18): long enough that an outage, or one bad sweep from our network, is not
// reported as a dead network. Default 3 days.
export const RPC_DEAD_AFTER_MS = parseIntEnv('RPC_DEAD_AFTER_MS', 259200000);
export const REGISTRY_MAX_AGE_MS = parseIntEnv('REGISTRY_MAX_AGE_MS', 21600000);
// How long fetch's connection pools live before they are replaced (src/transport/connectionPools.js):
// Node keeps one per host ever contacted, and the RPC sweep contacts thousands. 0 keeps them forever;
// anything shorter than a minute runs as a minute.
export const FETCH_POOL_MAX_AGE_MS = parseIntEnv('FETCH_POOL_MAX_AGE_MS', 600000);
/**
 * @deprecated Cadence is now driven by the unified rolling refresher
 * (CHAIN_REFRESHER_TICK_MS × queue length). Kept so /scaling/status can keep
 * exposing the value as a hint to consumers, but no longer used for
 * scheduling. Safe to remove in v2 once consumers migrate to /refresher.
 */
export const L2BEAT_REFRESH_INTERVAL_MS = parseIntEnv('L2BEAT_REFRESH_INTERVAL_MS', 300000);

// Disk cache
export const DATA_CACHE_ENABLED = parseBooleanEnv('DATA_CACHE_ENABLED', true);
export const DATA_CACHE_FILE = parseStringEnv('DATA_CACHE_FILE', '.cache/chains-api-data.json');

// MariaDB for state that must outlive a pod: RPC health per chain (src/store/rpcHealthDb.js).
// Used when host, user and password are all set; otherwise that state stays in files beside
// DATA_CACHE_FILE, which last only as long as the container's disk.
export const CHAINS_API_DB_HOST = parseStringEnv('CHAINS_API_DB_HOST', '');
export const CHAINS_API_DB_PORT = parseIntEnv('CHAINS_API_DB_PORT', 3306);
export const CHAINS_API_DB_NAME = parseStringEnv('CHAINS_API_DB_NAME', 'chains_api');
export const CHAINS_API_DB_USER = parseStringEnv('CHAINS_API_DB_USER', '');
export const CHAINS_API_DB_PASSWORD = parseStringEnv('CHAINS_API_DB_PASSWORD', '');

// CORS
export const CORS_ORIGIN = parseStringEnv('CORS_ORIGIN', '*');
// The service's public origin (https://host, no path). When set, the MCP endpoint requires a
// licence key or an OAuth token, and the service is its own OAuth 2.1 authorization server
// (src/auth/oauth.js). Empty: MCP stays anonymous, as before.
function parseOriginEnv(name) {
  const raw = (process.env[name] ?? '').trim();
  if (!raw) return '';
  let url;
  try { url = new URL(raw); } catch { url = null; }
  const local = url && url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (!url || (url.protocol !== 'https:' && !local) || url.pathname !== '/' || url.search || url.hash || url.username) {
    console.error(`Invalid value for ${name}: "${raw}" (expected https://host with no path). OAuth stays off.`);
    process.exit(1);
  }
  return url.origin;
}
export const PUBLIC_ORIGIN = parseOriginEnv('PUBLIC_ORIGIN');

// x402 pay-per-call for MCP tools (src/auth/x402.js). Off by default. When on, a client without
// a licence can still connect, and pays X402_PRICE_USD in USDC per tool call, verified and
// settled by the facilitator; a licensee (key or OAuth token) never pays. Requests to the
// X402_DOMAINS hosts (default: PUBLIC_ORIGIN's host) are always charged; any other request is free
// only when it comes straight from inside the cluster (a private address, no proxy headers), so
// in-cluster callers use the tools free; with neither set, every request is charged.
export const X402_ENABLED = parseBooleanEnv('X402_ENABLED', false);
function parseX402() {
  if (!X402_ENABLED) return {};
  const payTo = parseStringEnv('X402_PAY_TO', '').trim();
  const network = parseStringEnv('X402_NETWORK', 'eip155:84532').trim();
  const rawPrice = parseStringEnv('X402_PRICE_USD', '0.001').trim();
  const priceUsd = Number(rawPrice);
  const facilitatorUrl = parseStringEnv('X402_FACILITATOR_URL', 'https://x402.org/facilitator').trim();
  let facilitator;
  try { facilitator = new URL(facilitatorUrl); } catch { facilitator = null; }
  const domains = parseStringEnv('X402_DOMAINS', PUBLIC_ORIGIN ? new URL(PUBLIC_ORIGIN).hostname : '')
    .split(',').map(d => d.trim().toLowerCase().replace(/\.$/, '')).filter(Boolean);
  // Trusted RPC endpoints of the payment network, for the on-chain check of a lost settlement.
  // Unset: the registry's fastest healthy endpoints, which come from public lists anyone can add to.
  const listedRpcUrls = parseStringEnv('X402_RPC_URLS', '').split(',').map(u => u.trim()).filter(Boolean);
  const badRpcUrls = listedRpcUrls.filter(u => { try { return !['https:', 'http:'].includes(new URL(u).protocol); } catch { return true; } });
  // Each counted once: the same endpoint listed twice must not pass for two that agree.
  const rpcUrls = badRpcUrls.length ? listedRpcUrls : [...new Set(listedRpcUrls.map(u => new URL(u).href))];
  // Bare hostnames: one with a scheme, port or path would never match a request, leaving every call free.
  const badDomains = domains.filter(d => !d.split('.').every(label => /^[a-z0-9-]{1,63}$/.test(label) && !label.startsWith('-') && !label.endsWith('-')));
  const problems = [
    !/^0x[0-9a-fA-F]{40}$/.test(payTo) && `X402_PAY_TO "${payTo}" (expected a 0x wallet address)`,
    // An EVM chain as CAIP-2, e.g. eip155:84532 (Base Sepolia) or eip155:8453 (Base): the paywall
    // registers only the EVM exact scheme.
    !/^eip155:[1-9]\d{0,18}$/.test(network) && `X402_NETWORK "${network}" (expected an EVM CAIP-2 id such as eip155:8453)`,
    // USDC has 6 decimals: a smaller price would be charged as 0.
    !(Number.isFinite(priceUsd) && priceUsd >= 0.000001) && `X402_PRICE_USD "${rawPrice}" (expected at least 0.000001)`,
    facilitator?.protocol !== 'https:' && `X402_FACILITATOR_URL "${facilitatorUrl}" (expected an https URL)`,
    badDomains.length > 0 && `X402_DOMAINS "${badDomains.join(', ')}" (expected bare hostnames such as chains-api.example.com)`,
    badRpcUrls.length > 0 && `X402_RPC_URLS "${badRpcUrls.join(', ')}" (expected http(s) URLs)`,
    // The check needs two endpoints to agree; a single one could never confirm a payment.
    rpcUrls.length === 1 && `X402_RPC_URLS has one distinct endpoint (expected at least two, which must agree)`
  ].filter(Boolean);
  if (problems.length) {
    console.error(`X402_ENABLED is set but: ${problems.join('; ')}.`);
    process.exit(1);
  }
  return { payTo, network, priceUsd, facilitatorUrl: trimEndOf(facilitator.href, '/'), domains, rpcUrls };
}
export const X402 = parseX402();

// Terms of use for the hosted service, and where a commercial licence is asked for. Sent as a
// `Link: <TERMS_URL>; rel="license"` header on every response, in robots.txt and in tdmrep.json.
export const TERMS_URL = parseStringEnv('TERMS_URL', 'https://chains-api.johnaverse.cc/terms');
export const LICENSING_CONTACT = parseStringEnv('LICENSING_CONTACT', 'licensing@johnaverse.cc');

// Where the dashboard runs besides /ui on this host, comma-separated: requests from it are
// audited as client kind "dashboard" (src/http/accessLog.js).
export const DASHBOARD_ORIGINS = parseStringEnv('DASHBOARD_ORIGINS', 'https://www.johnaverse.cc')
  .split(',').map(o => trimEndOf(o.trim(), '/')).filter(Boolean);

// OpenTelemetry tracing (src/util/telemetry.js): on when an OTLP endpoint is set. The exporter
// reads the standard OTEL_EXPORTER_OTLP_* variables (endpoint, headers, timeout) itself.
// OTEL_SDK_DISABLED is read as OpenTelemetry reads it: trimmed, any letter case.
export const OTEL_ENABLED = parseStringEnv('OTEL_SDK_DISABLED', '').trim().toLowerCase() !== 'true'
  && (parseStringEnv('OTEL_EXPORTER_OTLP_ENDPOINT', '') !== '' || parseStringEnv('OTEL_EXPORTER_OTLP_TRACES_ENDPOINT', '') !== '');
export const OTEL_SERVICE_NAME = parseStringEnv('OTEL_SERVICE_NAME', 'chains-api');
// Share of traces that start here and are kept (0..1); a trace the caller sampled always is.
export const OTEL_SAMPLE_RATIO = (() => {
  const text = parseStringEnv('OTEL_TRACES_SAMPLER_ARG', '').trim();
  const parsed = Number(text);
  return text === '' || !Number.isFinite(parsed) ? 1 : Math.min(1, Math.max(0, parsed));
})();

// Proxy (optional)
export const PROXY_URL = parseStringEnv('PROXY_URL', '');
export const PROXY_ENABLED = PROXY_URL !== '';

// Price cache
export const PRICE_CACHE_TTL_MS = parseIntEnv('PRICE_CACHE_TTL_MS', 3600000);
export const PRICE_NEGATIVE_CACHE_TTL_MS = parseIntEnv('PRICE_NEGATIVE_CACHE_TTL_MS', 300000);
export const PRICE_FETCH_TIMEOUT_MS = parseIntEnv('PRICE_FETCH_TIMEOUT_MS', 3000);
// How old COINGECKO'S OWN `last_updated_at` may be before a quote stops counting as current.
//
// Named for the quote rather than for staleness because three different durations meet here
// and only one of them is about us:
//   • the "24h" in 24h volume is CoinGecko's measurement WINDOW, which rolls continuously
//     upstream and is not a refresh interval at all;
//   • PRICE_CACHE_TTL_MS is how often WE re-read the number;
//   • this is how stale the UPSTREAM number may be before we refuse to call it current.
// The last two both defaulting to a day's magnitude was needlessly confusing.
//
// CoinGecko keeps serving quotes for assets whose market has moved on (observed 183 days for
// matic-network, 274 for the since-delisted oec-token), so without this a long-dead number is
// indistinguishable from a live one. A day is deliberately generous — a real market moves
// within minutes — because the job is to catch the dead, not the merely quiet.
export const PRICE_QUOTE_MAX_AGE_MS = parseIntEnv('PRICE_QUOTE_MAX_AGE_MS', 86400000);

// How often to re-warm every mapped asset in the background. Without this, prices refresh
// only when a request happens to find an expired entry, which makes one unlucky caller per
// hour wait on a CoinGecko round trip. One batched request per tick — ~32 calls a day against
// a free tier that allows tens per minute. 0 disables it and restores purely lazy refresh.
//
// Deliberately SHORTER than PRICE_CACHE_TTL_MS. Setting the two equal, as the first cut did,
// means the cache expires at the same instant the refresher fires — so a request landing in
// that gap still pays the round trip, which is the one thing this timer exists to prevent.
// Re-warming at 45 minutes keeps an hour-long entry continuously warm.
export const PRICE_REFRESH_INTERVAL_MS = parseIntEnv('PRICE_REFRESH_INTERVAL_MS', 2700000);

// Blockscout explorer (keyless). Used as an independent, non-RPC witness for
// the chain-halt check: a chain's own RPC endpoints can agree with each other
// and still all be wrong, so a second opinion from a different stack matters.
// Per-instance endpoints (eth.blockscout.com/api/v2) need no API key and cap
// at 10 rps per IP — the whole pod shares one IP, hence MAX_RPS well under it.
export const BLOCKSCOUT_ENABLED = parseBooleanEnv('BLOCKSCOUT_ENABLED', true);
// Liveness data: a short TTL absorbs repeat questions without serving stale
// heights into a halt verdict.
export const BLOCKSCOUT_CACHE_TTL_MS = parseIntEnv('BLOCKSCOUT_CACHE_TTL_MS', 15000);
// Which instance serves a chain changes on the order of never, and ~2200 of
// the ~2700 registry chains have none — so resolution (including the negative
// result) is cached for hours to keep them from being re-probed per question.
export const BLOCKSCOUT_INSTANCE_CACHE_TTL_MS = parseIntEnv('BLOCKSCOUT_INSTANCE_CACHE_TTL_MS', 21600000);
export const BLOCKSCOUT_FETCH_TIMEOUT_MS = parseIntEnv('BLOCKSCOUT_FETCH_TIMEOUT_MS', 4000);
export const BLOCKSCOUT_MAX_RPS = parseIntEnv('BLOCKSCOUT_MAX_RPS', 5);

// Chain-halt check. Probes a chain's public RPC endpoints live (plus the
// explorer above) and decides whether the chain itself has stopped producing
// blocks, as opposed to a single endpoint falling behind.
export const HALT_CHECK_MAX_ENDPOINTS = parseIntEnv('HALT_CHECK_MAX_ENDPOINTS', 8);
export const HALT_CHECK_TIMEOUT_MS = parseIntEnv('HALT_CHECK_TIMEOUT_MS', 5000);
// A block is "overdue" once it is older than MULTIPLIER x the chain's average
// block time. MIN_SECONDS is a floor, not a nicety: on a 2s-block chain a bare
// multiple would call a halt after six seconds of ordinary jitter.
export const HALT_BLOCK_TIME_MULTIPLIER = parseIntEnv('HALT_BLOCK_TIME_MULTIPLIER', 3);
export const HALT_MIN_SECONDS = parseIntEnv('HALT_MIN_SECONDS', 90);

// Live incidents feed (chains-status-news). Used by the get_live_incidents
// tool so the assistant/MCP can answer "is X down" questions server-side.
export const LIVE_INCIDENTS_URL = parseStringEnv(
  'LIVE_INCIDENTS_URL',
  'https://chains-status-news.johnaverse.cc'
);
export const LIVE_INCIDENTS_CACHE_TTL_MS = parseIntEnv('LIVE_INCIDENTS_CACHE_TTL_MS', 60000);
export const LIVE_INCIDENTS_FETCH_TIMEOUT_MS = parseIntEnv('LIVE_INCIDENTS_FETCH_TIMEOUT_MS', 10000);

// Forum/governance news feed (chains-forum-news). Used by the get_forum_news
// tool so the assistant/MCP can answer governance-discussion questions.
export const FORUM_NEWS_URL = parseStringEnv(
  'FORUM_NEWS_URL',
  'https://chains-forum-news.johnaverse.cc'
);
// Ecosystem/editorial news feed (chains-news). Cluster DNS in deployment; the public host
// is only a local-dev convenience — see docs/SERVICE-CONTRACT.md rule 1 on why an unset
// var must not silently leave the cluster.
export const WEB3_NEWS_URL = parseStringEnv(
  'WEB3_NEWS_URL',
  'https://chains-news.johnaverse.cc'
);
// Blockchain client release feed (chains-client-feed): hard-fork activations read from client
// release notes and changelogs. Unlike the other feeds there is no public host to fall back to,
// so unset means the feed is simply not read — never a request that leaves the cluster.
export const CLIENT_FEED_URL = parseStringEnv('CLIENT_FEED_URL', '');
export const CLIENT_FEED_FETCH_TIMEOUT_MS = parseIntEnv('CLIENT_FEED_FETCH_TIMEOUT_MS', 10000);
// Fork names and schedules from the networks' client code (chains-client-feed /fork-source):
// how often a found answer is asked again (the feed re-reads the code each period), and when
// a pending, failed or not-found answer is retried.
export const FORK_SOURCE_RECHECK_MS = parseIntEnv('FORK_SOURCE_RECHECK_MS', 60 * 60 * 1000);
export const FORK_SOURCE_PENDING_RETRY_MS = parseIntEnv('FORK_SOURCE_PENDING_RETRY_MS', 5 * 60 * 1000);
export const FORK_SOURCE_FAILED_RETRY_MS = parseIntEnv('FORK_SOURCE_FAILED_RETRY_MS', 30 * 60 * 1000);
export const FORK_SOURCE_NOT_FOUND_RETRY_MS = parseIntEnv('FORK_SOURCE_NOT_FOUND_RETRY_MS', 24 * 60 * 60 * 1000);
// How long the /client-releases proxy holds one upstream answer before re-reading it.
export const CLIENT_FEED_CACHE_TTL_MS = parseIntEnv('CLIENT_FEED_CACHE_TTL_MS', 60000);
// Total size of client-feed responses kept in memory. The 200-key cap alone let a run of large
// distinct queries (500-release pages, ~1 MB parsed each) grow the heap past Node's limit in a
// 512 Mi pod (2026-10-24: out of memory after 18.5 h). Default 32 MB.
export const CLIENT_FEED_CACHE_MAX_BYTES = parseIntEnv('CLIENT_FEED_CACHE_MAX_BYTES', 32 * 1024 * 1024);
// growthepie (https://www.growthepie.com): Ethereum L2 fundamentals, fees, economics, blockspace and
// DA usage. Public, chain-level ("Basic") data; attribution to growthepie is required wherever it
// is shown. Each file is re-read on its own cadence (src/sources/growthepie.js); a checked-in
// snapshot answers when the API is unreachable or gated. GROWTHEPIE_ENABLED=false turns it off.
export const GROWTHEPIE_ENABLED = parseBooleanEnv('GROWTHEPIE_ENABLED', true);
export const GROWTHEPIE_API_URL = parseStringEnv('GROWTHEPIE_API_URL', 'https://api.growthepie.com/v1');
export const GROWTHEPIE_FETCH_TIMEOUT_MS = parseIntEnv('GROWTHEPIE_FETCH_TIMEOUT_MS', 30000);
// How often the background timer looks for files that are due (each has its own max age).
export const GROWTHEPIE_REFRESH_TICK_MS = parseIntEnv('GROWTHEPIE_REFRESH_TICK_MS', 15 * 60 * 1000);
export const WEB3_NEWS_CACHE_TTL_MS = parseIntEnv('WEB3_NEWS_CACHE_TTL_MS', 60000);
export const WEB3_NEWS_FETCH_TIMEOUT_MS = parseIntEnv('WEB3_NEWS_FETCH_TIMEOUT_MS', 10000);

export const FORUM_NEWS_CACHE_TTL_MS = parseIntEnv('FORUM_NEWS_CACHE_TTL_MS', 60000);
export const FORUM_NEWS_FETCH_TIMEOUT_MS = parseIntEnv('FORUM_NEWS_FETCH_TIMEOUT_MS', 10000);

// Assistant (optional LLM chat over the registry + live incidents).
// Disabled unless ASSISTANT_LLM_URL points at an OpenAI-compatible server
// (e.g. Ollama: http://localhost:11434).
export const ASSISTANT_LLM_URL = parseStringEnv('ASSISTANT_LLM_URL', '');
export const ASSISTANT_ENABLED = ASSISTANT_LLM_URL !== '';
// Optional bearer token for key-protected OpenAI-compatible servers
// (OpenAI, OpenRouter, Groq, or an auth-fronted Ollama). Never logged or
// exposed via any endpoint.
export const ASSISTANT_LLM_API_KEY = parseStringEnv('ASSISTANT_LLM_API_KEY', '');
export const ASSISTANT_MODEL = parseStringEnv('ASSISTANT_MODEL', 'qwen3');
// Optional fallback provider: when the primary LLM fails a call, the run
// switches here (sticky for the rest of that run). Any OpenAI-compatible
// server — e.g. a smaller local model, or a hosted API with a key.
export const ASSISTANT_FALLBACK_LLM_URL = parseStringEnv('ASSISTANT_FALLBACK_LLM_URL', '');
export const ASSISTANT_FALLBACK_LLM_API_KEY = parseStringEnv('ASSISTANT_FALLBACK_LLM_API_KEY', '');
export const ASSISTANT_FALLBACK_MODEL = parseStringEnv('ASSISTANT_FALLBACK_MODEL', '');
export const ASSISTANT_MAX_TOOL_ITERATIONS = parseIntEnv('ASSISTANT_MAX_TOOL_ITERATIONS', 6);
export const ASSISTANT_TIMEOUT_MS = parseIntEnv('ASSISTANT_TIMEOUT_MS', 60000);
export const ASSISTANT_MAX_TOKENS = parseIntEnv('ASSISTANT_MAX_TOKENS', 1024);
export const ASSISTANT_RATE_LIMIT_MAX = parseIntEnv('ASSISTANT_RATE_LIMIT_MAX', 10);
export const ASSISTANT_MAX_MESSAGES = parseIntEnv('ASSISTANT_MAX_MESSAGES', 20);
export const ASSISTANT_MAX_MESSAGE_LENGTH = parseIntEnv('ASSISTANT_MAX_MESSAGE_LENGTH', 4000);
export const ASSISTANT_TOOL_RESULT_MAX_CHARS = parseIntEnv('ASSISTANT_TOOL_RESULT_MAX_CHARS', 8000);
// Async job handling: slow local models exceed reverse-proxy timeouts
// (observed 15s ingress 504s), so POST /assistant/chat waits at most
// SYNC_WAIT for the answer and otherwise returns 202 + a job id the client
// polls. Finished jobs are kept for JOB_TTL; at most MAX_CONCURRENT_JOBS
// LLM runs are in flight at once.
// Pre-classification topic guard: a cheap extra LLM call that rejects
// off-topic questions before the (expensive) tool loop runs. Fails open —
// classifier trouble never blocks on-topic questions.
export const ASSISTANT_TOPIC_GUARD = parseBooleanEnv('ASSISTANT_TOPIC_GUARD', true);
export const ASSISTANT_SYNC_WAIT_MS = parseIntEnv('ASSISTANT_SYNC_WAIT_MS', 8000);
export const ASSISTANT_JOB_TTL_MS = parseIntEnv('ASSISTANT_JOB_TTL_MS', 600000);
export const ASSISTANT_MAX_CONCURRENT_JOBS = parseIntEnv('ASSISTANT_MAX_CONCURRENT_JOBS', 4);
