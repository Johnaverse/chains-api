import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';

// Mock dataService before importing. getChainDetail delegates to getChainById so tests
// that stub a chain through getChainById also cover get_chain_by_id.
const mockGetChainById = vi.hoisted(() => vi.fn(() => null));
vi.mock('../../dataService.js', () => ({
  getCachedData: vi.fn(() => ({
    theGraph: { networks: [] },
    chainlist: [],
    chains: [],
    slip44: {
      0: { coinType: 0, symbol: 'BTC', coin: 'Bitcoin' },
      60: { coinType: 60, symbol: 'ETH', coin: 'Ethereum' },
    },
    indexed: { all: [] },
    lastUpdated: '2024-01-01T00:00:00.000Z',
  })),
  searchChains: vi.fn(() => []),
  getChainById: mockGetChainById,
  getChainDetail: vi.fn((id) => mockGetChainById(id)),
  filterChainsByFamily: vi.fn((chains, family) => (family ? chains.filter((c) => c.family?.toLowerCase().includes(String(family).toLowerCase())) : chains)),
  getAllChains: vi.fn(() => []),
  getAllRelations: vi.fn(() => []),
  getRelationsById: vi.fn(() => null),
  getEndpointsById: vi.fn(() => null),
  getAllEndpoints: vi.fn(() => []),
  getAllKeywords: vi.fn(() => ({
    totalKeywords: 0,
    keywords: {
      blockchainNames: [],
      networkNames: [],
      softwareClients: [],
      currencySymbols: [],
      tags: [],
      relationKinds: [],
      sources: [],
      statuses: [],
      generic: [],
    },
  })),
  validateChainData: vi.fn(() => ({ totalErrors: 0, errorsByRule: {}, summary: {}, allErrors: [] })),
  traverseRelations: vi.fn(() => null),
  countChainsByTag: vi.fn((chains) => {
    let totalTestnets = 0;
    let totalL2s = 0;
    let totalBeacons = 0;
    let totalMainnets = 0;
    for (const chain of chains) {
      const tags = chain.tags || [];
      const isTestnet = tags.includes('Testnet');
      const isL2 = tags.includes('L2');
      const isBeacon = tags.includes('Beacon');
      if (isTestnet) totalTestnets += 1;
      if (isL2) totalL2s += 1;
      if (isBeacon) totalBeacons += 1;
      if (!isTestnet && !isL2 && !isBeacon) totalMainnets += 1;
    }
    const byStatus = {};
    for (const chain of chains) {
      const status = chain.status || 'unknown';
      byStatus[status] = (byStatus[status] || 0) + 1;
    }
    const deprecatedChains = byStatus.deprecated || 0;
    return {
      totalChains: chains.length, totalMainnets, totalTestnets, totalL2s, totalBeacons,
      byStatus, activeChains: chains.length - deprecatedChains, deprecatedChains
    };
  }),
  getRpcMonitoringResults: vi.fn(() => ({
    lastUpdated: '2024-01-01T00:00:00.000Z',
    totalEndpoints: 0,
    testedEndpoints: 0,
    workingEndpoints: 0,
    failedEndpoints: 0,
    results: [],
  })),
  getRpcMonitoringStatus: vi.fn(() => ({
    isMonitoring: false,
    lastUpdated: null,
  })),
}));

const mockGetNodeHardware = vi.hoisted(() => vi.fn(() => null));
const mockGetNetworkResearch = vi.hoisted(() => vi.fn(() => null));
vi.mock('../../src/sources/networkResearch.js', () => ({
  getNodeHardware: mockGetNodeHardware, getNetworkResearch: mockGetNetworkResearch,
  getSourceStatus: () => ({ status: 'unknown', software: null, basis: null, repositories: [], origin: null, checkedAt: null }),
  sourceStatusVersion: () => '0',
  SOURCE_STATUSES: ['open_source', 'open_stack', 'closed_source', 'unknown']
}));

vi.mock('../../src/services/l2beatRefresher.js', () => ({
  getL2BeatRefreshStatus: vi.fn(() => ({
    isRefreshing: false,
    lastRefreshAt: '2026-05-05T12:00:00.000Z',
    lastRefreshSource: 'live',
    lastRefreshError: null,
    lastRefreshProjectCount: 28,
    intervalMs: 300000,
  })),
}));

vi.mock('../../clientsView.js', () => ({
  getClientsByChain: vi.fn(() => null),
  summarizeChainClients: vi.fn(() => null),
}));

vi.mock('../../src/sources/statusPages.js', () => ({
  getAllStatusPages: vi.fn(() => [
    { id: 'base', name: 'Base', url: 'https://base-l2.statuspage.io/', chainIds: [8453, 84532] },
  ]),
  getAllCoinStatusPages: vi.fn(() => [
    { symbol: 'SOL', name: 'Solana', url: 'https://status.solana.com/' },
  ]),
  getStatusPageByChainId: vi.fn((chainId) =>
    chainId === 8453
      ? { chainId: 8453, statusPage: 'https://base-l2.statuspage.io/', project: { id: 'base', name: 'Base' } }
      : null
  ),
  getStatusPageBySymbol: vi.fn((symbol) =>
    typeof symbol === 'string' && symbol.toUpperCase() === 'SOL'
      ? { symbol: 'SOL', statusPage: 'https://status.solana.com/', name: 'Solana' }
      : null
  ),
}));

vi.mock('../../src/sources/liveIncidents.js', () => ({
  getLiveIncidents: vi.fn(async () => ({
    fetchedAt: '2026-07-06T00:00:00.000Z',
    count: 1,
    totalMatched: 1,
    incidents: [
      {
        title: 'RPC degraded',
        url: 'https://status.example/1',
        publishedAt: '2026-07-05T10:00:00.000Z',
        publishedMs: 1783072800000,
        statusPage: { id: 'base', name: 'Base', kind: 'chain' },
        isProvider: false,
        chains: [{ chainId: 8453, name: 'Base' }],
        affectedComponents: [],
      },
    ],
  })),
}));

vi.mock('../../src/sources/forumNews.js', () => ({
  getForumNews: vi.fn(async () => ({
    fetchedAt: '2026-07-06T00:00:00.000Z',
    count: 1,
    totalMatched: 1,
    news: [
      {
        title: 'Hash-chain RANDAO',
        url: 'https://ethereum-magicians.org/t/hash-chain-randao/28942',
        publishedAt: '2026-07-05T22:50:49.481Z',
        publishedMs: 1783118449481,
        summary: null,
        tags: ['postquantum'],
        forum: { id: 'ethereum', name: 'Ethereum Magicians', url: 'https://ethereum-magicians.org' },
        chains: [{ chainId: 1, name: 'Ethereum Mainnet' }],
      },
    ],
  })),
}));

vi.mock('../../priceService.js', () => ({
  getPricesForChains: vi.fn(async (chainIds) => {
    const map = new Map();
    for (const id of chainIds) map.set(id, null);
    return map;
  }),
  getPriceForChain: vi.fn(async () => null),
  getCoinGeckoId: vi.fn(() => null),
  clearPriceCache: vi.fn(),
}));

vi.mock('../../src/sources/pqcResearch.js', async (importOriginal) => ({
  ...(await importOriginal()),
  getPqcDiscussions: vi.fn(async () => ({ since: null, complete: true, totalPosts: 0, unattributed: 0, count: 0, chains: [] })),
}));

import * as dataService from '../../dataService.js';
import * as pqcResearch from '../../src/sources/pqcResearch.js';
import * as clientsView from '../../clientsView.js';
import * as priceService from '../../priceService.js';
import * as liveIncidents from '../../src/sources/liveIncidents.js';
import * as forumNews from '../../src/sources/forumNews.js';
import { getToolDefinitions, handleToolCall } from '../../mcp-tools.js';

