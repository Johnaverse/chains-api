import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from 'vitest';
import { createRequire } from 'node:module';
import { buildApp } from '../../index.js';
import Fastify from 'fastify';
import { buildAdminApp, startAdminApp, adminPortEnabled } from '../../src/http/adminApp.js';
import { reloadRoute } from '../../src/http/routes/operations.js';
import { clearValidationReport } from '../../src/services/validationReport.js';
import * as dataService from '../../dataService.js';
import * as fsPromises from 'node:fs/promises';

// Read the real package version (createRequire bypasses the node:fs/promises
// mock below) so this test tracks the single source of truth instead of a
// hardcoded literal that breaks on every release bump.
const { version: PKG_VERSION } = createRequire(import.meta.url)('../../package.json');

vi.mock('node:fs/promises', () => ({
  readFile: vi.fn(),
  stat: vi.fn()
}));

// Shared mock fn instances. Hoisted so multiple vi.mock factories below can
// reference the same identities — the test body uses `dataService.X` while
// route handlers under src/http/ import directly from src/store/, src/domain/,
// src/services/. Hoisting gives us one set of fns wired into all paths.
const mocks = vi.hoisted(() => ({
  loadData: vi.fn(),
  initializeDataOnStartup: vi.fn(),
  getCachedData: vi.fn(),
  searchChains: vi.fn(),
  getChainById: vi.fn(),
  getChainDetail: vi.fn(),
  filterChainsByFamily: vi.fn((chains, family) => (family ? chains.filter((c) => c.family?.toLowerCase().includes(String(family).toLowerCase())) : chains)),
  filterChainsBySource: vi.fn((chains, source) => (source ? chains.filter((c) => c.sourceStatus === source) : chains)),
  filterChainsByPqc: vi.fn((chains, pqc) => (pqc ? chains.filter((c) => c.pqcStatus === pqc) : chains)),
  getAllChains: vi.fn(),
  getAllRelations: vi.fn(),
  getRelationsById: vi.fn(),
  traverseRelations: vi.fn(),
  getEndpointsById: vi.fn(),
  getAllEndpoints: vi.fn(),
  validateChainData: vi.fn(),
  getRpcMonitoringResults: vi.fn(),
  getRpcMonitoringStatus: vi.fn(),
  startRpcHealthCheck: vi.fn(),
  runRpcHealthCheck: vi.fn(),
  getAllKeywords: vi.fn(),
  countChainsByTag: vi.fn()
}));

// Mock each src/ module that HTTP route handlers import from. These are the
// real seams now; dataService.js is just a thin re-export facade.
vi.mock('../../src/store/cache.js', () => ({
  cachedData: { theGraph: null, chainlist: null, chains: null, slip44: null, l2beat: null, indexed: null, lastUpdated: null, rpcHealth: {}, lastRpcCheck: null },
  applyDataToCache: vi.fn(),
  getCachedData: mocks.getCachedData
}));

vi.mock('../../src/store/queries.js', () => ({
  searchChains: mocks.searchChains,
  getChainById: mocks.getChainById,
  getChainDetail: mocks.getChainDetail,
  filterChainsByFamily: mocks.filterChainsByFamily,
  filterChainsBySource: mocks.filterChainsBySource,
  filterChainsByPqc: mocks.filterChainsByPqc,
  getAllChains: mocks.getAllChains,
  getEndpointsById: mocks.getEndpointsById,
  getAllEndpoints: mocks.getAllEndpoints,
  countChainsByTag: mocks.countChainsByTag,
  getRpcMonitoringResults: mocks.getRpcMonitoringResults
}));

vi.mock('../../src/domain/relations.js', () => ({
  getAllRelations: mocks.getAllRelations,
  getRelationsById: mocks.getRelationsById,
  traverseRelations: mocks.traverseRelations
}));

vi.mock('../../src/domain/keywords.js', () => ({
  getAllKeywords: mocks.getAllKeywords
}));

vi.mock('../../src/services/loader.js', () => ({
  loadData: mocks.loadData,
  initializeDataOnStartup: mocks.initializeDataOnStartup
}));

vi.mock('../../src/services/rpcHealth.js', () => ({
  startRpcHealthCheck: mocks.startRpcHealthCheck,
  runRpcHealthCheck: mocks.runRpcHealthCheck,
  getRpcMonitoringStatus: mocks.getRpcMonitoringStatus
}));

vi.mock('../../src/services/validation.js', () => ({
  validateChainData: mocks.validateChainData
}));

vi.mock('../../priceService.js', () => ({
  getPricesForChains: vi.fn(async (chainIds) => {
    const map = new Map();
    for (const id of chainIds) {
      map.set(id, id === 1 ? { usd: 2000.5, updatedAt: '2026-05-01T00:00:00.000Z' } : null);
    }
    return map;
  }),
  getPriceForChain: vi.fn(async (chainId) => {
    if (chainId === 1) return { usd: 2000.5, updatedAt: '2026-05-01T00:00:00.000Z' };
    return null;
  }),
  getCoinGeckoId: vi.fn(() => null),
  clearPriceCache: vi.fn(),
  prefetchAllPrices: vi.fn(async () => {}),
  // The server starts the hourly re-warm alongside the other refreshers; stubbed so the
  // integration suite never schedules a real interval.
  startPriceRefresh: vi.fn(),
  stopPriceRefresh: vi.fn()
}));

vi.mock('../../clientsView.js', () => ({
  getClientsByChain: vi.fn((chainId) => {
    const samples = {
      1: {
        chainId: 1,
        chainName: 'Ethereum Mainnet',
        totalNodes: 2,
        unknownNodes: 0,
        clients: [{
          name: 'geth', repo: 'ethereum/go-ethereum', language: 'Go',
          website: 'https://geth.ethereum.org', layer: 'execution', known: true,
          nodeCount: 2, versions: [{ version: 'v1.14.5', nodeCount: 2 }]
        }]
      },
      137: {
        chainId: 137,
        chainName: 'Polygon',
        totalNodes: 1,
        unknownNodes: 0,
        clients: [{
          name: 'bor', repo: 'maticnetwork/bor', language: 'Go',
          website: 'https://polygon.technology', layer: 'execution', known: true,
          nodeCount: 1, versions: [{ version: 'v1.3.0', nodeCount: 1 }]
        }]
      }
    };
    if (chainId === undefined) return Object.values(samples);
    return samples[chainId] ?? null;
  }),
  summarizeChainClients: vi.fn((chainResults) => {
    if (!chainResults || chainResults.length === 0) return null;
    return {
      chainId: chainResults[0].chainId,
      chainName: chainResults[0].chainName,
      totalNodes: chainResults.length,
      unknownNodes: 0,
      clients: [{
        name: 'geth', repo: 'ethereum/go-ethereum', language: 'Go',
        website: 'https://geth.ethereum.org', layer: 'execution', known: true,
        nodeCount: chainResults.length,
        versions: [{ version: 'v1.14.5', nodeCount: chainResults.length }]
      }]
    };
  })
}));

