import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { normalizeL2BeatResponse } from '../../../src/sources/l2beat.js';

// Mock fetchUtil and config so fetchL2Beat can be exercised without network access.
vi.mock('../../../fetchUtil.js', () => ({
  proxyFetch: vi.fn()
}));

vi.mock('../../../config.js', () => ({
  DATA_SOURCE_L2BEAT_API: 'https://l2beat.test/v1/projects',
  L2BEAT_FETCH_TIMEOUT_MS: 1000
}));

describe('normalizeL2BeatResponse', () => {
  it('returns [] for empty / unexpected payload shapes', () => {
    expect(normalizeL2BeatResponse(null)).toEqual([]);
    expect(normalizeL2BeatResponse({})).toEqual([]);
    expect(normalizeL2BeatResponse({ projects: 'not-an-array' })).toEqual([]);
  });

  it('extracts projects from { projects: [...] } shape', () => {
    const result = normalizeL2BeatResponse({
      projects: [
        { slug: 'arbitrum', chainId: 42161, name: 'Arbitrum One', stage: 'Stage 1' }
      ]
    });
    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({
      slug: 'arbitrum',
      chainId: 42161,
      displayName: 'Arbitrum One',
      stage: 'Stage 1'
    });
  });

  it('extracts projects from { data: { projects: [...] } } shape', () => {
    const result = normalizeL2BeatResponse({
      data: { projects: [{ slug: 'optimism', chainId: 10, name: 'OP Mainnet' }] }
    });
    expect(result).toHaveLength(1);
    expect(result[0].slug).toBe('optimism');
  });

  it('extracts projects from a bare array shape', () => {
    const result = normalizeL2BeatResponse([
      { slug: 'base', chainId: 8453, name: 'Base' }
    ]);
    expect(result).toHaveLength(1);
    expect(result[0].slug).toBe('base');
  });

  it('keeps slug-bearing projects (chainId optional), drops those with no slug', () => {
    const result = normalizeL2BeatResponse({
      projects: [
        { slug: 'arbitrum', chainId: 42161, name: 'Arbitrum One' },
        { slug: 'no-chain-id', name: 'Something' },
        { chainId: 999, name: 'No Slug' }
      ]
    });
    expect(result.map(p => p.slug).sort()).toEqual(['arbitrum', 'no-chain-id']);
    expect(result.find(p => p.slug === 'no-chain-id').chainId).toBeNull();
  });

  it('handles nested stage/daLayer/tvs shapes defensively', () => {
    const result = normalizeL2BeatResponse({
      projects: [
        {
          slug: 'arbitrum',
          chainId: 42161,
          name: 'Arbitrum One',
          stage: { stage: 'Stage 1' },
          daLayer: { name: 'Ethereum' },
          tvs: { total: 1234567, breakdown: { canonical: 1000000, external: 234567, native: 0 } }
        }
      ]
    });
    expect(result[0].stage).toBe('Stage 1');
    expect(result[0].daLayer).toBe('Ethereum');
    expect(result[0].tvs).toBe(1234567);
    expect(result[0].tvsBreakdown).toEqual({ canonical: 1000000, external: 234567, native: 0 });
  });

  it('falls back to chainConfig.chainId when chainId is not at top level', () => {
    const result = normalizeL2BeatResponse({
      projects: [
        { slug: 'arbitrum', chainConfig: { chainId: 42161 }, name: 'Arbitrum One' }
      ]
    });
    expect(result[0].chainId).toBe(42161);
  });

  // The API L2BEAT shut down on 2026-12-15: projects is a slug-keyed object with NO chainId field;
  // chainId is resolved through data/l2beat-chain-map.json.
  it('extracts projects from the slug-keyed object shape and resolves chainId via the map', () => {
    const result = normalizeL2BeatResponse({
      projects: {
        arbitrum: { id: 'arbitrum', name: 'Arbitrum One', type: 'layer2', stage: 'Stage 1' },
        base: { id: 'base', name: 'Base Chain', stage: 'Stage 1' }
      }
    });
    const byId = Object.fromEntries(result.map(p => [p.chainId, p]));
    expect(byId[42161]?.slug).toBe('arbitrum');
    expect(byId[8453]?.slug).toBe('base');
  });

  it('uses the object KEY (not the project\'s own slug field) to resolve chainId', () => {
    // Object key "optimism" is mapped (→10); the project's own slug is the
    // unrelated display slug "op-mainnet", which must NOT win.
    const result = normalizeL2BeatResponse({
      projects: {
        optimism: { id: 'optimism', slug: 'op-mainnet', name: 'OP Mainnet' }
      }
    });
    expect(result).toHaveLength(1);
    expect(result[0].slug).toBe('optimism');
    expect(result[0].chainId).toBe(10);
  });

  it('keeps object-map projects without a mapped chainId (chainId null)', () => {
    const result = normalizeL2BeatResponse({
      projects: {
        'totally-unknown-l2': { id: 'totally-unknown-l2', name: 'Nope', stage: 'Stage 0', tvs: { breakdown: { total: 5 } } }
      }
    });
    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({ slug: 'totally-unknown-l2', displayName: 'Nope', chainId: null, tvs: 5 });
  });

  it('reads DA layer from badge objects (the API shut down on 2026-12-15)', () => {
    const result = normalizeL2BeatResponse({
      projects: {
        arbitrum: {
          id: 'arbitrum',
          name: 'Arbitrum One',
          badges: [
            { id: 'EVM', type: 'VM', name: 'EVM' },
            { id: 'EthereumBlobs', type: 'DA', name: 'Ethereum with blobs' }
          ]
        }
      }
    });
    expect(result[0].daLayer).toBe('Ethereum with blobs');
  });

  describe('GET /v1/projects (current API)', () => {
    // Trimmed from a live answer, 2026-12-26.
    const optimism = {
      id: 'optimism', slug: 'op-mainnet', name: 'OP Mainnet', chainId: 10, layer: 'layer2',
      type: 'Optimistic Rollup', isArchived: false, hostChain: 'Ethereum', stacks: ['OP Stack'],
      stage: 'Stage 1', purposes: ['Universal'],
      badges: ['EVM', 'Ethereum with blobs', 'Built on OP Stack', 'Part of the Superchain'],
      tvs: { timestamp: 1798254000, breakdown: { total: 1391633301.7, ether: 405670940.8, stablecoin: 568271991.3, associated: 148675216 }, change7d: 0.03 }
    };

    it('reads a project', () => {
      expect(normalizeL2BeatResponse([optimism])).toEqual([expect.objectContaining({
        slug: 'optimism', displayName: 'OP Mainnet', chainId: 10, category: 'Optimistic Rollup',
        stage: 'Stage 1', stack: 'OP Stack', daLayer: 'Ethereum with blobs', purposes: ['Universal'],
        tvs: 1391633301.7, tvsBreakdown: optimism.tvs.breakdown
      })]);
    });

    it('keeps the rest of what L2BEAT says about it: risks, review state, host chain, badges', () => {
      const risks = [{ name: 'Exit Window', value: 'None', sentiment: 'bad', description: 'No window.' }];
      const [project] = normalizeL2BeatResponse([{
        ...optimism, shortName: 'OP', ecosystem: 'superchain', gasTokens: ['ETH'], associatedTokens: ['OP'], isUnderReview: true, risks
      }]);
      expect(project).toMatchObject({
        shortName: 'OP', layer: 'layer2', hostChain: 'Ethereum', ecosystem: 'superchain', stacks: ['OP Stack'], gasTokens: ['ETH'],
        associatedTokens: ['OP'], badges: optimism.badges, isUnderReview: true, risks, tvsChange7d: 0.03,
        tvsAsOf: new Date(1798254000000).toISOString(), url: 'https://ethbeat.org/layer2s/projects/op-mainnet'
      });
    });

    it('takes the chainId L2BEAT states for a project the curated map does not have', () => {
      const [project] = normalizeL2BeatResponse([{ ...optimism, id: 'megaeth', slug: 'megaeth', chainId: 4326 }]);
      expect(project.chainId).toBe(4326);
    });

    it('attaches Aevo to no chain: our registry knows its chain ID as another network', () => {
      const [project] = normalizeL2BeatResponse([{ ...optimism, id: 'aevo', slug: 'aevo', name: 'Aevo', chainId: 2999 }]);
      expect(project).toMatchObject({ slug: 'aevo', chainId: null });
    });

    it('keeps active layer 2s and layer 3s only', () => {
      const result = normalizeL2BeatResponse([
        optimism,
        { ...optimism, id: 'xai', layer: 'layer3', chainId: 660279 },
        { ...optimism, id: 'blast', chainId: 81457, isArchived: true },
        { id: 'a-bridge', slug: 'a-bridge', name: 'A bridge', isArchived: false }
      ]);
      expect(result.map(p => p.slug)).toEqual(['optimism', 'xai']);
    });

    it('leaves unknown values null: no TVS, no data-availability badge, no chainId', () => {
      const [project] = normalizeL2BeatResponse([{ ...optimism, id: 'fuel', chainId: undefined, tvs: null, badges: ['EVM', 'Governance'] }]);
      expect(project).toMatchObject({ chainId: null, tvs: null, tvsBreakdown: null, daLayer: null });
    });
  });
});