describe('MCP Tools - Shared Module', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(dataService.getCachedData).mockReturnValue({
      theGraph: { networks: [] },
      chainlist: [],
      chains: [],
      slip44: {
        0: { coinType: 0, symbol: 'BTC', coin: 'Bitcoin' },
        60: { coinType: 60, symbol: 'ETH', coin: 'Ethereum' },
      },
      indexed: { all: [] },
      lastUpdated: '2024-01-01T00:00:00.000Z',
    });
    vi.mocked(dataService.searchChains).mockReturnValue([]);
    vi.mocked(dataService.getChainById).mockReturnValue(null);
    vi.mocked(dataService.getAllChains).mockReturnValue([]);
    vi.mocked(dataService.getAllRelations).mockReturnValue([]);
    vi.mocked(dataService.getRelationsById).mockReturnValue(null);
    vi.mocked(dataService.getEndpointsById).mockReturnValue(null);
    vi.mocked(dataService.getAllEndpoints).mockReturnValue([]);
    vi.mocked(dataService.getAllKeywords).mockReturnValue({
      totalKeywords: 0,
      keywords: {
        blockchainNames: [],
        networkNames: [],
        softwareClients: [],
        currencySymbols: [],
        tags: [],
        relationKinds: [],
        sources: [],
        statuses: [],
        generic: [],
      },
    });
    vi.mocked(dataService.validateChainData).mockReturnValue({
      totalErrors: 0, errorsByRule: {}, summary: {}, allErrors: [],
    });
    vi.mocked(dataService.getRpcMonitoringResults).mockReturnValue({
      lastUpdated: '2024-01-01T00:00:00.000Z',
      totalEndpoints: 0,
      testedEndpoints: 0,
      workingEndpoints: 0,
      results: [],
    });
    vi.mocked(dataService.getRpcMonitoringStatus).mockReturnValue({
      isMonitoring: false,
      lastUpdated: null,
    });
  });

  describe('getToolDefinitions', () => {
    it('should return an array of 36 tools', () => {
      const tools = getToolDefinitions();
      expect(Array.isArray(tools)).toBe(true);
      expect(tools.length).toBe(36);
    });

    it('should include all expected tool names', () => {
      const tools = getToolDefinitions();
      const names = tools.map(t => t.name);
      expect(names).toContain('get_chains');
      expect(names).toContain('get_chain_by_id');
      expect(names).toContain('search_chains');
      expect(names).toContain('get_endpoints');
      expect(names).toContain('get_relations');
      expect(names).toContain('get_slip44');
      expect(names).toContain('get_sources');
      expect(names).toContain('get_keywords');
      expect(names).toContain('validate_chains');
      expect(names).toContain('get_stats');
      expect(names).toContain('traverse_relations');
      expect(names).toContain('get_rpc_monitor');
      expect(names).toContain('get_rpc_monitor_by_id');
      expect(names).toContain('get_clients');
      expect(names).toContain('get_live_incidents');
      expect(names).toContain('get_forum_news');
      expect(names).toContain('get_client_releases');
      expect(names).toContain('get_network_clients');
    });

    it('should require chainId for traverse_relations', () => {
      const tools = getToolDefinitions();
      const tool = tools.find(t => t.name === 'traverse_relations');
      expect(tool.inputSchema.required).toContain('chainId');
    });

    it('should have proper schema structure for each tool', () => {
      const tools = getToolDefinitions();
      for (const tool of tools) {
        expect(tool).toHaveProperty('name');
        expect(tool).toHaveProperty('description');
        expect(tool).toHaveProperty('inputSchema');
        expect(tool.inputSchema.type).toBe('object');
        expect(tool.inputSchema).toHaveProperty('properties');
      }
    });

    it('should require chainId for get_chain_by_id', () => {
      const tools = getToolDefinitions();
      const tool = tools.find(t => t.name === 'get_chain_by_id');
      expect(tool.inputSchema.required).toContain('chainId');
    });

    it('should require query for search_chains', () => {
      const tools = getToolDefinitions();
      const tool = tools.find(t => t.name === 'search_chains');
      expect(tool.inputSchema.required).toContain('query');
    });

    it('should require chainId for get_rpc_monitor_by_id', () => {
      const tools = getToolDefinitions();
      const tool = tools.find(t => t.name === 'get_rpc_monitor_by_id');
      expect(tool.inputSchema.required).toContain('chainId');
    });
  });

  describe('handleToolCall - get_chains', () => {
    it('should return all chains without filter', async () => {
      vi.mocked(dataService.getAllChains).mockReturnValue([
        { chainId: 1, name: 'Ethereum', tags: [] },
        { chainId: 137, name: 'Polygon', tags: ['L2'] },
      ]);

      const result = await handleToolCall('get_chains', {});
      const data = JSON.parse(result.content[0].text);
      expect(data.count).toBe(2);
      expect(data.totalMatched).toBe(2);
      expect(data.truncated).toBe(false);
      expect(data.chains.length).toBe(2);
      expect(result.isError).toBeUndefined();
    });

    it('caps the returned list but reports the full total via totalMatched', async () => {
      const many = Array.from({ length: 130 }, (_, i) => ({ chainId: i + 1, name: `Chain ${i + 1}`, tags: [] }));
      vi.mocked(dataService.getAllChains).mockReturnValue(many);

      const result = await handleToolCall('get_chains', { limit: 20 });
      const data = JSON.parse(result.content[0].text);
      expect(data.totalMatched).toBe(130);
      expect(data.count).toBe(20);
      expect(data.chains.length).toBe(20);
      expect(data.truncated).toBe(true);
    });

    it('applies the default cap (50) when no limit is given', async () => {
      const many = Array.from({ length: 130 }, (_, i) => ({ chainId: i + 1, name: `Chain ${i + 1}`, tags: [] }));
      vi.mocked(dataService.getAllChains).mockReturnValue(many);

      const result = await handleToolCall('get_chains', {});
      const data = JSON.parse(result.content[0].text);
      expect(data.count).toBe(50);
      expect(data.totalMatched).toBe(130);
    });

    it('filters by a case-insensitive family substring', async () => {
      vi.mocked(dataService.getAllChains).mockReturnValue([
        { chainId: 8453, name: 'Base', tags: [], family: 'OP Stack-derived' },
        { chainId: 7777777, name: 'Zora', tags: [], family: 'OP Stack / Zora' },
        { chainId: 1, name: 'Ethereum', tags: [], family: 'Ethereum' },
        { chainId: 2, name: 'No family', tags: [] },
      ]);
      const data = JSON.parse((await handleToolCall('get_chains', { family: 'op STACK' })).content[0].text);
      expect(data.chains.map(c => c.chainId)).toEqual([8453, 7777777]);
    });

    it('get_chain_by_id returns the research block from getChainDetail', async () => {
      vi.mocked(dataService.getChainDetail).mockReturnValueOnce({ chainId: 8453, name: 'Base', research: { family: 'OP Stack-derived' } });
      const data = JSON.parse((await handleToolCall('get_chain_by_id', { chainId: 8453 })).content[0].text);
      expect(data.research).toEqual({ family: 'OP Stack-derived' });
    });

    it('filters by lifecycle status', async () => {
      vi.mocked(dataService.getAllChains).mockReturnValue([
        { chainId: 1, name: 'Ethereum', tags: [], status: 'active' },
        { chainId: 5, name: 'Goerli', tags: ['Testnet'], status: 'deprecated' },
        { chainId: 11155111, name: 'Sepolia', tags: ['Testnet'], status: 'active' },
      ]);

      const result = await handleToolCall('get_chains', { status: 'deprecated' });
      const data = JSON.parse(result.content[0].text);
      expect(data.totalMatched).toBe(1);
      expect(data.chains.map((c) => c.chainId)).toEqual([5]);
    });

    it('should filter chains by tag', async () => {
      vi.mocked(dataService.getAllChains).mockReturnValue([
        { chainId: 1, name: 'Ethereum', tags: [] },
        { chainId: 137, name: 'Polygon', tags: ['L2'] },
        { chainId: 10, name: 'Optimism', tags: ['L2'] },
      ]);

      const result = await handleToolCall('get_chains', { tag: 'L2' });
      const data = JSON.parse(result.content[0].text);
      expect(data.count).toBe(2);
      expect(data.chains.every(c => c.tags.includes('L2'))).toBe(true);
    });

    it('should return empty array when no chains match tag', async () => {
      vi.mocked(dataService.getAllChains).mockReturnValue([
        { chainId: 1, name: 'Ethereum', tags: [] },
      ]);

      const result = await handleToolCall('get_chains', { tag: 'Beacon' });
      const data = JSON.parse(result.content[0].text);
      expect(data.count).toBe(0);
      expect(data.chains).toEqual([]);
    });

    it('should include price field on each chain', async () => {
      vi.mocked(dataService.getAllChains).mockReturnValue([
        { chainId: 1, name: 'Ethereum', tags: [] },
      ]);
      vi.mocked(priceService.getPricesForChains).mockResolvedValue(
        new Map([[1, { usd: 2000.5, updatedAt: '2026-05-01T00:00:00.000Z' }]])
      );
      const result = await handleToolCall('get_chains', {});
      const data = JSON.parse(result.content[0].text);
      expect(data.chains[0]).toHaveProperty('price');
      expect(data.chains[0].price).toEqual({ usd: 2000.5, updatedAt: '2026-05-01T00:00:00.000Z' });
    });

    it('should set price: null for unknown chains', async () => {
      vi.mocked(dataService.getAllChains).mockReturnValue([
        { chainId: 99999, name: 'Unknown Chain', tags: [] },
      ]);
      vi.mocked(priceService.getPricesForChains).mockResolvedValue(
        new Map([[99999, null]])
      );
      const result = await handleToolCall('get_chains', {});
      const data = JSON.parse(result.content[0].text);
      expect(data.chains[0].price).toBeNull();
    });
  });

  describe('handleToolCall - get_chain_by_id', () => {
    it('should return chain by valid ID', async () => {
      vi.mocked(dataService.getChainById).mockReturnValue({
        chainId: 1, name: 'Ethereum', nativeCurrency: { symbol: 'ETH' },
      });

      const result = await handleToolCall('get_chain_by_id', { chainId: 1 });
      expect(result.isError).toBeUndefined();
      const data = JSON.parse(result.content[0].text);
      expect(data.chainId).toBe(1);
      expect(data.name).toBe('Ethereum');
    });

    it('should return error for invalid chain ID type', async () => {
      const result = await handleToolCall('get_chain_by_id', { chainId: 'invalid' });
      expect(result.isError).toBe(true);
      const data = JSON.parse(result.content[0].text);
      expect(data.error).toBe('Invalid chain ID');
    });

    it('should return error for NaN chain ID', async () => {
      const result = await handleToolCall('get_chain_by_id', { chainId: NaN });
      expect(result.isError).toBe(true);
      const data = JSON.parse(result.content[0].text);
      expect(data.error).toBe('Invalid chain ID');
    });

    it('should return error for non-existent chain', async () => {
      vi.mocked(dataService.getChainById).mockReturnValue(null);
      const result = await handleToolCall('get_chain_by_id', { chainId: 999999 });
      expect(result.isError).toBe(true);
      const data = JSON.parse(result.content[0].text);
      expect(data.error).toBe('Chain not found');
    });

    it('should include price when CoinGecko returns data', async () => {
      vi.mocked(dataService.getChainById).mockReturnValue({
        chainId: 1, name: 'Ethereum', nativeCurrency: { symbol: 'ETH' },
      });
      vi.mocked(priceService.getPriceForChain).mockResolvedValue({
        usd: 2000.5, updatedAt: '2026-05-01T00:00:00.000Z',
      });
      const result = await handleToolCall('get_chain_by_id', { chainId: 1 });
      expect(result.isError).toBeUndefined();
      const data = JSON.parse(result.content[0].text);
      expect(data.price).toEqual({ usd: 2000.5, updatedAt: '2026-05-01T00:00:00.000Z' });
    });

    it('should set price: null when CoinGecko fetch fails', async () => {
      vi.mocked(dataService.getChainById).mockReturnValue({
        chainId: 1, name: 'Ethereum', nativeCurrency: { symbol: 'ETH' },
      });
      vi.mocked(priceService.getPriceForChain).mockResolvedValue(null);
      const result = await handleToolCall('get_chain_by_id', { chainId: 1 });
      expect(result.isError).toBeUndefined();
      const data = JSON.parse(result.content[0].text);
      expect(data.price).toBeNull();
    });
  });

  describe('handleToolCall - search_chains', () => {
    it('should return search results', async () => {
      vi.mocked(dataService.searchChains).mockReturnValue([
        { chainId: 1, name: 'Ethereum' },
        { chainId: 5, name: 'Ethereum Goerli' },
      ]);

      const result = await handleToolCall('search_chains', { query: 'ethereum' });
      expect(result.isError).toBeUndefined();
      const data = JSON.parse(result.content[0].text);
      expect(data.query).toBe('ethereum');
      expect(data.count).toBe(2);
      expect(data.results.length).toBe(2);
    });

    it('should return error when query is missing', async () => {
      const result = await handleToolCall('search_chains', {});
      expect(result.isError).toBe(true);
      const data = JSON.parse(result.content[0].text);
      expect(data.error).toBe('Query is required');
    });

    it('should return error when query is empty string', async () => {
      const result = await handleToolCall('search_chains', { query: '' });
      expect(result.isError).toBe(true);
      const data = JSON.parse(result.content[0].text);
      expect(data.error).toBe('Query is required');
    });
  });

  describe('handleToolCall - get_endpoints', () => {
    it('should return all endpoints when chainId is not provided', async () => {
      vi.mocked(dataService.getAllEndpoints).mockReturnValue([
        { chainId: 1, rpc: ['https://eth.rpc'] },
        { chainId: 137, rpc: ['https://polygon.rpc'] },
      ]);

      const result = await handleToolCall('get_endpoints', {});
      expect(result.isError).toBeUndefined();
      const data = JSON.parse(result.content[0].text);
      expect(data.count).toBe(2);
      expect(data.endpoints.length).toBe(2);
    });

    it('should return endpoints for specific chain', async () => {
      vi.mocked(dataService.getEndpointsById).mockReturnValue({
        chainId: 1, rpc: ['https://eth.rpc'],
      });

      const result = await handleToolCall('get_endpoints', { chainId: 1 });
      expect(result.isError).toBeUndefined();
      const data = JSON.parse(result.content[0].text);
      expect(data.chainId).toBe(1);
    });

    it('should return error for invalid chain ID', async () => {
      const result = await handleToolCall('get_endpoints', { chainId: 'invalid' });
      expect(result.isError).toBe(true);
      const data = JSON.parse(result.content[0].text);
      expect(data.error).toBe('Invalid chain ID');
    });

    it('should return error when chain not found', async () => {
      vi.mocked(dataService.getEndpointsById).mockReturnValue(null);
      const result = await handleToolCall('get_endpoints', { chainId: 999999 });
      expect(result.isError).toBe(true);
      const data = JSON.parse(result.content[0].text);
      expect(data.error).toBe('Chain not found');
    });
  });

  describe('handleToolCall - get_relations', () => {
    it('should return all relations when chainId is not provided', async () => {
      vi.mocked(dataService.getAllRelations).mockReturnValue([
        { chainId: 1, relations: [] },
        { chainId: 5, relations: [{ type: 'testnet', chainId: 1 }] },
      ]);

      const result = await handleToolCall('get_relations', {});
      expect(result.isError).toBeUndefined();
      const data = JSON.parse(result.content[0].text);
      expect(Array.isArray(data)).toBe(true);
      expect(data.length).toBe(2);
    });

    it('should return relations for specific chain', async () => {
      vi.mocked(dataService.getRelationsById).mockReturnValue({
        chainId: 1, relations: [{ kind: 'mainnetOf', chainId: 5 }],
      });

      const result = await handleToolCall('get_relations', { chainId: 1 });
      expect(result.isError).toBeUndefined();
      const data = JSON.parse(result.content[0].text);
      expect(data.chainId).toBe(1);
    });

    it('should return error for invalid chain ID', async () => {
      const result = await handleToolCall('get_relations', { chainId: 'invalid' });
      expect(result.isError).toBe(true);
      const data = JSON.parse(result.content[0].text);
      expect(data.error).toBe('Invalid chain ID');
    });

    it('should return error when chain not found', async () => {
      vi.mocked(dataService.getRelationsById).mockReturnValue(null);
      const result = await handleToolCall('get_relations', { chainId: 999999 });
      expect(result.isError).toBe(true);
      const data = JSON.parse(result.content[0].text);
      expect(data.error).toBe('Chain not found');
    });
  });

  describe('handleToolCall - get_slip44', () => {
    it('should return all coin types', async () => {
      const result = await handleToolCall('get_slip44', {});
      expect(result.isError).toBeUndefined();
      const data = JSON.parse(result.content[0].text);
      expect(data.count).toBe(2);
      expect(data.coinTypes['60'].symbol).toBe('ETH');
    });

    it('should return specific coin type', async () => {
      const result = await handleToolCall('get_slip44', { coinType: 60 });
      expect(result.isError).toBeUndefined();
      const data = JSON.parse(result.content[0].text);
      expect(data.symbol).toBe('ETH');
    });

    it('should return error for invalid coin type', async () => {
      const result = await handleToolCall('get_slip44', { coinType: 'invalid' });
      expect(result.isError).toBe(true);
      const data = JSON.parse(result.content[0].text);
      expect(data.error).toBe('Invalid coin type');
    });

    it('should return error for NaN coin type', async () => {
      const result = await handleToolCall('get_slip44', { coinType: NaN });
      expect(result.isError).toBe(true);
      const data = JSON.parse(result.content[0].text);
      expect(data.error).toBe('Invalid coin type');
    });

    it('should return error for non-existent coin type', async () => {
      const result = await handleToolCall('get_slip44', { coinType: 99999 });
      expect(result.isError).toBe(true);
      const data = JSON.parse(result.content[0].text);
      expect(data.error).toBe('Coin type not found');
    });

    it('should return error when slip44 data not loaded', async () => {
      vi.mocked(dataService.getCachedData).mockReturnValue({
        theGraph: null, chainlist: null, chains: null, slip44: null,
        indexed: null, lastUpdated: null,
      });
      const result = await handleToolCall('get_slip44', {});
      expect(result.isError).toBe(true);
      const data = JSON.parse(result.content[0].text);
      expect(data.error).toBe('SLIP-0044 data not loaded');
    });
  });

  describe('handleToolCall - get_sources', () => {
    it('should return source status when all loaded', async () => {
      const result = await handleToolCall('get_sources', {});
      expect(result.isError).toBeUndefined();
      const data = JSON.parse(result.content[0].text);
      expect(data).toHaveProperty('lastUpdated');
      expect(data).toHaveProperty('sources');
      expect(data.sources.theGraph).toBe('loaded');
      expect(data.sources.chainlist).toBe('loaded');
      expect(data.sources.chains).toBe('loaded');
      expect(data.sources.slip44).toBe('loaded');
    });

    it('should show not loaded for missing sources', async () => {
      vi.mocked(dataService.getCachedData).mockReturnValue({
        theGraph: null, chainlist: null, chains: null, slip44: null,
        indexed: null, lastUpdated: null,
      });

      const result = await handleToolCall('get_sources', {});
      const data = JSON.parse(result.content[0].text);
      expect(data.sources.theGraph).toBe('not loaded');
      expect(data.sources.chainlist).toBe('not loaded');
      expect(data.sources.chains).toBe('not loaded');
      expect(data.sources.slip44).toBe('not loaded');
    });
  });

  describe('handleToolCall - get_keywords', () => {
    it('should return extracted keyword data', async () => {
      vi.mocked(dataService.getCachedData).mockReturnValue({
        theGraph: {},
        chainlist: [],
        chains: [],
        slip44: {},
        indexed: { all: [] },
        lastUpdated: '2024-01-01T00:00:00.000Z',
      });
      vi.mocked(dataService.getAllKeywords).mockReturnValue({
        totalKeywords: 3,
        keywords: {
          blockchainNames: ['Ethereum'],
          networkNames: ['mainnet'],
          softwareClients: ['Geth'],
          currencySymbols: [],
          tags: [],
          relationKinds: [],
          sources: [],
          statuses: [],
          generic: [],
        },
      });

      const result = await handleToolCall('get_keywords', {});
      expect(result.isError).toBeUndefined();
      const data = JSON.parse(result.content[0].text);
      expect(data.lastUpdated).toBe('2024-01-01T00:00:00.000Z');
      expect(data.totalKeywords).toBe(3);
      expect(data.keywords.softwareClients).toContain('Geth');
    });
  });

  describe('handleToolCall - validate_chains', () => {
    it('should return validation results on success', async () => {
      vi.mocked(dataService.validateChainData).mockReturnValue({
        totalErrors: 2,
        errorsByRule: { rule1: [{ chainId: 1 }], rule2: [{ chainId: 2 }] },
        summary: { rule1: 1, rule2: 1 },
        allErrors: [{ chainId: 1 }, { chainId: 2 }],
      });

      const result = await handleToolCall('validate_chains', {});
      expect(result.isError).toBeUndefined();
      const data = JSON.parse(result.content[0].text);
      expect(data.totalErrors).toBe(2);
    });

    it('returns one chain\'s findings with chainId', async () => {
      vi.mocked(dataService.validateChainData).mockReturnValue({
        totalErrors: 2,
        errorsByRule: { rule1: [{ chainId: 1 }], rule2: [{ chainId: 2 }] },
        summary: {},
        allErrors: [{ chainId: 1 }, { chainId: 2 }],
      });
      const data = JSON.parse((await handleToolCall('validate_chains', { chainId: 1 })).content[0].text);
      expect(data).toEqual({ chainId: 1, totalErrors: 1, bySeverity: { error: 1, notice: 0 }, errorsByRule: { rule1: [{ chainId: 1 }] }, allErrors: [{ chainId: 1 }] });
      expect((await handleToolCall('validate_chains', { chainId: 'x' })).isError).toBe(true);
    });

    it('should return error when data not loaded', async () => {
      vi.mocked(dataService.validateChainData).mockReturnValue({
        error: 'Data not loaded. Please reload data sources first.',
        errors: [],
      });

      const result = await handleToolCall('validate_chains', {});
      expect(result.isError).toBe(true);
      const data = JSON.parse(result.content[0].text);
      expect(data.error).toContain('Data not loaded');
    });
  });

  describe('handleToolCall - get_rpc_monitor', () => {
    it('should return combined monitoring results and status', async () => {
      vi.mocked(dataService.getRpcMonitoringResults).mockReturnValue({
        lastUpdated: '2024-01-01T00:00:00.000Z',
        totalEndpoints: 100,
        testedEndpoints: 50,
        workingEndpoints: 45,
        results: [
          { chainId: 1, chainName: 'Ethereum', url: 'https://eth.rpc', status: 'working' },
          { chainId: 137, chainName: 'Polygon', url: 'https://polygon.rpc', status: 'working' },
        ],
      });
      vi.mocked(dataService.getRpcMonitoringStatus).mockReturnValue({
        isMonitoring: true,
        lastUpdated: '2024-01-01T00:00:00.000Z',
      });

      const result = await handleToolCall('get_rpc_monitor', {});
      expect(result.isError).toBeUndefined();
      const text = result.content[0].text;
      expect(text).toContain('Running');
      expect(text).toContain('100');
      expect(text).toContain('45');
      expect(text).toContain('per-chain endpoint details');
      expect(text).not.toContain('https://eth.rpc');
      expect(text).not.toContain('https://polygon.rpc');
    });
  });

  describe('handleToolCall - get_rpc_monitor_by_id', () => {
    it('should return monitoring results for specific chain', async () => {
      vi.mocked(dataService.getRpcMonitoringResults).mockReturnValue({
        lastUpdated: '2024-01-01T00:00:00.000Z',
        totalEndpoints: 10,
        testedEndpoints: 5,
        workingEndpoints: 3,
        results: [
          { chainId: 1, chainName: 'Ethereum', url: 'https://eth.rpc', status: 'working' },
          { chainId: 1, chainName: 'Ethereum', url: 'https://eth2.rpc', status: 'failed' },
          { chainId: 137, chainName: 'Polygon', url: 'https://polygon.rpc', status: 'working' },
        ],
      });

      const result = await handleToolCall('get_rpc_monitor_by_id', { chainId: 1 });
      expect(result.isError).toBeUndefined();
      const text = result.content[0].text;
      expect(text).toContain('Ethereum');
      expect(text).toContain('chain 1');
      expect(text).toContain('1 / 2');
      expect(text).toContain('https://eth.rpc');
      expect(text).toContain('https://eth2.rpc');
    });

    it('should return error for invalid chain ID', async () => {
      const result = await handleToolCall('get_rpc_monitor_by_id', { chainId: 'invalid' });
      expect(result.isError).toBe(true);
      const data = JSON.parse(result.content[0].text);
      expect(data.error).toBe('Invalid chain ID');
    });

    it('should return error for NaN chain ID', async () => {
      const result = await handleToolCall('get_rpc_monitor_by_id', { chainId: NaN });
      expect(result.isError).toBe(true);
    });

    it('reports UNKNOWN (never "down") when the chain has no results yet', async () => {
      // Mid-sweep state: other chains tested, this one not reached yet — the
      // exact state after a deploy that once made the assistant declare a
      // healthy chain unhealthy.
      vi.mocked(dataService.getRpcMonitoringResults).mockReturnValue({
        lastUpdated: '2024-01-01T00:00:00.000Z', totalEndpoints: 737, testedEndpoints: 737,
        workingEndpoints: 314, results: [{ chainId: 1, chainName: 'Ethereum', url: 'https://eth.rpc', status: 'working' }],
      });
      vi.mocked(dataService.getEndpointsById).mockReturnValue({ chainId: 8453, name: 'Base', rpc: ['https://mainnet.base.org', 'https://developer-access-mainnet.base.org'] });

      const result = await handleToolCall('get_rpc_monitor_by_id', { chainId: 8453 });
      expect(result.isError).toBeUndefined();
      const text = result.content[0].text;
      expect(text).toContain('UNKNOWN');
      expect(text).toContain('does NOT mean the endpoints are down');
      expect(text).toContain('2 RPC endpoint(s)');
      expect(text).not.toMatch(/No working RPC endpoints/);
    });

    it('reports UNKNOWN when monitoring has produced no results at all', async () => {
      vi.mocked(dataService.getRpcMonitoringResults).mockReturnValue({
        lastUpdated: null, totalEndpoints: 0, testedEndpoints: 0,
        workingEndpoints: 0, results: [],
      });
      vi.mocked(dataService.getEndpointsById).mockReturnValue(null);

      const result = await handleToolCall('get_rpc_monitor_by_id', { chainId: 999 });
      expect(result.isError).toBeUndefined();
      expect(result.content[0].text).toContain('UNKNOWN');
    });
  });

  describe('handleToolCall - get_stats', () => {
    it('should return aggregate stats', async () => {
      vi.mocked(dataService.getAllChains).mockReturnValue([
        { chainId: 1, name: 'Ethereum', tags: [], status: 'active' },
        { chainId: 5, name: 'Goerli', tags: ['Testnet'], status: 'deprecated' },
        { chainId: 137, name: 'Polygon', tags: ['L2'], status: 'active' },
        { chainId: 100, name: 'Gnosis Beacon', tags: ['Beacon'], status: 'active' },
      ]);
      vi.mocked(dataService.getRpcMonitoringResults).mockReturnValue({
        lastUpdated: '2024-01-01T00:00:00.000Z',
        totalEndpoints: 100,
        testedEndpoints: 50,
        workingEndpoints: 40,
        failedEndpoints: 10,
        results: [],
      });

      const result = await handleToolCall('get_stats', {});
      expect(result.isError).toBeUndefined();
      const data = JSON.parse(result.content[0].text);
      expect(data.totalChains).toBe(4);
      expect(data.totalTestnets).toBe(1);
      expect(data.totalL2s).toBe(1);
      expect(data.totalBeacons).toBe(1);
      expect(data.totalMainnets).toBe(1);
      expect(data.activeChains).toBe(3);
      expect(data.deprecatedChains).toBe(1);
      expect(data.byStatus).toEqual({ active: 3, deprecated: 1 });
      expect(data.rpc.working).toBe(40);
      expect(data.rpc.failed).toBe(10);
      expect(data.rpc.healthPercent).toBe(80);
    });

    it('leaves endpoints a provider is throttling us on out of healthPercent', async () => {
      vi.mocked(dataService.getAllChains).mockReturnValue([]);
      vi.mocked(dataService.getRpcMonitoringResults).mockReturnValue({
        lastUpdated: null,
        totalEndpoints: 100,
        testedEndpoints: 100,
        workingEndpoints: 30,
        failedEndpoints: 30,
        rateLimitedEndpoints: 40,
        results: [],
      });

      const data = JSON.parse((await handleToolCall('get_stats', {})).content[0].text);
      expect(data.rpc).toMatchObject({ working: 30, failed: 30, rateLimited: 40, healthPercent: 50 });
    });

    it('should return null healthPercent when no endpoints tested', async () => {
      vi.mocked(dataService.getAllChains).mockReturnValue([]);
      vi.mocked(dataService.getRpcMonitoringResults).mockReturnValue({
        lastUpdated: null,
        totalEndpoints: 0,
        testedEndpoints: 0,
        workingEndpoints: 0,
        failedEndpoints: 0,
        results: [],
      });

      const result = await handleToolCall('get_stats', {});
      const data = JSON.parse(result.content[0].text);
      expect(data.rpc.healthPercent).toBeNull();
    });
  });

  describe('handleToolCall - traverse_relations', () => {
    it('should return traversal result for valid chain', async () => {
      vi.mocked(dataService.traverseRelations).mockReturnValue({
        startChainId: 1,
        startChainName: 'Ethereum',
        maxDepth: 2,
        totalNodes: 3,
        totalEdges: 2,
        nodes: [
          { chainId: 1, name: 'Ethereum', tags: [], depth: 0 },
          { chainId: 5, name: 'Goerli', tags: ['Testnet'], depth: 1 },
          { chainId: 10, name: 'Optimism', tags: ['L2'], depth: 1 },
        ],
        edges: [
          { from: 1, to: 5, kind: 'mainnetOf', source: 'theGraph' },
          { from: 1, to: 10, kind: 'parentOf', source: 'theGraph' },
        ],
      });

      const result = await handleToolCall('traverse_relations', { chainId: 1 });
      expect(result.isError).toBeUndefined();
      const data = JSON.parse(result.content[0].text);
      expect(data.startChainId).toBe(1);
      expect(data.totalNodes).toBe(3);
      expect(data.totalEdges).toBe(2);
      expect(data.nodes.length).toBe(3);
    });

    it('should return error for invalid chain ID', async () => {
      const result = await handleToolCall('traverse_relations', { chainId: 'invalid' });
      expect(result.isError).toBe(true);
      const data = JSON.parse(result.content[0].text);
      expect(data.error).toBe('Invalid chain ID');
    });

    it('should return error for NaN chain ID', async () => {
      const result = await handleToolCall('traverse_relations', { chainId: NaN });
      expect(result.isError).toBe(true);
    });

    it('should return error when chain not found', async () => {
      vi.mocked(dataService.traverseRelations).mockReturnValue(null);
      const result = await handleToolCall('traverse_relations', { chainId: 999999 });
      expect(result.isError).toBe(true);
      const data = JSON.parse(result.content[0].text);
      expect(data.error).toBe('Chain not found');
    });

    it('should use default depth of 2', async () => {
      vi.mocked(dataService.traverseRelations).mockReturnValue({
        startChainId: 1, startChainName: 'Ethereum', maxDepth: 2,
        totalNodes: 1, totalEdges: 0, nodes: [], edges: [],
      });

      await handleToolCall('traverse_relations', { chainId: 1 });
      expect(dataService.traverseRelations).toHaveBeenCalledWith(1, 2);
    });

    it('should accept custom depth', async () => {
      vi.mocked(dataService.traverseRelations).mockReturnValue({
        startChainId: 1, startChainName: 'Ethereum', maxDepth: 4,
        totalNodes: 1, totalEdges: 0, nodes: [], edges: [],
      });

      await handleToolCall('traverse_relations', { chainId: 1, depth: 4 });
      expect(dataService.traverseRelations).toHaveBeenCalledWith(1, 4);
    });

    it('should reject depth below 1', async () => {
      const result = await handleToolCall('traverse_relations', { chainId: 1, depth: 0 });
      expect(result.isError).toBe(true);
      const data = JSON.parse(result.content[0].text);
      expect(data.error).toBe('Invalid depth. Must be between 1 and 5');
    });

    it('should reject depth above 5', async () => {
      const result = await handleToolCall('traverse_relations', { chainId: 1, depth: 6 });
      expect(result.isError).toBe(true);
      const data = JSON.parse(result.content[0].text);
      expect(data.error).toBe('Invalid depth. Must be between 1 and 5');
    });
  });

  describe('get_clients', () => {
    it('returns aggregated clients across all chains when chainId omitted', async () => {
      vi.mocked(clientsView.getClientsByChain).mockImplementation((chainId) => {
        if (chainId === undefined) {
          return [
            {
              chainId: 1,
              chainName: 'Ethereum',
              totalNodes: 2,
              unknownNodes: 0,
              clients: [{ name: 'geth', repo: 'ethereum/go-ethereum', nodeCount: 2, versions: [], known: true }]
            }
          ];
        }
        return null;
      });

      const result = await handleToolCall('get_clients', {});
      expect(result.isError).toBeUndefined();
      const data = JSON.parse(result.content[0].text);
      expect(data.count).toBe(1);
      expect(data.chains[0].chainId).toBe(1);
    });

    it('returns summary for a specific chain', async () => {
      vi.mocked(clientsView.getClientsByChain).mockReturnValue({
        chainId: 1,
        chainName: 'Ethereum',
        totalNodes: 1,
        unknownNodes: 0,
        clients: [{ name: 'geth', repo: 'ethereum/go-ethereum', nodeCount: 1, versions: [], known: true }]
      });

      const result = await handleToolCall('get_clients', { chainId: 1 });
      const data = JSON.parse(result.content[0].text);
      expect(data.chainId).toBe(1);
      expect(data.clients[0].name).toBe('geth');
    });

    it('returns error for invalid chain ID', async () => {
      const result = await handleToolCall('get_clients', { chainId: 'not-a-number' });
      expect(result.isError).toBe(true);
      const data = JSON.parse(result.content[0].text);
      expect(data.error).toBe('Invalid chain ID');
    });

    it('returns error when no client data exists for chain', async () => {
      vi.mocked(clientsView.getClientsByChain).mockReturnValue(null);

      const result = await handleToolCall('get_clients', { chainId: 99999 });
      expect(result.isError).toBe(true);
      const data = JSON.parse(result.content[0].text);
      expect(data.error).toBe('No client data found for this chain');
    });
  });

  describe('handleToolCall - error handling', () => {
    it('should return error for unknown tool', async () => {
      const result = await handleToolCall('unknown_tool', {});
      expect(result.isError).toBe(true);
      const data = JSON.parse(result.content[0].text);
      expect(data.error).toBe('Unknown tool: unknown_tool');
    });

    // The handler map is a plain object literal, so a bare toolHandlers[name]
    // resolves prototype-chain keys: 'constructor' invoked Object as the
    // handler and echoed the args back as the response instead of erroring.
    it.each(['constructor', '__proto__', 'toString', 'hasOwnProperty'])(
      'should treat prototype-chain key %s as an unknown tool', async (name) => {
        const result = await handleToolCall(name, {});
        expect(result.isError).toBe(true);
        const data = JSON.parse(result.content[0].text);
        expect(data.error).toBe(`Unknown tool: ${name}`);
      });

    it('should handle internal errors gracefully', async () => {
      vi.mocked(dataService.getAllChains).mockImplementation(() => {
        throw new Error('Database error');
      });

      const result = await handleToolCall('get_chains', {});
      expect(result.isError).toBe(true);
      const data = JSON.parse(result.content[0].text);
      expect(data.error).toBe('Internal error');
      expect(data.message).toBe('Database error');
    });
  });

  describe('handleToolCall - get_scaling_chains', () => {
    it('returns chains with l2Beat data plus refresher status block', async () => {
      vi.mocked(dataService.getAllChains).mockReturnValue([
        { chainId: 1, name: 'Ethereum', tags: [] },
        {
          chainId: 42161,
          name: 'Arbitrum One',
          tags: ['L2'],
          l2Beat: { slug: 'arbitrum', stage: 'Stage 1', category: 'Optimistic Rollup' },
        },
        {
          chainId: 10,
          name: 'OP Mainnet',
          tags: ['L2'],
          l2Beat: { slug: 'optimism', stage: 'Stage 1', category: 'Optimistic Rollup' },
        },
      ]);

      const result = await handleToolCall('get_scaling_chains', {});
      expect(result.isError).toBeUndefined();
      const data = JSON.parse(result.content[0].text);
      expect(data.count).toBe(2);
      expect(data.chains.map((c) => c.chainId)).toEqual([42161, 10]);
      expect(data.refresher.lastRefreshSource).toBe('live');
    });

    it('names each risk without the reasoning, which get_l2beat_by_id gives', async () => {
      const risk = { name: 'Exit Window', value: 'None', sentiment: 'bad', description: 'A long explanation.' };
      const chain = { chainId: 10, name: 'OP Mainnet', tags: ['L2'], l2Beat: { slug: 'optimism', risks: [risk] } };
      vi.mocked(dataService.getAllChains).mockReturnValue([chain]);
      const data = JSON.parse((await handleToolCall('get_scaling_chains', {})).content[0].text);
      expect(data.chains[0].l2Beat.risks).toEqual([{ name: 'Exit Window', value: 'None', sentiment: 'bad' }]);
      expect(chain.l2Beat.risks[0].description).toBe('A long explanation.');
    });

    it('returns count=0 when no chains have l2Beat data', async () => {
      vi.mocked(dataService.getAllChains).mockReturnValue([
        { chainId: 1, name: 'Ethereum', tags: [] },
      ]);
      const result = await handleToolCall('get_scaling_chains', {});
      expect(result.isError).toBeUndefined();
      const data = JSON.parse(result.content[0].text);
      expect(data.count).toBe(0);
      expect(data.chains).toEqual([]);
    });
  });

  describe('handleToolCall - get_l2beat_by_id', () => {
    it('returns the chain when L2BEAT data is present', async () => {
      vi.mocked(dataService.getChainById).mockReturnValue({
        chainId: 42161,
        name: 'Arbitrum One',
        tags: ['L2'],
        l2Beat: { slug: 'arbitrum', stage: 'Stage 1', category: 'Optimistic Rollup' },
      });
      const result = await handleToolCall('get_l2beat_by_id', { chainId: 42161 });
      expect(result.isError).toBeUndefined();
      const data = JSON.parse(result.content[0].text);
      expect(data.chainId).toBe(42161);
      expect(data.l2Beat.slug).toBe('arbitrum');
    });

    it('returns an error when the chain has no L2BEAT data', async () => {
      vi.mocked(dataService.getChainById).mockReturnValue({
        chainId: 1,
        name: 'Ethereum',
        tags: [],
      });
      const result = await handleToolCall('get_l2beat_by_id', { chainId: 1 });
      expect(result.isError).toBe(true);
      const data = JSON.parse(result.content[0].text);
      expect(data.error).toBe('Not found');
      expect(data.message).toContain('not classified by L2BEAT');
    });

    it('returns an error when the chain does not exist', async () => {
      vi.mocked(dataService.getChainById).mockReturnValue(null);
      const result = await handleToolCall('get_l2beat_by_id', { chainId: 999999 });
      expect(result.isError).toBe(true);
      const data = JSON.parse(result.content[0].text);
      expect(data.error).toBe('Not found');
      expect(data.message).toContain('No chain with chainId');
    });

    it('rejects invalid chainId', async () => {
      const result = await handleToolCall('get_l2beat_by_id', { chainId: 'abc' });
      expect(result.isError).toBe(true);
      const data = JSON.parse(result.content[0].text);
      expect(data.error).toBe('Invalid chainId');
    });
  });

  describe('handleToolCall - get_node_requirements', () => {
    const req = (component, metric, value, unit, extra = {}) => ({ component, metric, value, unit, qualifier: 'as_stated', source: 'https://docs.example/node', ...extra });
    const profile = (overrides) => ({
      id: 'p', role: 'full_node', level: 'minimum', scope: 'exact_network', client: 'geth', clientVersion: null, deployment: 'current',
      verification: 'confirmed', notes: null, verificationNotes: 'long audit prose', evidence: ['https://docs.example/'],
      requirements: [req('cpu', 'cores', 4, 'cores', { qualifier: 'at_least' }), req('memory', 'capacity', 16, 'GiB', { notes: 'grows' })],
      ...overrides
    });
    const hardware = {
      identityStatus: 'confirmed', checkedAt: '2026-10-10T09:27:13Z', updatedAt: '2026-10-10T16:20:12Z',
      profiles: [
        profile({ id: 'family-rec', scope: 'project_family', level: 'recommended', client: 'reth', clientVersion: '1.2.0' }),
        profile({ id: 'validator-rec', role: 'validator', level: 'recommended', requirements: [req('storage', 'capacity', null, 'TB', { qualifier: 'range', min: 2, max: 4 }), req('network', 'public_ip', true, null), req('storage', 'storage_type', 'NVMe SSD', null)] }),
        profile({ id: 'full-min' })
      ]
    };

    beforeEach(() => {
      vi.mocked(dataService.getChainById).mockReturnValue({ chainId: 1, name: 'Ethereum', family: 'Ethereum' });
      mockGetNodeHardware.mockReturnValue(structuredClone(hardware));
      mockGetNetworkResearch.mockReturnValue(null);
      vi.mocked(clientsView.getClientsByChain).mockReturnValue(null);
    });

    it('adds the software to run: research repositories and clients observed on live endpoints', async () => {
      mockGetNetworkResearch.mockReturnValue({
        family: 'Ethereum',
        repositories: [
          { url: 'https://github.com/ethereum/go-ethereum', repo: 'ethereum/go-ethereum', kind: 'execution', kindLabel: 'Execution client', status: 'checked', audit: 'confirmed', evidence: [] },
          { url: 'https://example.org/node.tar.gz', repo: null, kind: 'packaging', kindLabel: 'x', status: 'partial', audit: null, evidence: [] }
        ],
        papers: [], features: []
      });
      vi.mocked(clientsView.getClientsByChain).mockReturnValue({
        chainId: 1, chainName: 'Ethereum', totalNodes: 5, unknownNodes: 1,
        clients: [
          { name: 'Geth', repo: 'https://github.com/ethereum/go-ethereum', language: 'Go', website: null, layer: 'execution', known: true, nodeCount: 3, versions: [{ version: '1.16.1', nodeCount: 2 }, { version: '1.15.0', nodeCount: 1 }] },
          { name: 'Nethermind', repo: null, language: 'C#', website: null, layer: 'execution', known: true, nodeCount: 1, versions: [{ version: '1.31.0', nodeCount: 1 }] }
        ]
      });
      const data = JSON.parse((await handleToolCall('get_node_requirements', { chainId: 1 })).content[0].text);
      expect(data.software).toEqual({
        repositories: [
          { repo: 'ethereum/go-ethereum', url: 'https://github.com/ethereum/go-ethereum', kind: 'execution', status: 'checked' },
          { repo: 'https://example.org/node.tar.gz', url: 'https://example.org/node.tar.gz', kind: 'packaging', status: 'partial' }
        ],
        observedClients: [
          { name: 'Geth', repo: 'https://github.com/ethereum/go-ethereum', layer: 'execution', nodes: 3, versions: ['1.16.1', '1.15.0'] },
          { name: 'Nethermind', repo: null, layer: 'execution', nodes: 1, versions: ['1.31.0'] }
        ]
      });
      expect(data.note).toMatch(/observedClients is what live endpoints run/);
      // Software is answered even when no hardware profile was kept for the chain.
      mockGetNodeHardware.mockReturnValue(null);
      const none = JSON.parse((await handleToolCall('get_node_requirements', { chainId: 1 })).content[0].text);
      expect(none.profiles).toEqual([]);
      expect(none.software.repositories).toHaveLength(2);
    });

    it('reports software as null, not empty lists, when nothing is known', async () => {
      const data = JSON.parse((await handleToolCall('get_node_requirements', { chainId: 1 })).content[0].text);
      expect(data.software).toBeNull();
    });

    it('orders exact-network profiles first, then role and tier, and renders each requirement in its published unit', async () => {
      const result = await handleToolCall('get_node_requirements', { chainId: 1 });
      expect(result.isError).toBeUndefined();
      // Compact JSON: the assistant caps tool results by character count.
      expect(result.content[0].text).not.toContain('\n');
      const data = JSON.parse(result.content[0].text);
      expect(data).toMatchObject({ chainId: 1, name: 'Ethereum', family: 'Ethereum', identityStatus: 'confirmed', totalProfiles: 3, count: 3, truncated: false });
      expect(data.profiles.map((p) => [p.role, p.level, p.scope])).toEqual([
        ['full_node', 'minimum', 'exact_network'],
        ['validator', 'recommended', 'exact_network'],
        ['full_node', 'recommended', 'project_family']
      ]);
      expect(data.profiles[0].requirements).toEqual(['cpu cores: at least 4 cores', 'memory capacity: 16 GiB (grows)']);
      expect(data.profiles[1].requirements).toEqual(['storage capacity: 2–4 TB', 'network public ip: yes', 'storage storage type: NVMe SSD']);
      expect(data.profiles[2].client).toBe('reth 1.2.0');
      expect(data.profiles[0].sources).toEqual(['https://docs.example/', 'https://docs.example/node']);
      expect(data.profiles[0]).not.toHaveProperty('verificationNotes');
      expect(data.note).toMatch(/original units/);
      expect(data.note).toContain('Cite one `sources` URL (the publisher’s documentation) per quoted profile.');
      // Must agree with the assistant's rule 4f: inheritance allowed, arithmetic not.
      expect(data.note).not.toMatch(/combine them/);
      expect(data.note).toMatch(/same client and scope/);
    });

    it('filters by role and level and caps with truncated', async () => {
      let data = JSON.parse((await handleToolCall('get_node_requirements', { chainId: 1, role: 'validator' })).content[0].text);
      expect(data.profiles.map((p) => p.role)).toEqual(['validator']);
      expect(data).toMatchObject({ totalProfiles: 3, totalMatched: 1, count: 1, truncated: false, availableRoles: ['full_node', 'validator'] });
      expect(data).not.toHaveProperty('message');
      data = JSON.parse((await handleToolCall('get_node_requirements', { chainId: 1, level: 'recommended', limit: 1 })).content[0].text);
      expect(data).toMatchObject({ totalMatched: 2, count: 1, truncated: true });
      expect(data.profiles[0]).toMatchObject({ role: 'validator', level: 'recommended' });
    });

    it.each([6900, 6911])('returns Nibiru %s full-node prerequisites for validator lookups without inventing validator sizing', async (chainId) => {
      const dataset = JSON.parse(readFileSync(new URL('../../data/node-hardware.json', import.meta.url), 'utf8'));
      const nibiru = dataset.networks.find((network) => network.chainId === chainId);
      mockGetNodeHardware.mockReturnValue(nibiru);
      vi.mocked(dataService.getChainById).mockReturnValue({ chainId, name: nibiru.name });
      for (const filter of [{ role: 'validator' }, { role: 'validator', level: 'minimum' }, {}, { role: 'full_node' }]) {
        const data = JSON.parse((await handleToolCall('get_node_requirements', { chainId, ...filter })).content[0].text);
        expect(data).toMatchObject({ totalProfiles: 1, totalMatched: 1, count: 1, truncated: false });
        expect(data.availableRoles).toEqual(['full_node']);
        expect(data.profiles).toHaveLength(1);
        const profile = data.profiles[0];
        expect(profile).toMatchObject({ id: 'full_node-minimum', role: 'full_node', level: 'minimum', scope: 'exact_network', verification: 'qualified' });
        expect(profile.requirements).toEqual([
          'cpu other: 4 CPU (Source says 4CPU; cores versus vCPUs not specified.)',
          'memory capacity: 16 GB', 'storage capacity: 1 TB', 'storage storage type: SSD'
        ]);
        expect(profile.prerequisiteFor).toHaveLength(1);
        expect(profile.prerequisiteFor[0]).toMatchObject({ role: 'validator', sizing: 'not_established' });
        expect(profile.prerequisiteFor[0].notes).toMatch(/Complete validator hardware requirements are not established/);
        expect(profile.prerequisiteFor[0].sources).toEqual([`https://nibiru.fi/docs/run-nodes/validators${chainId === 6900 ? '/validator-mainnet.html' : ''}`]);
        expect(profile.sources.some((source) => source.includes('/full-nodes'))).toBe(true);
        expect(data.note).toMatch(/Never count it twice/);
        expect(data).not.toHaveProperty('message');
      }
      const unmatched = JSON.parse((await handleToolCall('get_node_requirements', { chainId, role: 'validator', level: 'recommended' })).content[0].text);
      expect(unmatched).toMatchObject({ totalProfiles: 1, totalMatched: 0, count: 0 });
    });

    it('does not infer prerequisites from role or prose and preserves an explicit condition', async () => {
      const prerequisite = { role: 'validator', requiredWhen: 'Only for this documented deployment.', sizing: 'not_established', sources: ['https://docs.example/validator'] };
      mockGetNodeHardware.mockReturnValue({ ...hardware, profiles: [
        profile({ id: 'linked', prerequisiteFor: [prerequisite] }),
        profile({ id: 'unlinked', notes: 'A full node might be a validator.' })
      ] });
      const data = JSON.parse((await handleToolCall('get_node_requirements', { chainId: 1, role: 'validator' })).content[0].text);
      expect(data).toMatchObject({ totalProfiles: 2, totalMatched: 1, count: 1 });
      expect(data.profiles[0]).toMatchObject({ id: 'linked', role: 'full_node', prerequisiteFor: [prerequisite] });
    });

    it('tells a filter that matched nothing apart from a chain with no research', async () => {
      const data = JSON.parse((await handleToolCall('get_node_requirements', { chainId: 1, role: 'archive', level: 'minimum' })).content[0].text);
      expect(data).toMatchObject({ totalProfiles: 3, totalMatched: 0, count: 0, truncated: false, profiles: [] });
      expect(data.message).toBe('No archive minimum profile is documented for this chain, but 3 other profile(s) are (roles: full_node, validator) — call again without the filter.');
    });

    it('never exceeds the assistant tool-result cap: whole profiles are dropped and truncated is set', async () => {
      const big = Array.from({ length: 40 }, (_, i) => profile({
        id: `p${i}`, client: `client-${i}`, notes: 'x'.repeat(300),
        requirements: Array.from({ length: 8 }, (_, j) => req('storage', `metric_${j}`, 100 + j, 'GB', { notes: 'y'.repeat(60) }))
      }));
      mockGetNodeHardware.mockReturnValue({ ...hardware, profiles: big });
      const text = (await handleToolCall('get_node_requirements', { chainId: 1, limit: 50 })).content[0].text;
      expect(text.length).toBeLessThanOrEqual(8000);
      const data = JSON.parse(text); // intact JSON, not cut mid-value by the adapter
      expect(data.count).toBeGreaterThan(0);
      expect(data.count).toBeLessThan(40);
      expect(data.profiles).toHaveLength(data.count);
      expect(data).toMatchObject({ totalProfiles: 40, totalMatched: 40, truncated: true });
    });

    it('passes an unsized extra component through, with its condition, snapshot and shared dependencies once', async () => {
      const l1 = { component: 'L1 execution RPC and beacon endpoints', requiredWhen: 'Running the rollup node.', hosting: 'Hosted endpoints are fine.', sizing: 'not_established' };
      mockGetNodeHardware.mockReturnValue({
        ...hardware,
        profiles: [
          profile({ id: 'archive-min', role: 'archive', client: null, dependencies: [l1] }),
          profile({
            id: 'l2geth', role: 'archive', level: 'unspecified', client: 'Legacy Geth (l2geth)', requirements: [],
            requiredWhen: 'Serving pre-Bedrock historical state locally', sizing: 'not_established', dependencies: [l1],
            snapshotArtifact: { file: 'mainnet-legacy-archival.tar.zst', type: 'compressed_snapshot_download', sizes: [{ value: 2.9, unit: 'TB' }, { value: 2.9, unit: 'TiB', source: 'https://datadirs.example/' }], publishedAt: '2023-06-14 08:13' }
          })
        ]
      });
      const data = JSON.parse((await handleToolCall('get_node_requirements', { chainId: 10 })).content[0].text);
      const legacy = data.profiles.find((p) => p.client === 'Legacy Geth (l2geth)');
      expect(legacy).toMatchObject({ requiredWhen: 'Serving pre-Bedrock historical state locally', sizing: 'not_established', requirements: [] });
      expect(legacy.snapshot).toBe('mainnet-legacy-archival.tar.zst, compressed snapshot download: 2.9 TB / 2.9 TiB (2023-06-14 08:13)');
      // The snapshot's own listing is cited first, ahead of the profile's evidence.
      expect(legacy.sources).toEqual(['https://datadirs.example/', 'https://docs.example/']);
      expect(data.profiles[0]).not.toHaveProperty('requiredWhen');
      expect(data.dependencies).toEqual([{ component: l1.component, requiredWhen: l1.requiredWhen, hosting: l1.hosting, sizing: 'not_established' }]);
      expect(data.note).toMatch(/never lend it another client’s numbers/);
    });

    it('keeps a dependency\'s notes and sources, and a snapshot\'s download URL', async () => {
      const l1 = { component: 'Ethereum L1 RPC', requiredWhen: 'Always', sizing: 'not_established', notes: 'External L1 endpoints are permitted.', sources: ['https://a.example/', 'https://b.example/', 'https://c.example/', 'https://d.example/'] };
      mockGetNodeHardware.mockReturnValue({
        ...hardware,
        profiles: [profile({ id: 'archive', role: 'archive', dependencies: [l1], snapshotArtifact: { type: 'compressed_snapshot', url: 'https://snap.example/chaindata.tar.zst' } })]
      });
      const data = JSON.parse((await handleToolCall('get_node_requirements', { chainId: 1 })).content[0].text);
      expect(data.dependencies).toEqual([{ component: l1.component, requiredWhen: 'Always', sizing: 'not_established', notes: l1.notes, sources: l1.sources.slice(0, 3) }]);
      expect(data.profiles[0].snapshot).toBe('snapshot, compressed snapshot <https://snap.example/chaindata.tar.zst>');
    });

    it('lists only the dependencies of profiles that fit the budget, each condition kept', async () => {
      const dep = (requiredWhen) => ({ component: 'L1 RPC', requiredWhen, selfHosted: false, sizing: 'not_established' });
      mockGetNodeHardware.mockReturnValue({
        ...hardware,
        profiles: [
          profile({ id: 'a', dependencies: [dep('Syncing'), dep('Proving')] }),
          // Too big for the cap: dropped whole, and its dependency with it.
          profile({ id: 'b', client: 'big', notes: 'x'.repeat(9000), dependencies: [{ component: 'Blob archive', sizing: 'not_established' }] })
        ]
      });
      const text = (await handleToolCall('get_node_requirements', { chainId: 1 })).content[0].text;
      expect(text.length).toBeLessThanOrEqual(8000);
      const data = JSON.parse(text);
      expect(data).toMatchObject({ count: 1, truncated: true });
      expect(data.dependencies).toEqual([
        { component: 'L1 RPC', requiredWhen: 'Syncing', selfHosted: false, sizing: 'not_established' },
        { component: 'L1 RPC', requiredWhen: 'Proving', selfHosted: false, sizing: 'not_established' }
      ]);
    });

    it('says what the research checked when it found no profile, and keeps unresolved profiles last', async () => {
      mockGetNodeHardware.mockReturnValue({
        status: 'inaccessible', identityStatus: 'qualified', checkedAt: '2026-10-10T09:26:03Z', profiles: [],
        notes: 'Primary node guide returned 403.', sources: [{ url: 'https://docs.example/node', access: 'inaccessible', notes: '403' }]
      });
      let data = JSON.parse((await handleToolCall('get_node_requirements', { chainId: 1 })).content[0].text);
      expect(data).toMatchObject({ researchStatus: 'inaccessible', totalProfiles: 0, profiles: [], researchNotes: 'Primary node guide returned 403.' });
      expect(data.sourcesChecked).toEqual([{ url: 'https://docs.example/node', access: 'inaccessible', notes: '403' }]);
      expect(data.message).toMatch(/could not be read/);

      mockGetNodeHardware.mockReturnValue({ ...hardware, profiles: [profile({ id: 'old', verification: 'unresolved' }), ...hardware.profiles] });
      data = JSON.parse((await handleToolCall('get_node_requirements', { chainId: 1 })).content[0].text);
      expect(data.profiles.map((p) => p.verification)).toEqual(['confirmed', 'confirmed', 'confirmed', 'unresolved']);
      expect(data.note).toMatch(/`unresolved` \(sorted last\)/);
    });

    it('says plainly when the research has nothing for the chain', async () => {
      mockGetNodeHardware.mockReturnValue(null);
      const data = JSON.parse((await handleToolCall('get_node_requirements', { chainId: 1 })).content[0].text);
      expect(data).toMatchObject({ chainId: 1, name: 'Ethereum', profiles: [], totalProfiles: 0, truncated: false });
      expect(data.message).toMatch(/not covered by the node hardware research/);
      expect(data).not.toHaveProperty('researchStatus');
    });

    it('rejects an invalid or unknown chainId', async () => {
      expect(JSON.parse((await handleToolCall('get_node_requirements', { chainId: 'abc' })).content[0].text).error).toBe('Invalid chainId');
      vi.mocked(dataService.getChainById).mockReturnValue(null);
      const result = await handleToolCall('get_node_requirements', { chainId: 999999 });
      expect(result.isError).toBe(true);
      expect(JSON.parse(result.content[0].text).message).toContain('No chain with chainId');
    });

    it('get_chain_by_id sends a capped, compact channel list with the full count', async () => {
      const channel = i => ({
        platform: 'telegram', title: `Group ${i}`, url: `https://t.me/g${i}`, mode: 'discussion', audience: ['community'],
        relationship: 'officially_endorsed', scope: 'project_family', access: 'invite_unverified', invitation: 'official_link_unverified',
        verification: 'qualified', notes: 'long boilerplate', evidence: ['https://example.org/']
      });
      vi.mocked(dataService.getChainDetail).mockReturnValueOnce({
        chainId: 1, name: 'Ethereum', research: { channels: Array.from({ length: 20 }, (_, i) => channel(i)), channelsCheckedAt: 'y', updatedAt: 'x' }
      });
      const data = JSON.parse((await handleToolCall('get_chain_by_id', { chainId: 1 })).content[0].text);
      expect(data.research.channelsTotal).toBe(20);
      expect(data.research.channels).toHaveLength(12);
      expect(data.research.channels[0]).toEqual({
        platform: 'telegram', title: 'Group 0', url: 'https://t.me/g0', mode: 'discussion',
        relationship: 'officially_endorsed', scope: 'project_family', access: 'invite_unverified', verification: 'qualified'
      });
      expect(data.research.channelsByPlatform).toEqual({ telegram: 20 });
    });

    it('keeps dated channel closure and unknown states separate from attribution in compact MCP responses', async () => {
      const dataset = JSON.parse(readFileSync(new URL('../../data/channel-research.json', import.meta.url), 'utf8'));
      const find = (id, url) => dataset.networks.find(network => network.chainId === id).channels.find(channel => channel.url === url);
      const vaulta = find(17777, 'https://bit.ly/VaultaTG');
      const zeniq = find(383414847825, 'https://twitter.com/Zeniq_corp');
      const discord = find(2031, 'https://discord.com/invite/yEzyUq5gxF');
      const centrifuge = find(2031, 'https://t.me/centrifuge_chat');
      vi.mocked(dataService.getChainDetail).mockReturnValueOnce({ chainId: 17777, name: 'Availability fixtures', research: { channels: [vaulta, zeniq, discord, centrifuge] } });
      const data = JSON.parse((await handleToolCall('get_chain_by_id', { chainId: 17777 })).content[0].text);
      const channels = data.research.channels;
      expect(channels[0]).toMatchObject({ access: vaulta.access, verification: vaulta.verification, availability: {
        status: 'removed_or_closed_explicit', checkedAt: '2026-10-11T15:55:22.385Z', activity: 'explicitly_closed',
        latestCheck: { status: 'unable_to_verify', checkedAt: '2026-10-11T15:55:35.925Z' }
      } });
      expect(channels[1].availability).toMatchObject({ status: 'unable_to_verify', activity: 'unknown', historicalStatus: 'removed_or_closed_explicit' });
      expect(channels[2].availability).toMatchObject({ status: 'unable_to_verify', activity: 'unknown' });
      expect(channels[3].availability.status).toBe('removed_or_closed_explicit');
      expect(channels.every(channel => !Object.hasOwn(channel, 'current_availability_checks'))).toBe(true);
      expect(data.research.channelsAvailabilityNote).toMatch(/content may be cached/);
      expect(data.research.channelsAvailabilityNote).toMatch(/current status\/activity remain unverified/);
      expect(data.research.channelsAvailabilityNote).toMatch(/historicalStatus is historical cache evidence only/);
      expect(data.research.channelsAvailabilityNote).toContain('/chains/17777');
    });

    it('bounds added MCP availability metadata with twelve real channels and preserves the platform cap', async () => {
      const dataset = JSON.parse(readFileSync(new URL('../../data/channel-research.json', import.meta.url), 'utf8'));
      const channels = dataset.networks.find(network => network.chainId === 4160).channels;
      expect(channels.length).toBeGreaterThan(12);
      vi.mocked(dataService.getChainDetail).mockReturnValueOnce({ chainId: 4160, name: 'Algorand', research: { channels } });
      const text = (await handleToolCall('get_chain_by_id', { chainId: 4160 })).content[0].text;
      const data = JSON.parse(text);
      expect(data.research.channels).toHaveLength(12);
      expect(data.research.channelsTotal).toBe(channels.length);
      expect(data.research.channels.every(channel => channel.availability)).toBe(true);
      expect(text.length).toBeLessThanOrEqual(8000);
    });

    it('relays scoped repository caveats through the setup software projection', async () => {
      const dataset = JSON.parse(readFileSync(new URL('../../data/network-research.json', import.meta.url), 'utf8'));
      const research = dataset.networks.find(network => network.chainId === 3336);
      mockGetNetworkResearch.mockReturnValue(research);
      const data = JSON.parse((await handleToolCall('get_node_requirements', { chainId: 3336 })).content[0].text);
      const repository = data.software.repositories.find(repository => repository.repo === 'ethstorage/es-node');
      expect(repository).toMatchObject({ kind: 'node', scope: 'historical_network', deployment: 'historical', reviewedAt: '2026-10-16' });
      expect(repository.notes).toMatch(/does not explicitly set 3336/);
    });

    it('get_chain_by_id gives every platform a slot before one fills the cap', async () => {
      // Algorand's shape: one "other" page, then 14 Telegram groups, then X, then Discord.
      const ch = (platform, i) => ({ platform, title: `${platform} ${i}`, url: `https://${platform}.example/${i}`, scope: 'project_family' });
      const channels = [ch('other', 0), ...Array.from({ length: 14 }, (_, i) => ch('telegram', i)),
        ...Array.from({ length: 5 }, (_, i) => ch('x', i)), ch('discord', 0), ch('discord', 1)];
      vi.mocked(dataService.getChainDetail).mockReturnValueOnce({ chainId: 4160, name: 'Algorand', research: { channels, updatedAt: 'x' } });
      const data = JSON.parse((await handleToolCall('get_chain_by_id', { chainId: 4160 })).content[0].text);
      const shown = data.research.channels.map(c => c.title);
      expect(shown).toHaveLength(12);
      expect(shown).toEqual(expect.arrayContaining(['discord 0', 'discord 1', 'x 0']));
      // Picks keep the dataset's most-specific-first order.
      expect(shown.slice(0, 2)).toEqual(['other 0', 'telegram 0']);
      expect(shown.filter(t => t.startsWith('telegram'))).toHaveLength(5);
      expect(data.research.channelsByPlatform).toEqual({ other: 1, telegram: 14, x: 5, discord: 2 });
    });

    it('get_chain_by_id leaves hardware to this tool and keeps price ahead of the research block', async () => {
      vi.mocked(dataService.getChainDetail).mockReturnValueOnce({
        chainId: 1, name: 'Ethereum',
        research: { family: 'Ethereum', repositories: [{ url: 'https://github.com/ethereum/go-ethereum' }], hardware: { profiles: [{}] }, updatedAt: 'x' }
      });
      const text = (await handleToolCall('get_chain_by_id', { chainId: 1 })).content[0].text;
      const data = JSON.parse(text);
      expect(data.hasNodeRequirements).toBe(true);
      expect(data.research).toEqual({ family: 'Ethereum', repositories: [{ url: 'https://github.com/ethereum/go-ethereum' }], updatedAt: 'x' });
      expect(text.indexOf('"price"')).toBeLessThan(text.indexOf('"research"'));

      vi.mocked(dataService.getChainDetail).mockReturnValueOnce({ chainId: 1, name: 'Ethereum', research: { hardware: { profiles: [{}] }, updatedAt: 'x' } });
      const only = JSON.parse((await handleToolCall('get_chain_by_id', { chainId: 1 })).content[0].text);
      expect(only.hasNodeRequirements).toBe(true);
      expect(only).not.toHaveProperty('research');
    });
  });

  describe('handleToolCall - get_refresher_status', () => {
    it('returns the unified refresher status block', async () => {
      const result = await handleToolCall('get_refresher_status', {});
      expect(result.isError).toBeUndefined();
      const data = JSON.parse(result.content[0].text);
      expect(data).toHaveProperty('lastRefreshAt');
      expect(data).toHaveProperty('lastRefreshSource', 'live');
      expect(data).toHaveProperty('intervalMs');
    });
  });

  describe('getToolDefinitions includes new tools', () => {
    it('exposes the three L2BEAT/scaling/refresher tools', () => {
      const names = getToolDefinitions().map((t) => t.name);
      expect(names).toContain('get_scaling_chains');
      expect(names).toContain('get_l2_metrics');
      expect(names).toContain('get_l2beat_by_id');
      expect(names).toContain('get_l2beat_data');
      expect(names).toContain('get_refresher_status');
    });

    it('exposes the three status-page tools', () => {
      const names = getToolDefinitions().map((t) => t.name);
      expect(names).toContain('get_status_pages');
      expect(names).toContain('get_status_page_by_chain');
      expect(names).toContain('get_status_page_by_symbol');
    });

    it('requires chainId for get_status_page_by_chain and symbol for get_status_page_by_symbol', () => {
      const tools = getToolDefinitions();
      expect(tools.find((t) => t.name === 'get_status_page_by_chain').inputSchema.required).toContain('chainId');
      expect(tools.find((t) => t.name === 'get_status_page_by_symbol').inputSchema.required).toContain('symbol');
    });
  });

  describe('handleToolCall - get_status_pages', () => {
    it('returns chain-keyed projects and coin entries with counts', async () => {
      const result = await handleToolCall('get_status_pages', {});
      expect(result.isError).toBeUndefined();
      const data = JSON.parse(result.content[0].text);
      expect(data.chainCount).toBe(1);
      expect(data.coinCount).toBe(1);
      expect(data.statusPages[0].id).toBe('base');
      expect(data.coins[0].symbol).toBe('SOL');
    });
  });

  describe('handleToolCall - get_status_page_by_chain', () => {
    it('returns the status page covering a chain', async () => {
      const result = await handleToolCall('get_status_page_by_chain', { chainId: 8453 });
      expect(result.isError).toBeUndefined();
      const data = JSON.parse(result.content[0].text);
      expect(data.statusPage).toBe('https://base-l2.statuspage.io/');
      expect(data.project.name).toBe('Base');
    });

    it('rejects an invalid chain ID', async () => {
      const result = await handleToolCall('get_status_page_by_chain', { chainId: 'nope' });
      expect(result.isError).toBe(true);
      expect(JSON.parse(result.content[0].text).error).toBe('Invalid chain ID');
    });

    it('returns an error when no status page covers the chain', async () => {
      const result = await handleToolCall('get_status_page_by_chain', { chainId: 999999 });
      expect(result.isError).toBe(true);
      expect(JSON.parse(result.content[0].text).error).toBe('No status page found for this chain');
    });
  });

  describe('handleToolCall - get_status_page_by_symbol', () => {
    it('returns the status page for a coin symbol (case-insensitive)', async () => {
      const result = await handleToolCall('get_status_page_by_symbol', { symbol: 'sol' });
      expect(result.isError).toBeUndefined();
      const data = JSON.parse(result.content[0].text);
      expect(data.statusPage).toBe('https://status.solana.com/');
      expect(data.name).toBe('Solana');
    });

    it('requires a non-empty symbol', async () => {
      const result = await handleToolCall('get_status_page_by_symbol', { symbol: '  ' });
      expect(result.isError).toBe(true);
      expect(JSON.parse(result.content[0].text).error).toBe('Symbol is required');
    });

    it('returns an error for an unknown symbol', async () => {
      const result = await handleToolCall('get_status_page_by_symbol', { symbol: 'XYZ' });
      expect(result.isError).toBe(true);
      expect(JSON.parse(result.content[0].text).error).toBe('No status page found for this symbol');
    });
  });

  describe('handleToolCall - get_live_incidents', () => {
    it('returns incidents with the internal sort key stripped', async () => {
      const result = await handleToolCall('get_live_incidents', { type: 'chain' });
      expect(result.isError).toBeUndefined();
      const data = JSON.parse(result.content[0].text);
      expect(liveIncidents.getLiveIncidents).toHaveBeenCalledWith({
        type: 'chain', chainId: undefined, provider: undefined, limit: undefined,
      });
      expect(data.count).toBe(1);
      expect(data.incidents[0].title).toBe('RPC degraded');
      expect(data.incidents[0]).not.toHaveProperty('publishedMs');
    });

    it('returns isError when the feed is unavailable', async () => {
      vi.mocked(liveIncidents.getLiveIncidents).mockRejectedValueOnce(new Error('down'));
      const result = await handleToolCall('get_live_incidents', {});
      expect(result.isError).toBe(true);
      const data = JSON.parse(result.content[0].text);
      expect(data.error).toBe('Live incident feed unavailable');
      expect(data.message).toBe('down');
    });
  });

  describe('handleToolCall - get_forum_news', () => {
    it('returns forum news with the internal sort key stripped', async () => {
      const result = await handleToolCall('get_forum_news', { chainId: 1, limit: 5 });
      expect(result.isError).toBeUndefined();
      const data = JSON.parse(result.content[0].text);
      expect(forumNews.getForumNews).toHaveBeenCalledWith({ chainId: 1, forum: undefined, limit: 5 });
      expect(data.news[0].title).toBe('Hash-chain RANDAO');
      expect(data.news[0].forum.id).toBe('ethereum');
      expect(data.news[0]).not.toHaveProperty('publishedMs');
    });

    it('returns isError when the feed is unavailable', async () => {
      vi.mocked(forumNews.getForumNews).mockRejectedValueOnce(new Error('down'));
      const result = await handleToolCall('get_forum_news', {});
      expect(result.isError).toBe(true);
      expect(JSON.parse(result.content[0].text).error).toBe('Forum news feed unavailable');
    });
  });

  describe('handleToolCall - get_pqc_status discussions', () => {
    it('keeps whole chain entries within the tool-result budget and says it truncated', async () => {
      const post = { kind: 'forum', from: 'Forum', title: 'Post-quantum signatures '.repeat(8), url: 'https://f/x', publishedAt: '2026-12-01T00:00:00Z' };
      const chains = Array.from({ length: 200 }, (_, i) => ({ chainId: i + 1, name: `Chain ${i + 1}`, pqcStatus: 'discussed', total: 2, forum: 2, news: 0, latestAt: post.publishedAt, posts: [post, post] }));
      pqcResearch.getPqcDiscussions.mockResolvedValueOnce({ since: null, complete: true, totalPosts: 400, unattributed: 3, count: 200, chains });
      const text = (await handleToolCall('get_pqc_status', { discussions: true })).content[0].text;
      const data = JSON.parse(text);
      expect(text.length).toBeLessThanOrEqual(8000);
      expect(data).toMatchObject({ complete: true, totalPosts: 400, unattributed: 3, totalChains: 200, truncated: true });
      expect(data.count).toBe(data.chains.length);
      expect(data.chains.length).toBeGreaterThan(0);
      expect(data.chains.at(-1).posts).toHaveLength(2);
    });
  });
});