// Set default implementations for the hoisted mocks. Can't do this in
// vi.hoisted() because closures over the data would be re-created each
// suite; this gives us one stable set used everywhere.
function installMockDefaults() {
  mocks.loadData.mockResolvedValue({
    indexed: { all: [], byChainId: {} },
    lastUpdated: new Date().toISOString()
  });
  mocks.initializeDataOnStartup.mockResolvedValue({
    indexed: { all: [], byChainId: {} },
    lastUpdated: new Date().toISOString()
  });
  mocks.getCachedData.mockImplementation(() => ({
    indexed: {
      all: [
        { chainId: 1, name: 'Ethereum Mainnet', tags: ['L1'], sources: ['chains'] },
        { chainId: 137, name: 'Polygon', tags: ['L2'], sources: ['chainlist'] },
        { chainId: 11155111, name: 'Sepolia', tags: ['Testnet'], sources: ['chainlist'] }
      ],
      byChainId: {
        1: { chainId: 1, name: 'Ethereum Mainnet', tags: ['L1'], sources: ['chains'], relations: [] },
        137: { chainId: 137, name: 'Polygon', tags: ['L2'], sources: ['chainlist'], relations: [{ kind: 'l2Of', chainId: 1 }] },
        11155111: { chainId: 11155111, name: 'Sepolia', tags: ['Testnet'], sources: ['chainlist'], relations: [] }
      }
    },
    theGraph: { status: 'loaded' },
    chainlist: { status: 'loaded' },
    chains: { status: 'loaded' },
    slip44: { 60: { symbol: 'ETH', name: 'Ether' }, 966: { symbol: 'MATIC', name: 'Polygon' } },
    l2beat: { source: 'live', fetchedAt: new Date().toISOString(), projects: [{ slug: 'arbitrum', chainId: 42161, displayName: 'Arbitrum One' }] },
    lastUpdated: new Date().toISOString()
  }));
  mocks.searchChains.mockImplementation((query) => {
    const lowerQuery = query.toLowerCase();
    if (lowerQuery.includes('eth') || query === '1') {
      return [{ chainId: 1, name: 'Ethereum Mainnet', tags: ['L1'] }];
    }
    return [];
  });
  mocks.getChainById.mockImplementation((id) => {
    if (id === 1) return { chainId: 1, name: 'Ethereum Mainnet', tags: ['L1'], sources: ['chains'] };
    return null;
  });
  mocks.getChainDetail.mockImplementation((id) => mocks.getChainById(id));
  mocks.getAllChains.mockReturnValue([
    { chainId: 1, name: 'Ethereum Mainnet', tags: ['L1'], family: 'Ethereum' },
    { chainId: 137, name: 'Polygon', tags: ['L2'], family: 'Polygon PoS' },
    { chainId: 11155111, name: 'Sepolia', tags: ['Testnet'] }
  ]);
  mocks.getAllRelations.mockReturnValue({
    '1': { '137': { parentName: 'Ethereum Mainnet', kind: 'l1Of', childName: 'Polygon', chainId: 137 } }
  });
  mocks.getRelationsById.mockImplementation((id) => {
    if (id === 137) return { chainId: 137, chainName: 'Polygon', relations: [{ kind: 'l2Of', chainId: 1 }] };
    return null;
  });
  mocks.traverseRelations.mockReturnValue(null);
  mocks.getEndpointsById.mockImplementation((id) => {
    if (id === 1) {
      return { chainId: 1, name: 'Ethereum Mainnet', rpc: ['https://eth.llamarpc.com'], firehose: [], substreams: [] };
    }
    return null;
  });
  mocks.getAllEndpoints.mockReturnValue([
    { chainId: 1, name: 'Ethereum Mainnet', rpc: ['https://eth.llamarpc.com'], firehose: [], substreams: [] }
  ]);
  mocks.validateChainData.mockReturnValue({
    totalErrors: 2,
    errorsByRule: {
      rule1_relation_conflicts: [{ rule: 1, chainId: 137, chainName: 'Polygon', message: 'Example validation error' }],
      rule2_network_type_claims_conflict: [],
      rule3_name_testnet_mismatch: [{ rule: 3, chainId: 11155111, chainName: 'Sepolia', message: 'Name contains testnet keyword' }],
      rule4_test_network_no_relation: [],
      rule5_status_conflicts: [],
      rule6_deprecated_not_upstream: []
    },
    summary: { rule1: 1, rule2: 0, rule3: 1, rule4: 0, rule5: 0, rule6: 0 },
    allErrors: [
      { rule: 1, chainId: 137, chainName: 'Polygon', message: 'Example validation error' },
      { rule: 3, chainId: 11155111, chainName: 'Sepolia', message: 'Name contains testnet keyword' }
    ]
  });
  mocks.getRpcMonitoringResults.mockReturnValue({
    lastUpdated: new Date().toISOString(),
    totalEndpoints: 100,
    testedEndpoints: 50,
    workingEndpoints: 30,
    failedEndpoints: 20,
    results: [
      { chainId: 1, chainName: 'Ethereum Mainnet', url: 'https://eth.llamarpc.com', status: 'working', blockNumber: 12345678, latencyMs: 150, error: null }
    ]
  });
  mocks.getRpcMonitoringStatus.mockReturnValue({ isMonitoring: false, lastUpdated: new Date().toISOString() });
  mocks.getAllKeywords.mockReturnValue({
    totalKeywords: 13,
    keywords: {
      blockchainNames: ['Ethereum Mainnet', 'Polygon'],
      networkNames: ['eth', 'matic'],
      softwareClients: ['Geth'],
      currencySymbols: ['ETH', 'MATIC'],
      tags: ['L2', 'Testnet'],
      relationKinds: ['l2Of'],
      sources: ['chainlist', 'chains'],
      statuses: ['active'],
      generic: ['ethereum', 'geth']
    }
  });
  mocks.countChainsByTag.mockReturnValue({
    totalChains: 3,
    totalMainnets: 1,
    totalTestnets: 1,
    totalL2s: 1,
    totalBeacons: 0,
    byStatus: { active: 2, deprecated: 1 },
    activeChains: 2,
    deprecatedChains: 1
  });
}

installMockDefaults();

// Legacy test references: `dataService.X` still resolves to the same hoisted
// mock fn instance because dataService.js re-exports from the mocked src/
// modules. No code change needed in the test bodies below.