describe('fetchL2Beat (integration with mocked transport)', () => {
  let proxyFetch;
  let fetchL2Beat;

  beforeEach(async () => {
    vi.resetModules();
    proxyFetch = (await import('../../../fetchUtil.js')).proxyFetch;
    fetchL2Beat = (await import('../../../src/sources/l2beat.js')).fetchL2Beat;
    proxyFetch.mockReset();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('returns source: live when the API succeeds', async () => {
    proxyFetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({
        projects: [{ slug: 'arbitrum', chainId: 42161, name: 'Arbitrum One', stage: 'Stage 1' }]
      })
    });

    const result = await fetchL2Beat();
    expect(result.source).toBe('live');
    expect(result.fetchedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(result.projects[0].slug).toBe('arbitrum');
  });

  it('falls back to static JSON when the live API returns 403', async () => {
    proxyFetch.mockResolvedValueOnce({ ok: false, status: 403 });
    const result = await fetchL2Beat();
    expect(result.source).toBe('fallback');
    expect(result.projects.length).toBeGreaterThan(0);
    expect(result.projects.find(p => p.slug === 'arbitrum')).toBeDefined();
  });

  it('falls back to static JSON when the live API throws', async () => {
    proxyFetch.mockRejectedValueOnce(new Error('ECONNRESET'));
    const result = await fetchL2Beat();
    expect(result.source).toBe('fallback');
    expect(result.projects.length).toBeGreaterThan(0);
  });
});
