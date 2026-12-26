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
  '/validate/incidents': 'Contradictions in the cached live incident feed and its LLM enrichment: unrecognized statuses/classes, model-vs-operator disagreement, and chains named only by the model. ?refresh=true re-fetches the feed and needs DIAGNOSTICS_TOKEN in the x-diagnostics-token header (404 when unset)',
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
  '/scaling/status': 'Get L2BEAT refresher status (last refresh, source, errors)',
  '/l2beat/projects': 'Every project L2BEAT tracks, with stage, risks, badges and value secured (?archived, ?layer, ?type)',
  '/l2beat/projects/:project': 'One L2BEAT project by L2BEAT id, page slug or chain ID',
  '/l2beat/projects/:project/tokens': 'The tokens that make up its value secured, largest first',
  '/l2beat/projects/:project/contracts': 'Its contracts',
  '/l2beat/projects/:project/tvs': 'Its value secured over time, by source and asset type (?range=7d|30d|90d|180d|1y|max)',
  '/l2beat/projects/:project/activity': 'Its transactions and user operations per day (?range=30d|90d|180d|1y|max)',
  '/l2beat/tvs': 'Value secured by all active layer 2s and 3s over time (?range, ?category)',
  '/l2beat/activity': 'Transactions and user operations per day, all layer 2s and 3s (?range)',
  '/l2beat/tokens/:tokenId': 'Amount and value of one token over time (?range)',
  '/l2beat/interop/protocols': 'Cross-chain transfers of the last 24 hours per bridging protocol',
  '/l2beat/interop/chains': 'Cross-chain transfers of the last 24 hours per chain, in and out',
  '/l2beat/interop/chains/:chain': 'The same for one chain, by L2BEAT id or chain ID',
  '/l2beat/defi': 'DeFi protocols L2BEAT assessed: risks and metrics',
  '/l2beat/defi/:project': 'One assessed DeFi protocol',
  '/l2beat/crops': 'CROPS reviews: censorship resistance, open source, privacy and security',
  '/l2beat/crops/:project': 'One CROPS review',
  '/l2beat/crops/address/:chainId/:address': 'The reviewed protocols a contract belongs to',
  '/l2beat/status': 'Reads of the L2BEAT API: cache, requests in the last minute, last error',
  '/metrics': 'Prometheus exposition format (counters + gauges for source freshness, refreshes, validation)',
  '/refresher': 'Unified rolling refresher status (queue depth, sweep cursor, per-job-type state)',
  '/assistant': 'Assistant availability probe (enabled flag + model)',
  '/assistant/chat': 'Chat with the LLM assistant about chains, endpoints, scaling, and live incidents (POST)',
  '/docs': 'Interactive API reference (Swagger UI)',
  '/openapi.json': 'OpenAPI 3 specification (machine-readable)'
};

export async function rootRoute(fastify) {
  fastify.get('/', async () => ({
    name: 'Chains API',
    version: pkg.version,
    description: 'API query service for blockchain chain data from multiple sources',
    // Free for personal, academic and non-profit/open-source use; commercial use needs a licence.
    terms: TERMS_URL,
    commercialLicensing: LICENSING_CONTACT,
    endpoints: ENDPOINTS,
    dataSources: [
      DATA_SOURCE_THE_GRAPH,
      DATA_SOURCE_CHAINLIST,
      DATA_SOURCE_CHAINS,
      DATA_SOURCE_SLIP44,
      DATA_SOURCE_L2BEAT_API
    ]
  }));
}