describe('API Endpoints', () => {
  let app;

  beforeAll(async () => {
    // Build the app without loading data (we're using mocks)
    app = await buildApp({ logger: false, loadDataOnStartup: false });
  });

  afterAll(async () => {
    await app.close();
  });

  describe('Startup Initialization', () => {
    it('should warm-start using initializeDataOnStartup and serve endpoints immediately', async () => {
      vi.mocked(dataService.initializeDataOnStartup).mockClear();
      vi.mocked(dataService.startRpcHealthCheck).mockClear();

      const startupApp = await buildApp({ logger: false, loadDataOnStartup: true });
      const response = await startupApp.inject({
        method: 'GET',
        url: '/health'
      });

      expect(response.statusCode).toBe(200);
      const payload = JSON.parse(response.payload);
      expect(payload).toHaveProperty('status', 'ok');
      expect(payload).toHaveProperty('dataLoaded');
      expect(payload).toHaveProperty('totalChains');
      expect(vi.mocked(dataService.initializeDataOnStartup)).toHaveBeenCalledTimes(1);
      expect(vi.mocked(dataService.startRpcHealthCheck)).toHaveBeenCalled();

      await startupApp.close();
    });
  });

  describe('GET /', () => {
    it('should return API information', async () => {
      const response = await app.inject({
        method: 'GET',
        url: '/'
      });

      expect(response.statusCode).toBe(200);
      const data = JSON.parse(response.payload);
      expect(data).toHaveProperty('name', 'Chains API');
      expect(data).toHaveProperty('version', PKG_VERSION);
      expect(data).toHaveProperty('description');
      expect(data).toHaveProperty('endpoints');
      expect(data).toHaveProperty('dataSources');
      expect(Array.isArray(data.dataSources)).toBe(true);
    });
  });

  describe('GET /health', () => {
    it('should return health status', async () => {
      const response = await app.inject({
        method: 'GET',
        url: '/health'
      });

      expect(response.statusCode).toBe(200);
      const data = JSON.parse(response.payload);
      expect(data).toHaveProperty('status', 'ok');
      expect(data).toHaveProperty('dataLoaded');
      expect(data).toHaveProperty('lastUpdated');
      expect(data).toHaveProperty('totalChains');
    });

    it('exposes per-source freshness and per-refresher status', async () => {
      const response = await app.inject({ method: 'GET', url: '/health' });
      const data = JSON.parse(response.payload);

      expect(data.sources).toBeDefined();
      for (const source of ['theGraph', 'chainlist', 'chains', 'slip44', 'l2beat']) {
        expect(data.sources[source]).toHaveProperty('loaded');
        expect(data.sources[source]).toHaveProperty('ageSeconds');
      }

      expect(data.refreshers).toBeDefined();
      expect(data.refreshers.rpc).toHaveProperty('isRunning');
      expect(data.refreshers.l2beat).toHaveProperty('lastRefreshAt');
      expect(data.refreshers.l2beat).toHaveProperty('intervalMs');
    });

    it('reports the running version so a deploy is identifiable from the API', async () => {
      const response = await app.inject({ method: 'GET', url: '/health' });
      expect(JSON.parse(response.payload).version).toBe(PKG_VERSION);
    });
  });

  describe('GET /ready', () => {
    it('is ready once the index is loaded', async () => {
      const response = await app.inject({ method: 'GET', url: '/ready' });
      expect(response.statusCode).toBe(200);
      const data = JSON.parse(response.payload);
      expect(data).toMatchObject({ status: 'ok', dataLoaded: true });
      expect(data).toHaveProperty('totalChains');
    });

    it('503s before the first load so a starting pod stays out of the Service', async () => {
      // /health would still be 200 here (liveness) — readiness is what must fail.
      mocks.getCachedData.mockReturnValueOnce({ indexed: null, lastUpdated: null });
      const response = await app.inject({ method: 'GET', url: '/ready' });
      expect(response.statusCode).toBe(503);
      expect(JSON.parse(response.payload)).toMatchObject({ status: 'starting', dataLoaded: false });
    });
  });

  describe('GET /refresher', () => {
    it('returns the unified refresher status block', async () => {
      const response = await app.inject({ method: 'GET', url: '/refresher' });
      expect(response.statusCode).toBe(200);
      const data = JSON.parse(response.payload);

      expect(data).toHaveProperty('tickIntervalMs');
      expect(data).toHaveProperty('isTickInFlight');
      expect(data).toHaveProperty('queueDepth');
      expect(data).toHaveProperty('sweep');
      expect(data.sweep).toHaveProperty('sweepNumber');
      expect(data).toHaveProperty('l2beat');
      expect(data).toHaveProperty('rpc');
    });
  });

  describe('Assistant (disabled in the default test env)', () => {
    it('GET /assistant reports disabled', async () => {
      const response = await app.inject({ method: 'GET', url: '/assistant' });
      expect(response.statusCode).toBe(200);
      expect(JSON.parse(response.payload)).toEqual({ enabled: false, model: null, reachable: null, timeoutMs: null });
    });

    it('POST /assistant/chat returns 503 when not configured', async () => {
      const response = await app.inject({
        method: 'POST',
        url: '/assistant/chat',
        payload: { messages: [{ role: 'user', content: 'hello' }] }
      });
      expect(response.statusCode).toBe(503);
      expect(JSON.parse(response.payload).error).toBe('Assistant not configured');
    });

    it('GET /health omits the assistant key when disabled', async () => {
      const response = await app.inject({ method: 'GET', url: '/health' });
      expect(JSON.parse(response.payload)).not.toHaveProperty('assistant');
    });
  });

  describe('GET /metrics', () => {
    it('returns Prometheus exposition format with text/plain content type', async () => {
      const response = await app.inject({ method: 'GET', url: '/metrics' });
      expect(response.statusCode).toBe(200);
      expect(response.headers['content-type']).toMatch(/text\/plain/);
      expect(response.body).toContain('# HELP chains_api_chains_total');
      expect(response.body).toContain('# TYPE chains_api_chains_total gauge');
    });

    it('includes a source-loaded gauge for each of the 5 sources', async () => {
      const response = await app.inject({ method: 'GET', url: '/metrics' });
      for (const source of ['theGraph', 'chainlist', 'chains', 'slip44', 'l2beat']) {
        expect(response.body).toContain(`chains_api_source_loaded{source="${source}"}`);
      }
    });
  });

  describe('GET /stats', () => {
    it('reports the lifecycle breakdown (active/deprecated/byStatus)', async () => {
      const response = await app.inject({ method: 'GET', url: '/stats' });
      expect(response.statusCode).toBe(200);
      const data = JSON.parse(response.payload);
      expect(data.totalChains).toBe(3);
      expect(data.activeChains).toBe(2);
      expect(data.deprecatedChains).toBe(1);
      expect(data.byStatus).toEqual({ active: 2, deprecated: 1 });
    });
  });

  describe('GET /chains', () => {
    it('should return all chains', async () => {
      const response = await app.inject({
        method: 'GET',
        url: '/chains'
      });

      expect(response.statusCode).toBe(200);
      const data = JSON.parse(response.payload);
      expect(data).toHaveProperty('count');
      expect(data).toHaveProperty('chains');
      expect(Array.isArray(data.chains)).toBe(true);
      expect(data.count).toBe(data.chains.length);
      expect(data.count).toBe(3);
    });

    it('filters chains by a case-insensitive family substring', async () => {
      const response = await app.inject({ method: 'GET', url: '/chains?family=POLYGON%20p' });
      expect(response.statusCode).toBe(200);
      const data = JSON.parse(response.payload);
      expect(data.chains.map(c => c.chainId)).toEqual([137]);
    });

    it('rejects an overlong family', async () => {
      expect((await app.inject({ method: 'GET', url: `/chains?family=${'x'.repeat(101)}` })).statusCode).toBe(400);
    });

    it('should filter chains by L2 tag', async () => {
      const response = await app.inject({
        method: 'GET',
        url: '/chains?tag=L2'
      });

      expect(response.statusCode).toBe(200);
      const data = JSON.parse(response.payload);
      expect(data).toHaveProperty('chains');
      expect(data.count).toBe(1);

      // All returned chains should have the L2 tag
      data.chains.forEach(chain => {
        expect(chain.tags).toContain('L2');
      });
    });

    it('should filter chains by Testnet tag', async () => {
      const response = await app.inject({
        method: 'GET',
        url: '/chains?tag=Testnet'
      });

      expect(response.statusCode).toBe(200);
      const data = JSON.parse(response.payload);
      expect(data.count).toBe(1);
      expect(data.chains[0].tags).toContain('Testnet');
    });

    it('should return 400 for invalid tag', async () => {
      const response = await app.inject({
        method: 'GET',
        url: '/chains?tag=InvalidTag'
      });

      expect(response.statusCode).toBe(400);
      const data = JSON.parse(response.payload);
      expect(data).toHaveProperty('error');
      expect(data.error).toContain('Invalid tag');
    });

    it('should return 400 for unknown query parameters (schema additionalProperties)', async () => {
      const response = await app.inject({
        method: 'GET',
        url: '/chains?tags=L2'  // typo: should be ?tag=
      });

      expect(response.statusCode).toBe(400);
      const data = JSON.parse(response.payload);
      expect(data.error).toContain('Unknown query parameter');
      expect(data.error).toContain('tags');
    });
  });

  describe('GET /chains/:id', () => {
    it('should return chain by ID', async () => {
      const response = await app.inject({
        method: 'GET',
        url: '/chains/1'
      });

      expect(response.statusCode).toBe(200);
      const data = JSON.parse(response.payload);
      expect(data).toHaveProperty('chainId', 1);
      expect(data).toHaveProperty('name', 'Ethereum Mainnet');
    });

    it('serves the research block from getChainDetail', async () => {
      mocks.getChainDetail.mockImplementationOnce((id) => ({ ...mocks.getChainById(id), research: { family: 'Ethereum' } }));
      const data = JSON.parse((await app.inject({ method: 'GET', url: '/chains/1' })).payload);
      expect(data.research).toEqual({ family: 'Ethereum' });
      expect(mocks.getChainDetail).toHaveBeenCalledWith(1);
    });

    it('should return 404 for non-existent chain', async () => {
      const response = await app.inject({
        method: 'GET',
        url: '/chains/999999'
      });

      expect(response.statusCode).toBe(404);
      const data = JSON.parse(response.payload);
      expect(data).toHaveProperty('error', 'Chain not found');
    });

    it('should return 400 for invalid chain ID', async () => {
      const response = await app.inject({
        method: 'GET',
        url: '/chains/invalid'
      });

      expect(response.statusCode).toBe(400);
      const data = JSON.parse(response.payload);
      expect(data).toHaveProperty('error', 'Invalid chain ID');
    });

    it('should reject partially numeric chain IDs', async () => {
      const response = await app.inject({
        method: 'GET',
        url: '/chains/1abc'
      });

      expect(response.statusCode).toBe(400);
      const data = JSON.parse(response.payload);
      expect(data).toHaveProperty('error', 'Invalid chain ID');
    });
  });

  describe('GET /search', () => {
    it('should search chains by query', async () => {
      const response = await app.inject({
        method: 'GET',
        url: '/search?q=ethereum'
      });

      expect(response.statusCode).toBe(200);
      const data = JSON.parse(response.payload);
      expect(data).toHaveProperty('query', 'ethereum');
      expect(data).toHaveProperty('count');
      expect(data).toHaveProperty('results');
      expect(Array.isArray(data.results)).toBe(true);
    });

    it('should return 400 when query parameter is missing', async () => {
      const response = await app.inject({
        method: 'GET',
        url: '/search'
      });

      expect(response.statusCode).toBe(400);
      const data = JSON.parse(response.payload);
      expect(data).toHaveProperty('error');
      expect(data.error).toContain('required');
    });

    it('should return empty results for non-existent chain', async () => {
      const response = await app.inject({
        method: 'GET',
        url: '/search?q=nonexistentchain'
      });

      expect(response.statusCode).toBe(200);
      const data = JSON.parse(response.payload);
      expect(data.count).toBe(0);
      expect(data.results.length).toBe(0);
    });

    it('should return 400 for query that is too long', async () => {
      const longQuery = 'a'.repeat(201);
      const response = await app.inject({
        method: 'GET',
        url: `/search?q=${longQuery}`
      });

      expect(response.statusCode).toBe(400);
      const data = JSON.parse(response.payload);
      expect(data).toHaveProperty('error');
      expect(data.error).toContain('Query too long');
    });
  });

  describe('GET /relations', () => {
    it('should return all relations', async () => {
      const response = await app.inject({
        method: 'GET',
        url: '/relations'
      });

      expect(response.statusCode).toBe(200);
      const data = JSON.parse(response.payload);
      expect(typeof data).toBe('object');
    });
  });

  describe('GET /relations/:id', () => {
    it('should return relations for a chain', async () => {
      const response = await app.inject({
        method: 'GET',
        url: '/relations/137'
      });

      expect(response.statusCode).toBe(200);
      const data = JSON.parse(response.payload);
      expect(data).toHaveProperty('chainId', 137);
      expect(data).toHaveProperty('chainName', 'Polygon');
      expect(data).toHaveProperty('relations');
      expect(Array.isArray(data.relations)).toBe(true);
    });

    it('should return 404 for chain without relations', async () => {
      const response = await app.inject({
        method: 'GET',
        url: '/relations/999999'
      });

      expect(response.statusCode).toBe(404);
      const data = JSON.parse(response.payload);
      expect(data).toHaveProperty('error', 'Chain not found');
    });

    it('should return 400 for invalid chain ID', async () => {
      const response = await app.inject({
        method: 'GET',
        url: '/relations/invalid'
      });

      expect(response.statusCode).toBe(400);
      const data = JSON.parse(response.payload);
      expect(data).toHaveProperty('error', 'Invalid chain ID');
    });

    it('should reject partially numeric graph depth values', async () => {
      const response = await app.inject({
        method: 'GET',
        url: '/relations/1/graph?depth=2xyz'
      });

      expect(response.statusCode).toBe(400);
      const data = JSON.parse(response.payload);
      expect(data).toHaveProperty('error', 'Invalid depth. Must be between 1 and 5');
    });
  });

  describe('GET /endpoints', () => {
    it('should return all endpoints', async () => {
      const response = await app.inject({
        method: 'GET',
        url: '/endpoints'
      });

      expect(response.statusCode).toBe(200);
      const data = JSON.parse(response.payload);
      expect(data).toHaveProperty('count');
      expect(data).toHaveProperty('endpoints');
      expect(Array.isArray(data.endpoints)).toBe(true);
      expect(data.count).toBe(data.endpoints.length);
    });
  });

  describe('GET /endpoints/:id', () => {
    it('should return endpoints for a chain', async () => {
      const response = await app.inject({
        method: 'GET',
        url: '/endpoints/1'
      });

      expect(response.statusCode).toBe(200);
      const data = JSON.parse(response.payload);
      expect(data).toHaveProperty('chainId', 1);
      expect(data).toHaveProperty('name');
      expect(data).toHaveProperty('rpc');
      expect(data).toHaveProperty('firehose');
      expect(data).toHaveProperty('substreams');
      expect(Array.isArray(data.rpc)).toBe(true);
    });

    it('should return 404 for non-existent chain', async () => {
      const response = await app.inject({
        method: 'GET',
        url: '/endpoints/999999'
      });

      expect(response.statusCode).toBe(404);
      const data = JSON.parse(response.payload);
      expect(data).toHaveProperty('error', 'Chain not found');
    });

    it('should return 400 for invalid chain ID', async () => {
      const response = await app.inject({
        method: 'GET',
        url: '/endpoints/invalid'
      });

      expect(response.statusCode).toBe(400);
      const data = JSON.parse(response.payload);
      expect(data).toHaveProperty('error', 'Invalid chain ID');
    });
  });

  describe('GET /sources', () => {
    it('should return data sources status', async () => {
      const response = await app.inject({
        method: 'GET',
        url: '/sources'
      });

      expect(response.statusCode).toBe(200);
      const data = JSON.parse(response.payload);
      expect(data).toHaveProperty('lastUpdated');
      expect(data).toHaveProperty('sources');
      expect(data.sources).toHaveProperty('theGraph');
      expect(data.sources).toHaveProperty('chainlist');
      expect(data.sources).toHaveProperty('chains');
      expect(data.sources).toHaveProperty('slip44');
    });
  });

  describe('GET /export', () => {
    beforeEach(() => {
      // /export stats the cache file to derive its ETag before reading it.
      vi.mocked(fsPromises.stat).mockResolvedValue({ mtimeMs: 1750000000000, size: 4096 });
    });

    it('should return cached snapshot export when file exists', async () => {
      const mockExport = {
        schemaVersion: 1,
        writtenAt: '2026-02-23T00:00:00.000Z',
        data: {
          indexed: { all: [{ chainId: 1 }], byChainId: { 1: { chainId: 1 } }, byName: {} },
          lastUpdated: '2026-02-23T00:00:00.000Z'
        }
      };

      vi.mocked(fsPromises.readFile).mockResolvedValueOnce(JSON.stringify(mockExport));

      const response = await app.inject({
        method: 'GET',
        url: '/export'
      });

      expect(response.statusCode).toBe(200);
      expect(response.headers['content-disposition']).toContain('attachment; filename=');
      const data = JSON.parse(response.payload);
      expect(data).toHaveProperty('schemaVersion', 1);
      expect(data).toHaveProperty('data');
    });

    it('should return 404 when export file does not exist', async () => {
      vi.mocked(fsPromises.readFile).mockRejectedValueOnce(Object.assign(new Error('missing'), { code: 'ENOENT' }));

      const response = await app.inject({
        method: 'GET',
        url: '/export'
      });

      expect(response.statusCode).toBe(404);
      const data = JSON.parse(response.payload);
      expect(data).toHaveProperty('error', 'Export file not found');
    });

    it('should return 500 when export file contains invalid JSON', async () => {
      vi.mocked(fsPromises.readFile).mockResolvedValueOnce('{invalid-json');

      const response = await app.inject({
        method: 'GET',
        url: '/export'
      });

      expect(response.statusCode).toBe(500);
      const data = JSON.parse(response.payload);
      expect(data).toHaveProperty('error', 'Export file is not valid JSON');
    });

    it('should serve an ETag and answer a matching If-None-Match with 304', async () => {
      vi.mocked(fsPromises.readFile).mockResolvedValue('{"schemaVersion":1}');

      const first = await app.inject({ method: 'GET', url: '/export' });
      expect(first.statusCode).toBe(200);
      const etag = first.headers.etag;
      expect(etag).toMatch(/^".+"$/);
      expect(first.headers['cache-control']).toContain('max-age=60');

      // Same mtime+size → same ETag → 304 without a body.
      const second = await app.inject({
        method: 'GET',
        url: '/export',
        headers: { 'if-none-match': etag }
      });
      expect(second.statusCode).toBe(304);
      expect(second.payload).toBe('');
    });
  });

  describe('GET /slip44', () => {
    it('should return all SLIP-0044 coin types', async () => {
      const response = await app.inject({
        method: 'GET',
        url: '/slip44'
      });

      expect(response.statusCode).toBe(200);
      const data = JSON.parse(response.payload);
      expect(data).toHaveProperty('count');
      expect(data).toHaveProperty('coinTypes');
      expect(typeof data.coinTypes).toBe('object');
      expect(data.count).toBeGreaterThan(0);
    });

    it('should return 503 when SLIP-0044 data is not loaded', async () => {
      const { getCachedData } = await import('../../dataService.js');
      const originalImpl = getCachedData.getMockImplementation();

      // Temporarily mock getCachedData to return null slip44
      getCachedData.mockImplementationOnce(() => ({
        indexed: { all: [], byChainId: {} },
        theGraph: {},
        chainlist: {},
        chains: {},
        slip44: null,
        lastUpdated: new Date().toISOString()
      }));

      const response = await app.inject({
        method: 'GET',
        url: '/slip44'
      });

      expect(response.statusCode).toBe(503);
      const data = JSON.parse(response.payload);
      expect(data).toHaveProperty('error', 'SLIP-0044 data not loaded');

      // Restore original implementation
      getCachedData.mockImplementation(originalImpl);
    });
  });

  describe('GET /slip44/:coinType', () => {
    it('should return specific SLIP-0044 coin type', async () => {
      const response = await app.inject({
        method: 'GET',
        url: '/slip44/60'
      });

      expect(response.statusCode).toBe(200);
      const data = JSON.parse(response.payload);
      expect(data).toHaveProperty('symbol');
      expect(data).toHaveProperty('name');
    });

    it('should return 404 for non-existent coin type', async () => {
      const response = await app.inject({
        method: 'GET',
        url: '/slip44/999999'
      });

      expect(response.statusCode).toBe(404);
      const data = JSON.parse(response.payload);
      expect(data).toHaveProperty('error', 'Coin type not found');
    });

    it('should return 400 for invalid coin type', async () => {
      const response = await app.inject({
        method: 'GET',
        url: '/slip44/invalid'
      });

      expect(response.statusCode).toBe(400);
      const data = JSON.parse(response.payload);
      expect(data).toHaveProperty('error', 'Invalid coin type');
    });
  });

  describe('POST /reload', () => {
    it('should reload data from sources', async () => {
      const response = await app.inject({
        method: 'POST',
        url: '/reload'
      });

      expect(response.statusCode).toBe(200);
      const data = JSON.parse(response.payload);
      expect(data).toHaveProperty('status', 'success');
      expect(data).toHaveProperty('lastUpdated');
      expect(data).toHaveProperty('totalChains');
    });

    it('should return 500 on reload error', async () => {
      const { loadData } = await import('../../dataService.js');
      loadData.mockRejectedValueOnce(new Error('Failed to load data'));

      const response = await app.inject({
        method: 'POST',
        url: '/reload'
      });

      expect(response.statusCode).toBe(500);
      const data = JSON.parse(response.payload);
      expect(data).toHaveProperty('error', 'Failed to reload data');
    });
  });

  describe('GET /rpc-monitor', () => {
    it('should return RPC monitoring results', async () => {
      const response = await app.inject({
        method: 'GET',
        url: '/rpc-monitor'
      });

      expect(response.statusCode).toBe(200);
      const data = JSON.parse(response.payload);
      expect(data).toHaveProperty('isMonitoring');
      expect(data).toHaveProperty('lastUpdated');
      expect(data).toHaveProperty('totalEndpoints');
      expect(data).toHaveProperty('testedEndpoints');
      expect(data).toHaveProperty('workingEndpoints');
      expect(data).toHaveProperty('results');
      expect(Array.isArray(data.results)).toBe(true);
    });
  });

  describe('GET /keywords', () => {
    it('should return extracted keyword data', async () => {
      const response = await app.inject({
        method: 'GET',
        url: '/keywords'
      });

      expect(response.statusCode).toBe(200);
      const data = JSON.parse(response.payload);
      expect(data).toHaveProperty('lastUpdated');
      expect(data).toHaveProperty('totalKeywords');
      expect(data).toHaveProperty('keywords');
      expect(data.keywords).toHaveProperty('blockchainNames');
      expect(data.keywords).toHaveProperty('networkNames');
      expect(data.keywords).toHaveProperty('softwareClients');
      expect(data.keywords).toHaveProperty('currencySymbols');
      expect(data.keywords).toHaveProperty('tags');
      expect(data.keywords).toHaveProperty('relationKinds');
      expect(data.keywords).toHaveProperty('sources');
      expect(data.keywords).toHaveProperty('statuses');
      expect(data.keywords).toHaveProperty('generic');
      expect(Array.isArray(data.keywords.blockchainNames)).toBe(true);
      expect(Array.isArray(data.keywords.softwareClients)).toBe(true);
    });
  });

  describe('GET /rpc-monitor/:id', () => {
    it('should return RPC monitoring results for a specific chain', async () => {
      const response = await app.inject({
        method: 'GET',
        url: '/rpc-monitor/1'
      });

      expect(response.statusCode).toBe(200);
      const data = JSON.parse(response.payload);
      expect(data).toHaveProperty('chainId', 1);
      expect(data).toHaveProperty('chainName');
      expect(data).toHaveProperty('totalEndpoints');
      expect(data).toHaveProperty('workingEndpoints');
      expect(data).toHaveProperty('lastUpdated');
      expect(data).toHaveProperty('endpoints');
      expect(Array.isArray(data.endpoints)).toBe(true);
    });

    it('should return 400 for invalid chain ID', async () => {
      const response = await app.inject({
        method: 'GET',
        url: '/rpc-monitor/invalid'
      });

      expect(response.statusCode).toBe(400);
      const data = JSON.parse(response.payload);
      expect(data).toHaveProperty('error', 'Invalid chain ID');
    });

    it('should return 404 when no results found', async () => {
      const response = await app.inject({
        method: 'GET',
        url: '/rpc-monitor/999999'
      });

      expect(response.statusCode).toBe(404);
      const data = JSON.parse(response.payload);
      expect(data).toHaveProperty('error', 'No monitoring results found for this chain');
    });
  });

  describe('GET /validate', () => {
    // The report is cached per data load; each test sets its own.
    beforeEach(() => clearValidationReport());

    it('should return validation results for chain data', async () => {
      const response = await app.inject({
        method: 'GET',
        url: '/validate'
      });

      expect(response.statusCode).toBe(200);
      const data = JSON.parse(response.payload);
      expect(data).toHaveProperty('totalErrors');
      expect(data).toHaveProperty('errorsByRule');
      expect(data).toHaveProperty('summary');
      expect(data).toHaveProperty('allErrors');
      expect(typeof data.totalErrors).toBe('number');
      expect(Array.isArray(data.allErrors)).toBe(true);
    });

    it('returns one chain\'s findings with ?chainId', async () => {
      mocks.validateChainData.mockReturnValueOnce({
        totalErrors: 3,
        errorsByRule: {
          rule1_relation_conflicts: [{ rule: 1, chainId: 1, message: 'a' }, { rule: 1, chainId: 10, message: 'b' }],
          rule21_rpc_serves_other_chain: [{ rule: 21, chainId: 10, message: 'c' }]
        },
        summary: {},
        allErrors: [{ rule: 1, chainId: 1, message: 'a' }, { rule: 1, chainId: 10, message: 'b' }, { rule: 21, chainId: 10, message: 'c' }]
      });
      const response = await app.inject({ method: 'GET', url: '/validate?chainId=1' });
      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({
        chainId: 1,
        totalErrors: 1,
        bySeverity: { error: 1, notice: 0 },
        errorsByRule: { rule1_relation_conflicts: [{ rule: 1, chainId: 1, message: 'a' }] },
        allErrors: [{ rule: 1, chainId: 1, message: 'a' }]
      });
      expect((await app.inject({ method: 'GET', url: '/validate?chainId=x' })).statusCode).toBe(400);
    });

    it('should have proper error structure with all rule categories', async () => {
      const response = await app.inject({
        method: 'GET',
        url: '/validate'
      });

      expect(response.statusCode).toBe(200);
      const data = JSON.parse(response.payload);

      // Check all rule categories exist
      expect(data.errorsByRule).toHaveProperty('rule1_relation_conflicts');
      expect(data.errorsByRule).toHaveProperty('rule2_network_type_claims_conflict');
      expect(data.errorsByRule).toHaveProperty('rule3_name_testnet_mismatch');
      expect(data.errorsByRule).toHaveProperty('rule4_test_network_no_relation');
      expect(data.errorsByRule).toHaveProperty('rule5_status_conflicts');
      expect(data.errorsByRule).toHaveProperty('rule6_deprecated_not_upstream');

      // Check all arrays
      expect(Array.isArray(data.errorsByRule.rule1_relation_conflicts)).toBe(true);
      expect(Array.isArray(data.errorsByRule.rule2_network_type_claims_conflict)).toBe(true);
      expect(Array.isArray(data.errorsByRule.rule3_name_testnet_mismatch)).toBe(true);
      expect(Array.isArray(data.errorsByRule.rule4_test_network_no_relation)).toBe(true);
      expect(Array.isArray(data.errorsByRule.rule5_status_conflicts)).toBe(true);
      expect(Array.isArray(data.errorsByRule.rule6_deprecated_not_upstream)).toBe(true);
    });

    it('should have summary with counts for each rule', async () => {
      const response = await app.inject({
        method: 'GET',
        url: '/validate'
      });

      expect(response.statusCode).toBe(200);
      const data = JSON.parse(response.payload);

      expect(data.summary).toHaveProperty('rule1');
      expect(data.summary).toHaveProperty('rule2');
      expect(data.summary).toHaveProperty('rule3');
      expect(data.summary).toHaveProperty('rule4');
      expect(data.summary).toHaveProperty('rule5');
      expect(data.summary).toHaveProperty('rule6');

      // All should be numbers
      Object.values(data.summary).forEach(count => {
        expect(typeof count).toBe('number');
      });
    });

    it('GET /validate/summary gives the counts alone, the same ones /validate reports', async () => {
      mocks.validateChainData.mockReturnValueOnce({
        totalErrors: 4,
        bySeverity: { error: 3, notice: 1 },
        errorsByRule: { rule1_relation_conflicts: [{ rule: 1, chainId: 1, message: 'a' }] },
        summary: { rule1: 1, rule12: 3 },
        allErrors: [{ rule: 1, chainId: 1, message: 'a' }]
      });
      const response = await app.inject({ method: 'GET', url: '/validate/summary' });
      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({ totalErrors: 4, bySeverity: { error: 3, notice: 1 }, summary: { rule1: 1, rule12: 3 } });
      // A phone reads this on every visit: it must stay a fraction of the full report.
      expect(response.payload.length).toBeLessThan(2000);
    });

    it('GET /validate/incidents has no refresh variant: ?refresh=true is an unknown parameter', async () => {
      const response = await app.inject({ method: 'GET', url: '/validate/incidents?refresh=true', headers: { 'x-diagnostics-token': 's3cret' } });
      expect(response.statusCode).toBe(400);
      expect(response.json()).toEqual({ error: 'Unknown query parameter: "refresh"' });
    });

    it('GET /validate/summary answers 503 while no data is loaded', async () => {
      mocks.validateChainData.mockReturnValueOnce({ error: 'Data not loaded. Please reload data sources first.' });
      const response = await app.inject({ method: 'GET', url: '/validate/summary' });
      expect(response.statusCode).toBe(503);
      expect(response.json()).toHaveProperty('error');
    });

    it('should match totalErrors with allErrors length', async () => {
      const response = await app.inject({
        method: 'GET',
        url: '/validate'
      });

      expect(response.statusCode).toBe(200);
      const data = JSON.parse(response.payload);
      expect(data.totalErrors).toBe(data.allErrors.length);
    });

    it('should return 503 when data is not loaded', async () => {
      const { validateChainData } = await import('../../dataService.js');
      const originalImpl = validateChainData.getMockImplementation();

      // Mock validateChainData to return error
      validateChainData.mockImplementationOnce(() => ({
        error: 'Data not loaded. Please reload data sources first.',
        errors: []
      }));

      const response = await app.inject({
        method: 'GET',
        url: '/validate'
      });

      expect(response.statusCode).toBe(503);
      const data = JSON.parse(response.payload);
      expect(data).toHaveProperty('error');
      expect(data.error).toContain('Data not loaded');

      // Restore original implementation
      validateChainData.mockImplementation(originalImpl);
    });

    it('should have valid error objects with required fields', async () => {
      const response = await app.inject({
        method: 'GET',
        url: '/validate'
      });

      expect(response.statusCode).toBe(200);
      const data = JSON.parse(response.payload);

      // Check each error has required fields
      data.allErrors.forEach(error => {
        expect(error).toHaveProperty('rule');
        expect(error).toHaveProperty('chainId');
        expect(error).toHaveProperty('chainName');
        expect(error).toHaveProperty('message');
        expect(typeof error.rule).toBe('number');
        expect(typeof error.chainId).toBe('number');
        expect(typeof error.chainName).toBe('string');
        expect(typeof error.message).toBe('string');
      });
    });
  });
});

