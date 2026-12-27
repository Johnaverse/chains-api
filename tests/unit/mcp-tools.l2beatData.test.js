import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { getFeed } from '../../src/sources/feedHttp.js';
import { NOW, collectAll, serve } from '../fixtures/l2beatData.js';
import { ASSISTANT_TOOL_RESULT_MAX_CHARS } from '../../config.js';

vi.mock('../../src/sources/feedHttp.js', () => ({ getFeed: vi.fn() }));

const { handleToolCall } = await import('../../mcp-tools.js');
const L = await import('../../src/sources/l2beatData.js');
const raw = args => handleToolCall('get_l2beat_data', args);
const call = async args => JSON.parse((await raw(args)).content[0].text);
const AT = new Date(NOW * 1000).toISOString();

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW * 1000 });
  L._resetL2BeatDataForTests();
  getFeed.mockReset();
  getFeed.mockImplementation(serve);
  await collectAll(L.collectNext);
  getFeed.mockClear();
});
afterEach(() => vi.useRealTimers());

describe('get_l2beat_data', () => {
  it('ranks current projects by value secured, with honest counts and attribution', async () => {
    const out = await call({ limit: 2 });
    expect(out).toMatchObject({ view: 'projects', attribution: { source: 'L2BEAT' }, collectedAt: AT, total: 5, count: 2, truncated: true });
    expect(out.projects.map(p => p.id)).toEqual(['lido', 'arbitrum']);
    expect(out.projects[1]).toMatchObject({ chainId: 42161, stage: 'Stage 1', isUnderReview: true, valueSecuredUsd: 7205300000 });
    expect((await call({ view: 'projects', archived: true })).projects.map(p => p.id)).toEqual(['oldchain']);
  });

  it('gives the history of a network when one is named: thinned, both ends kept, the split as it stands now', async () => {
    const out = await call({ chainId: 42161, range: 'max' });
    expect(out).toMatchObject({ view: 'history', range: 'max', project: { id: 'arbitrum' } });
    expect(out.valueSecured).toMatchObject({ collectedAt: AT, count: 401, pointsShown: 45 });
    expect(out.valueSecured.points).toHaveLength(45);
    expect([out.valueSecured.points[0], out.valueSecured.points.at(-1)]).toEqual([{ at: '2025-11-22', totalUsd: 1000.1 }, { at: AT, totalUsd: 1500.1 }]);
    expect(out.valueSecured.latest).toEqual({
      bySource: { native: 1, canonical: 2, external: 1497 },
      byAsset: { stablecoins: 4, eth: 5, btc: 0, other: 1491, publicRwa: 0, restrictedRwa: 0 }
    });
    expect(out.activity.points.at(-1)).toEqual({ day: '2026-12-26', transactions: 1500, userOperations: 1510 });
  });

  it('gives the history of all layer 2s and 3s when none is named, a short one in full', async () => {
    const out = await call({ view: 'history' });
    expect(out.project).toBeUndefined();
    expect(out).toMatchObject({ range: '30d', valueSecured: { count: 31, pointsShown: 31 }, activity: { count: 31 } });
    expect((await call({ project: 'aevo' })).activity).toBeNull();
  });

  it('tokens and contracts', async () => {
    const tokens = await call({ view: 'tokens', chainId: 42161, limit: 1 });
    expect(tokens).toMatchObject({ total: 2, count: 1, truncated: true, collectedAt: AT });
    expect(tokens.tokens[0]).toEqual({ symbol: 'USDC', name: 'USD Coin', source: 'external', category: 'stablecoin', valueUsd: 1927, amount: 1927, priceUsd: 0.99963, bridges: ['Circle CCTP'], warning: 'Check the issuer.' });
    expect((await call({ view: 'tokens', project: 'arbitrum' })).tokens[1]).toMatchObject({ symbol: 'ARB', isAssociated: true });
    expect((await call({ view: 'contracts', project: 'arbitrum' })).contracts).toEqual([{ name: 'SequencerInbox', address: '0x1c479675ad559DC151F6Ec7ed3FbF8ceE79582B6', chain: 'ethereum' }]);
  });

  it('transfers per chain and per bridge', async () => {
    const chains = await call({ view: 'transfers' });
    expect(chains).toMatchObject({ period: '24h', total: 3 });
    expect(chains.chains[0]).toMatchObject({ name: 'Arbitrum One', chainId: 42161, inflowsUsd: 81200000, bridges: [{ name: 'CCTP v2' }] });
    expect((await call({ view: 'transfers', chainId: 137 })).chain.name).toBe('Polygon PoS');
    const bridges = await call({ view: 'bridges' });
    expect(bridges.bridges[0].chains.map(c => c.name)).toEqual(['Arbitrum One', 'Solana']);
    expect(bridges.bridges[0]).not.toHaveProperty('avgTransferSecondsByDirection');
    expect((await call({ view: 'bridges', project: 'opstack' })).bridges[0].avgTransferSecondsByDirection).toHaveLength(2);
    expect((await call({ view: 'bridges', project: 'nope' })).covered).toBe(false);
  });

  it('DeFi and CROPS reviews', async () => {
    expect((await call({ view: 'defi' })).projects[0]).toMatchObject({ name: 'Lido', risks: { Minting: 'Permissionless (good)' }, metrics: { 'TVL [usd]': 15125000000 } });
    expect((await call({ view: 'defi', project: 'lido' })).project.risks[0].description).toBe('Anyone can stake.');
    expect((await call({ view: 'crops' })).projects[0]).toMatchObject({ id: 'uniswapv3', inGarden: true, privacy: 'neutral' });
    const one = await call({ view: 'crops', project: 'uniswapv3' });
    expect(one.project.review.security.found).toEqual(['a point']);
    expect(one).not.toHaveProperty('attestations');
  });

  it('says plainly when L2BEAT does not cover something, and names a missing or wrong argument', async () => {
    expect(await call({ chainId: 424243 })).toMatchObject({ view: 'history', covered: false, attribution: { source: 'L2BEAT' } });
    expect(await call({ view: 'tokens', project: 'optimism' })).toMatchObject({ covered: false });
    for (const args of [{ view: 'tokens' }, { view: 'contracts' }, { view: 'nope' }, { view: 'toString' }, { view: 'tvs' }, { range: '7d' }, { chainId: 'abc' }, { project: 42161 }, { project: ['arbitrum'] }]) {
      expect([args, (await raw(args)).isError]).toEqual([args, true]);
    }
  });

  it('cuts a long list to what the assistant can take in: whole rows, and counts that say so', async () => {
    const projects = Array.from({ length: 120 }, (_, i) => ({
      id: `network-${i}`, slug: `network-${i}`, name: `Network number ${i}`, chainId: 100000 + i, url: null, layer: 'layer2', type: 'Optimistic Rollup',
      stage: 'Stage 1', hostChain: 'Ethereum', isArchived: false, isUnderReview: false, valueSecuredUsd: 1e9 - i, change7d: 0.0123
    }));
    const tokens = Array.from({ length: 300 }, (_, i) => ({
      id: `t-${i}`, symbol: `TOK${i}`, name: `Token number ${i}`, source: 'canonical', category: 'other', valueUsd: 1e6 - i, amount: 12345.678, priceUsd: 1.2345,
      isGasToken: false, isAssociated: false, bridges: ['Some Bridge'], warning: null, addresses: []
    }));
    L._setL2BeatDataForTests({ projects: { projects }, 'tokens:network-0': { asOf: AT, tokens } });
    for (const [args, key] of [[{ view: 'projects', limit: 100 }, 'projects'], [{ view: 'tokens', chainId: 100000, limit: 100 }, 'tokens']]) {
      const { text } = (await raw(args)).content[0];
      expect(text.length).toBeLessThanOrEqual(ASSISTANT_TOOL_RESULT_MAX_CHARS);
      const out = JSON.parse(text);
      expect(out).toMatchObject({ view: key, truncated: true, total: key === 'projects' ? 120 : 300 });
      expect(out.count).toBe(out[key].length);
      expect(out.count).toBeGreaterThan(20);
      expect(out.count).toBeLessThan(100);
      // The largest first, each one whole.
      expect(Object.keys(out[key].at(-1))).toEqual(Object.keys(out[key][0]));
    }
    // A short one is not touched.
    expect(await call({ view: 'projects', limit: 5 })).toMatchObject({ total: 120, count: 5, truncated: true });
  });

  it('says how many bridges or chains a row has when it lists only the largest', async () => {
    const bridge = i => ({ id: `b${i}`, name: `Bridge ${i}`, volumeUsd: 100 - i, transfers: 10 });
    const chain = i => ({ id: `c${i}`, name: `Chain ${i}`, volumeUsd: 100 - i, transfers: 10, avgTransferSeconds: 60 });
    L._setL2BeatDataForTests({
      'interop:chains': { periodEnd: AT, chains: [
        { id: 'big', name: 'Big', volumeUsd: 9, transfers: 9, inflowsUsd: 5, outflowsUsd: 4, avgTransferSeconds: 60, bridges: [0, 1, 2, 3, 4].map(bridge) },
        { id: 'small', name: 'Small', volumeUsd: 1, transfers: 1, inflowsUsd: 1, outflowsUsd: 0, avgTransferSeconds: null, bridges: [bridge(0)] }
      ] },
      'interop:bridges': { periodEnd: AT, bridges: [{ id: 'wide', name: 'Wide', group: null, volumeUsd: 9, transfers: 9, avgTransferSeconds: 60, avgTransferSecondsByDirection: null, chains: [0, 1, 2, 3].map(chain) }] }
    });
    const { chains } = await call({ view: 'transfers' });
    expect(chains[0]).toMatchObject({ bridgesTotal: 5, bridgesTruncated: true });
    expect(chains[0].bridges.map(b => b.name)).toEqual(['Bridge 0', 'Bridge 1', 'Bridge 2']);
    expect(chains[1]).toMatchObject({ bridgesTotal: 1 });
    expect(chains[1]).not.toHaveProperty('bridgesTruncated');
    // One chain named: all of its bridges, up to the limit.
    expect((await call({ view: 'transfers', project: 'big' })).chain).toMatchObject({ bridgesTotal: 5, bridges: { length: 5 } });
    expect((await call({ view: 'transfers', project: 'big', limit: 2 })).chain).toMatchObject({ bridgesTotal: 5, bridgesTruncated: true, bridges: { length: 2 } });
    expect((await call({ view: 'bridges' })).bridges[0]).toMatchObject({ chainsTotal: 4, chainsTruncated: true, chains: { length: 3 } });
    expect((await call({ view: 'bridges', project: 'wide' })).bridges[0]).toMatchObject({ chainsTotal: 4, chains: { length: 4 } });
  });

  it('answers from the copy alone: no call reaches L2BEAT', async () => {
    for (const view of ['history', 'projects', 'transfers', 'bridges', 'defi', 'crops']) await call({ view });
    await call({ view: 'tokens', chainId: 42161 });
    expect(getFeed).not.toHaveBeenCalled();
  });

  it('says so while the data is not collected yet', async () => {
    L._resetL2BeatDataForTests();
    const res = await raw({ view: 'defi' });
    expect(res.isError).toBe(true);
    expect(JSON.parse(res.content[0].text)).toEqual({ error: 'L2BEAT data unavailable', message: 'This L2BEAT data has not been collected yet. Try again in a few minutes.' });
    expect(getFeed).not.toHaveBeenCalled();
  });
});
