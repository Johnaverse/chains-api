import pkg from '../../../package.json' with { type: 'json' };
import {
  DATA_SOURCE_THE_GRAPH,
  DATA_SOURCE_CHAINLIST,
  DATA_SOURCE_CHAINS,
  DATA_SOURCE_SLIP44,
  DATA_SOURCE_L2BEAT_API,
  TERMS_URL,
  LICENSING_CONTACT
} from '../../../config.js';

const ENDPOINTS = {
  '/terms': 'Terms of use: free for personal, academic and non-profit/open-source use; commercial use requires a licence',
  '/health': 'Health check and data status (liveness; always 200 while the process is up)',
  '/ready': 'Readiness probe (503 until the first data load completes)',
  '/chains': 'Get all chains (optional ?tag=Testnet|L2|Beacon)',
  '/chains/:id': 'Get chain by ID',
  '/chains/:id/profile': 'Everything a chain profile page shows, in one response (chain, relations, RPC, clients, forks, events, status page, validation)',
  '/search?q={query}': 'Search chains by name or ID',
  '/relations': 'Get all chain relations data',
  '/relations/:id': 'Get relations for a specific chain by ID',
  '/endpoints': 'Get all chain endpoints (RPC, firehose, substreams)',
  '/endpoints/:id': 'Get endpoints for a specific chain by ID',
  '/sources': 'Get data sources status',
  '/export': 'Export cached snapshot file',
  '/slip44': 'Get all SLIP-0044 coin types as JSON',
  '/slip44/:coinType': 'Get specific SLIP-0044 coin type by ID',
  '/reload': 'Reload data from sources (POST)',
  '/validate': 'Validate chain data for potential human errors',
  '/validate/summary': 'The validation counts alone: total, by severity and per rule',
  '/validate/incidents': 'Contradictions in the cached live incident feed and its LLM enrichment: unrecognized statuses/classes, model-vs-operator disagreement, and chains named only by the model.',
  '/keywords': 'Get extracted keywords (blockchain names, network names, client names, etc.)',
  '/rpc-monitor': 'Get RPC endpoint monitoring results',
  '/rpc-monitor/:id': 'Get RPC monitoring results for a specific chain by ID',
  '/stats': 'Get aggregate stats (chain counts, RPC health percentage)',
  '/upgrades': 'Cross-feed upgrade timeline: scheduled upgrades with required software, urgency, follow-on incidents, and forum/news context',
  '/forks': 'Forks as entities: one per fork per network, with every provider window attached, activation evidence and lifecycle phase (?chainId, ?phase, ?scheduledOnly, ?include=upgrades)',
  '/timeline': 'Hardforks, software updates and maintenance as events, each grouping its client releases, provider rollout windows, news and fallout incidents; a chain\'s hardfork history with ?chainId&type=hardfork (?chainId, ?type, ?phase, ?since, ?until, ?limit)',
  '/client-releases/latest': 'Latest release of one client repository (?repo=owner/repo or URL): version, release link, hard fork included, mandatory, security release, CLI flag / config changes (?component, ?prerelease)',
  '/providers/stats': 'Per-RPC-provider quality indicators: incidents/resolution/availability derived from the provider\'s own status page (self-reported), plus registry-endpoint reachability (optional ?provider=)',
  '/feedback': 'Report wrong or misattributed info (POST only; reports are not served back)',
  '/summary': 'Slim dashboard projection: all chains (id, name, tags, relations, RPC count) + L2BEAT headline data, with ETag revalidation',
  '/relations/:id/graph?depth=N': 'BFS graph traversal of chain relations (default depth: 2)',
  '/scaling': 'Get all chains with L2BEAT scaling data (stage, category, DA layer, TVS)',
  '/scaling/:id': 'Get L2BEAT scaling data for a specific chain by ID',
  '/scaling/status': 'Get L2BEAT refresher status (last refresh, source, errors) and how far the collection of its other data is',
  '/scaling/projects': 'Every project L2BEAT tracks, current and archived (?archived, ?layer, ?type)',
  '/scaling/history': 'Value secured and transactions per day, all current layer 2s and 3s together (?range=30d|90d|1y|max)',
  '/scaling/:id/history': 'The same for one network, by chain ID or L2BEAT id (?range)',
  '/scaling/:id/tokens': 'The tokens that make up the value a network secures, largest first',
  '/scaling/:id/contracts': 'The contracts of a network, as L2BEAT lists them',
  '/interop/chains': 'Cross-chain transfers of the last 24 hours per chain, in and out',
  '/interop/chains/:id': 'The same for one chain, by chain ID or L2BEAT id',
  '/interop/bridges': 'Cross-chain transfers of the last 24 hours per bridge',
  '/reviews/defi': 'DeFi protocols L2BEAT assessed: risks and metrics (/reviews/defi/:id for one)',
  '/reviews/crops': 'CROPS reviews by L2BEAT: censorship resistance, open source, privacy and security (/reviews/crops/:id for one)',
  '/metrics': 'Prometheus exposition format (counters + gauges for source freshness, refreshes, validation)',
  '/refresher': 'Unified rolling refresher status (queue depth, sweep cursor, per-job-type state)',
  '/assistant': 'Assistant availability probe (enabled flag + model)',
  '/assistant/chat': 'Chat with the LLM assistant about chains, endpoints, scaling, and live incidents (POST)',
  '/docs': 'Interactive API reference (Swagger UI)',
  '/openapi.json': 'OpenAPI 3 specification (machine-readable)'
};

export async function rootRoute(fastify, { omit = [] } = {}) {
  // The paths this listener does not serve (the operator's, when they are on the admin port).
  const endpoints = Object.fromEntries(Object.entries(ENDPOINTS).filter(([path]) => !omit.includes(path)));
  fastify.get('/', async () => ({
    name: 'Chains API',
    version: pkg.version,
    description: 'API query service for blockchain chain data from multiple sources',
    // Free for personal, academic and non-profit/open-source use; commercial use needs a licence.
    terms: TERMS_URL,
    commercialLicensing: LICENSING_CONTACT,
    endpoints,
    dataSources: [
      DATA_SOURCE_THE_GRAPH,
      DATA_SOURCE_CHAINLIST,
      DATA_SOURCE_CHAINS,
      DATA_SOURCE_SLIP44,
      DATA_SOURCE_L2BEAT_API
    ]
  }));
}