// The operator's routes on a port of their own (ADMIN_PORT): src/http/adminApp.js serves them,
// and the public app is built without them.
describe('Admin port', () => {
  const OPERATOR = [['POST', '/reload'], ['GET', '/export'], ['GET', '/metrics']];
  const SNAPSHOT = JSON.stringify({ schemaVersion: 1, data: { indexed: { all: [] } } });

  beforeEach(() => {
    vi.mocked(fsPromises.stat).mockResolvedValue({ mtimeMs: 1750000000000, size: 4096 });
    vi.mocked(fsPromises.readFile).mockResolvedValue(SNAPSHOT);
    mocks.loadData.mockReset();
    mocks.loadData.mockResolvedValue(undefined);
  });

  describe('the public app, with an admin port', () => {
    let split;
    beforeAll(async () => { split = await buildApp({ logger: false, loadDataOnStartup: false, adminSplit: true }); });
    afterAll(async () => { await split.close(); });

    it('does not have the operator\'s routes, whatever the caller sends', async () => {
      for (const [method, url] of OPERATOR) {
        for (const headers of [{}, { 'x-admin-token': 's3cret' }]) {
          expect((await split.inject({ method, url, headers })).statusCode).toBe(404);
        }
      }
      expect(mocks.loadData).not.toHaveBeenCalled();
    });

    // SERVICE-CONTRACT §5: one error shape, the 404 of a path that is not served included.
    it('answers 404 for them in the service\'s own error shape, without the query string', async () => {
      const res = await split.inject({ method: 'POST', url: '/reload?token=s3cret' });
      expect(res.statusCode).toBe(404);
      expect(res.json()).toEqual({ error: 'Not found', message: 'Route POST:/reload not found' });
      expect((await split.inject({ method: 'GET', url: '/no-such-path' })).json()).toEqual({ error: 'Not found', message: 'Route GET:/no-such-path not found' });
    });

    it('does not list them at /', async () => {
      const { endpoints } = (await split.inject({ method: 'GET', url: '/' })).json();
      for (const [, path] of OPERATOR) expect(endpoints).not.toHaveProperty(path);
      expect(endpoints).toHaveProperty('/chains');
    });

    // Each listener's document describes that listener: a path this port answers 404 for is
    // not offered by its /openapi.json or /docs either.
    it('does not describe them in its API document', async () => {
      const { paths } = (await split.inject({ method: 'GET', url: '/openapi.json' })).json();
      for (const [, path] of OPERATOR) expect(paths).not.toHaveProperty(path);
      expect(paths).toHaveProperty('/chains');
      expect(paths).toHaveProperty('/validate/summary');
    });

    it('still serves what a visitor and the probes read', async () => {
      for (const url of ['/health', '/ready', '/stats', '/validate/summary', '/assistant', '/openapi.json']) {
        expect((await split.inject({ method: 'GET', url })).statusCode, url).not.toBe(404);
      }
    });
  });

  describe('the public app, without one', () => {
    it('has them as before, and lists them at /', async () => {
      // The default: no ADMIN_PORT in the test environment.
      const app = await buildApp({ logger: false, loadDataOnStartup: false });
      for (const [method, url] of OPERATOR) {
        expect((await app.inject({ method, url })).statusCode, url).toBe(200);
      }
      const { endpoints } = (await app.inject({ method: 'GET', url: '/' })).json();
      for (const [, path] of OPERATOR) expect(endpoints).toHaveProperty(path);
      await app.close();
    });

    it('rejects an unknown query parameter on them with 400', async () => {
      const app = await buildApp({ logger: false, loadDataOnStartup: false });
      expect((await app.inject({ method: 'POST', url: '/reload?refrsh=true' })).statusCode).toBe(400);
      expect(mocks.loadData).not.toHaveBeenCalled();
      for (const url of ['/metrics?foo=1', '/export?x=1']) {
        expect((await app.inject({ method: 'GET', url })).statusCode, url).toBe(400);
      }
      await app.close();
    });

    it('describes them in its API document, each saying where it is served', async () => {
      const app = await buildApp({ logger: false, loadDataOnStartup: false });
      const { paths } = (await app.inject({ method: 'GET', url: '/openapi.json' })).json();
      for (const [method, path] of OPERATOR) {
        expect(paths[path][method.toLowerCase()].description, path).toMatch(/admin port only when ADMIN_PORT is set/);
      }
      await app.close();
    });

    it('asks for the token on /reload once one is configured', async () => {
      const guarded = Fastify({ logger: false });
      await guarded.register(reloadRoute, { token: 's3cret' });
      expect((await guarded.inject({ method: 'POST', url: '/reload' })).statusCode).toBe(401);
      expect(mocks.loadData).not.toHaveBeenCalled();
      expect((await guarded.inject({ method: 'POST', url: '/reload', headers: { 'x-admin-token': 's3cret' } })).statusCode).toBe(200);
      await guarded.close();
    });
  });

  describe('the admin app', () => {
    it('serves /metrics and /export without a token', async () => {
      const admin = await buildAdminApp({ logger: false, adminToken: '' });
      const metrics = await admin.inject({ method: 'GET', url: '/metrics' });
      expect(metrics.statusCode).toBe(200);
      expect(metrics.headers['content-type']).toMatch(/text\/plain/);
      expect(metrics.body).toContain('# TYPE chains_api_chains_total gauge');

      const snapshot = await admin.inject({ method: 'GET', url: '/export' });
      expect(snapshot.statusCode).toBe(200);
      expect(snapshot.json()).toHaveProperty('schemaVersion', 1);
      await admin.close();
    });

    it('is closed for /reload until a token is configured: 404, even with a token sent', async () => {
      const admin = await buildAdminApp({ logger: false, adminToken: '' });
      for (const headers of [{}, { 'x-admin-token': 'anything' }]) {
        expect((await admin.inject({ method: 'POST', url: '/reload', headers })).statusCode).toBe(404);
      }
      expect(mocks.loadData).not.toHaveBeenCalled();
      expect((await admin.inject({ method: 'GET', url: '/' })).json().endpoints['/reload']).toMatch(/off until ADMIN_TOKEN/);
      await admin.close();
    });

    it('rejects a missing or wrong token with 401, including one of another length', async () => {
      const admin = await buildAdminApp({ logger: false, adminToken: 's3cret' });
      for (const headers of [{}, { 'x-admin-token': 'wrong!' }, { 'x-admin-token': 'x' }, { 'x-admin-token': 's3cret-and-more' }]) {
        expect((await admin.inject({ method: 'POST', url: '/reload', headers })).statusCode).toBe(401);
      }
      expect(mocks.loadData).not.toHaveBeenCalled();
      await admin.close();
    });

    it('does not take the token from the query string, which would be logged', async () => {
      const admin = await buildAdminApp({ logger: false, adminToken: 's3cret' });
      const res = await admin.inject({ method: 'POST', url: '/reload?token=s3cret' });
      expect(res.statusCode).toBe(400);
      expect(res.json()).toEqual({ error: 'Unknown query parameter: "token"' });
      expect(mocks.loadData).not.toHaveBeenCalled();
      await admin.close();
    });

    // SERVICE-CONTRACT §6, as on the public port: a typo must not pass for the plain request.
    it('rejects an unknown query parameter with 400, even with the right token', async () => {
      const admin = await buildAdminApp({ logger: false, adminToken: 's3cret' });
      const reload = await admin.inject({ method: 'POST', url: '/reload?refrsh=true', headers: { 'x-admin-token': 's3cret' } });
      expect(reload.statusCode).toBe(400);
      expect(reload.json()).toEqual({ error: 'Unknown query parameter: "refrsh"' });
      expect(mocks.loadData).not.toHaveBeenCalled();
      for (const url of ['/metrics?foo=1', '/export?x=1', '/?x=1']) {
        expect((await admin.inject({ method: 'GET', url })).statusCode, url).toBe(400);
      }
      await admin.close();
    });

    it('reloads with the right token in the x-admin-token header', async () => {
      const admin = await buildAdminApp({ logger: false, adminToken: 's3cret' });
      const res = await admin.inject({ method: 'POST', url: '/reload', headers: { 'x-admin-token': 's3cret' } });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toHaveProperty('status', 'success');
      expect(mocks.loadData).toHaveBeenCalledTimes(1);
      await admin.close();
    });

    it('answers 500 without detail when the reload fails', async () => {
      mocks.loadData.mockRejectedValueOnce(new Error('upstream said: secret-path'));
      const admin = await buildAdminApp({ logger: false, adminToken: 's3cret' });
      const res = await admin.inject({ method: 'POST', url: '/reload', headers: { 'x-admin-token': 's3cret' } });
      expect(res.statusCode).toBe(500);
      expect(res.json()).toEqual({ error: 'Failed to reload data' });
      await admin.close();
    });

    it('audits and counts a reload and an export, under its own audit name, and not a scrape', async () => {
      const { logger } = await import('../../src/util/logger.js');
      const info = vi.spyOn(logger, 'info').mockImplementation(() => {});
      const admin = await buildAdminApp({ logger: false, adminToken: 's3cret' });
      await admin.inject({ method: 'POST', url: '/reload', headers: { 'x-admin-token': 's3cret' } });
      await admin.inject({ method: 'POST', url: '/reload' });
      await admin.inject({ method: 'GET', url: '/export' });
      await admin.inject({ method: 'GET', url: '/metrics' });

      const lines = info.mock.calls.filter(([, msg]) => msg === 'admin access').map(([fields]) => fields);
      expect(lines.map(l => [l.audit, l.method, l.route, l.status])).toEqual([
        ['admin', 'POST', '/reload', 200],
        ['admin', 'POST', '/reload', 401],
        ['admin', 'GET', '/export', 200]
      ]);
      // The token is a header: nothing of it is in a line.
      expect(JSON.stringify(info.mock.calls)).not.toContain('s3cret');
      info.mockRestore();

      const metrics = (await admin.inject({ method: 'GET', url: '/metrics' })).body;
      expect(metrics).toMatch(/chains_api_http_requests_total\{[^}]*route="\/reload"[^}]*\} \d+/);
      expect(metrics).toMatch(/chains_api_http_requests_total\{[^}]*route="\/export"[^}]*\} \d+/);
      expect(metrics).not.toMatch(/chains_api_http_requests_total\{[^}]*route="\/metrics"/);
      await admin.close();
    });

    it('has none of the visitor surface', async () => {
      const admin = await buildAdminApp({ logger: false, adminToken: 's3cret' });
      for (const url of ['/chains', '/health', '/ui/', '/docs', '/assistant', '/validate']) {
        const res = await admin.inject({ method: 'GET', url });
        expect(res.statusCode, url).toBe(404);
        expect(res.json(), url).toEqual({ error: 'Not found', message: `Route GET:${url} not found` });
      }
      await admin.close();
    });
  });

  describe('startAdminApp', () => {
    it('starts nothing without a port', async () => {
      expect(await startAdminApp({ port: 0, logger: false })).toBeNull();
      expect(adminPortEnabled(0)).toBe(false);
      expect(adminPortEnabled(3002)).toBe(true);
    });

    it('refuses a port that is not one, never taking it for "none"', async () => {
      for (const port of [-1, 70000, Number.NaN]) {
        await expect(startAdminApp({ port, logger: false })).rejects.toThrow(RangeError);
      }
    });

    it('listens on the port given, and a taken port stops the start', async () => {
      const first = await startAdminApp({ port: 39417, host: '127.0.0.1', logger: false, adminToken: '' });
      try {
        const res = await fetch('http://127.0.0.1:39417/');
        expect((await res.json()).name).toBe('Chains API (admin)');
        await expect(startAdminApp({ port: 39417, host: '127.0.0.1', logger: false })).rejects.toThrow(/EADDRINUSE/);
      } finally {
        await first.close();
      }
    });
  });
});
