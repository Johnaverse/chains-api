import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { getFeed } from '../../../src/sources/feedHttp.js';
import { L2BEAT_API_MAX_PER_MINUTE } from '../../../config.js';
import { BODIES, PROJECTS, UNISWAP_FACTORY, answer, serve } from '../../fixtures/l2beatApi.js';

vi.mock('../../../src/sources/feedHttp.js', () => ({ getFeed: vi.fn() }));

const L = await import('../../../src/sources/l2beatApi.js');
const asked = () => getFeed.mock.calls.map(([url]) => url.replace('https://api.ethbeat.org/v1', ''));
const MINUTE = 60_000;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: Date.parse('2026-12-26T17:00:00Z') });
  L._resetL2BeatApiForTests();
  getFeed.mockReset();
  getFeed.mockImplementation(serve);
});
afterEach(() => vi.useRealTimers());

// Lets a refresh started in the background finish.
const settle = () => new Promise(resolve => setImmediate(resolve));

describe('projects', () => {
  it('passes every field on, with our chain ID and the page on their site', async () => {
    const out = await L.getL2BeatProject('arbitrum');
    expect(out).toMatchObject({ attribution: { source: 'L2BEAT' }, dataSource: 'live', fetchedAt: '2026-12-26T17:00:00.000Z' });
    expect(out.project).toEqual({ ...PROJECTS[0], url: 'https://ethbeat.org/layer2s/projects/arbitrum' });
  });

  it('finds a project by id, page slug or chain ID', async () => {
    expect((await L.getL2BeatProject('op-mainnet')).project.id).toBe('optimism');
    expect((await L.getL2BeatProject('10')).project.id).toBe('optimism');
    expect(await L.getL2BeatProject('nothing')).toBeNull();
    expect(asked()).toEqual(['/projects']);
  });

  it('does not take Aevo for the network our registry knows by its chain ID', async () => {
    expect((await L.getL2BeatProject('aevo')).project.chainId).toBeNull();
    expect(await L.getL2BeatProject('2999')).toBeNull();
  });

  it('filters by archived, layer and type', async () => {
    const ids = async filter => (await L.getL2BeatProjects(filter)).projects.map(p => p.id);
    expect(await ids()).toHaveLength(5);
    expect(await ids({ archived: true })).toEqual(['oldchain']);
    expect(await ids({ archived: false, layer: 'layer2', type: 'optimistic rollup' })).toEqual(['arbitrum', 'optimism']);
  });
});

describe('records of a project', () => {
  it('tokens are sorted by value, contracts passed on', async () => {
    const tokens = await L.getL2BeatTokens(42161);
    expect(tokens).toMatchObject({ count: 2, project: { id: 'arbitrum', chainId: 42161 } });
    expect(tokens.tokens.map(t => t.symbol)).toEqual(['USDC', 'ARB']);
    expect((await L.getL2BeatContracts('arbitrum')).contracts).toEqual(BODIES['/project/arbitrum/contracts']);
  });

  it('asks L2BEAT only about projects it lists', async () => {
    expect(await L.getL2BeatTokens('made-up')).toBeNull();
    expect(asked()).toEqual(['/projects']);
  });

  it('sends the period and only the options that were set', async () => {
    expect((await L.getL2BeatTvs({ project: 'arbitrum' })).count).toBe(121);
    await L.getL2BeatTvs({ range: '1y', category: 'scaling', excludeAssociatedTokens: true });
    expect((await L.getL2BeatActivity()).points).toHaveLength(31);
    expect((await L.getL2BeatTokenHistory('arbitrum-ETH+', { range: '7d' })).points).toHaveLength(3);
    expect(asked()).toEqual([
      '/projects', '/tvs/arbitrum?range=30d', '/tvs?category=scaling&range=1y&excludeAssociatedTokens=true',
      '/activity?range=30d', '/tvs/token/arbitrum-ETH%2B?range=7d'
    ]);
  });

  it('a project without the record is null', async () => {
    expect(await L.getL2BeatActivity({ project: 'lido' })).toBeNull();
  });
});

describe('transfers and reviews', () => {
  it('names the chain ID of an interop chain where there is one', async () => {
    const { chains } = await L.getL2BeatInteropChains();
    expect(chains.map(c => [c.id, c.chainId])).toEqual([['arbitrum', 42161], ['polygonpos', 137], ['solana', null]]);
    expect((await L.getL2BeatInteropChain(137)).chain.name).toBe('Polygon PoS');
    expect((await L.getL2BeatInteropChain('solana')).chain.name).toBe('Solana');
    expect(await L.getL2BeatInteropChain(5000)).toBeNull();
    expect((await L.getL2BeatInteropProtocols()).protocols[0].chainsBreakdown.map(c => c.chainId)).toEqual([42161, null]);
  });

  it('still answers transfers when the project list cannot be read', async () => {
    getFeed.mockImplementation(url => (url.endsWith('/projects') ? answer('', { status: 500 }) : serve(url)));
    expect((await L.getL2BeatInteropChains()).chains.map(c => c.chainId)).toEqual([null, 137, null]);
  });

  it('DeFi and CROPS: the list, one of it, and an address in any case', async () => {
    expect((await L.getL2BeatDefi()).count).toBe(1);
    expect((await L.getL2BeatDefiProject('lido')).project.risks[0].value).toBe('Permissionless');
    expect(await L.getL2BeatDefiProject('nothing')).toBeNull();
    expect(await L.getL2BeatCrops()).toMatchObject({ count: 1, commit: 'abc', attestations: { chainId: 1 } });
    expect((await L.getL2BeatCropsProject('uniswapv3')).project.inGarden).toBe(true);
    expect((await L.getL2BeatCropsAddress(1, UNISWAP_FACTORY.toUpperCase().replace('0X', '0x'))).matches[0].id).toBe('uniswapv3');
    expect(await L.getL2BeatCropsAddress(1, `0x${'0'.repeat(40)}`)).toBeNull();
  });
});

describe('cache and request budget', () => {
  it('asks once for callers at the same time, and not again while the answer is fresh', async () => {
    await Promise.all([L.getL2BeatDefi(), L.getL2BeatDefi()]);
    vi.setSystemTime(Date.now() + 14 * MINUTE);
    await L.getL2BeatDefi();
    expect(asked()).toEqual(['/defi/projects']);
  });

  it('serves the old copy while it reads a new one behind it', async () => {
    await L.getL2BeatDefi();
    vi.setSystemTime(Date.now() + 20 * MINUTE);
    expect((await L.getL2BeatDefi()).fetchedAt).toBe('2026-12-26T17:00:00.000Z');
    await settle();
    expect((await L.getL2BeatDefi()).fetchedAt).toBe('2026-12-26T17:20:00.000Z');
    expect(asked()).toHaveLength(2);
  });

  it('waits for a new copy when the old one is very old, and says stale when that fails', async () => {
    await L.getL2BeatDefi();
    vi.setSystemTime(Date.now() + 5 * 60 * MINUTE);
    getFeed.mockRejectedValue(new Error('down'));
    expect(await L.getL2BeatDefi()).toMatchObject({ dataSource: 'stale', fetchedAt: '2026-12-26T17:00:00.000Z', count: 1 });
    // Not asked again right after a failure.
    await L.getL2BeatDefi();
    expect(asked()).toHaveLength(2);
    getFeed.mockImplementation(serve);
    vi.setSystemTime(Date.now() + MINUTE);
    expect((await L.getL2BeatDefi()).dataSource).toBe('live');
  });

  it('remembers for a while that a record does not exist', async () => {
    const nowhere = () => L.getL2BeatTokenHistory('no-such', { range: '7d' });
    expect(await nowhere()).toBeNull();
    expect(await nowhere()).toBeNull();
    expect(asked()).toHaveLength(1);
  });

  it('stops asking after a 429, for as long as L2BEAT says', async () => {
    getFeed.mockResolvedValue(answer('', { status: 429, headers: { 'retry-after': '120' } }));
    await expect(L.getL2BeatDefi()).rejects.toMatchObject({ statusCode: 503 });
    getFeed.mockImplementation(serve);
    vi.setSystemTime(Date.now() + 110_000);
    await expect(L.getL2BeatCrops()).rejects.toMatchObject({ statusCode: 503 });
    expect(L.getL2BeatApiStatus()).toMatchObject({ waitingUntil: '2026-12-26T17:02:00.000Z', lastError: { path: '/crops/projects.json' } });
    vi.setSystemTime(Date.now() + 11_000);
    expect((await L.getL2BeatCrops()).count).toBe(1);
  });

  it('sends no more than the allowed requests a minute', async () => {
    for (let i = 0; i < L2BEAT_API_MAX_PER_MINUTE; i++) await L.getL2BeatTokenHistory(`t-${i}`);
    await expect(L.getL2BeatDefi()).rejects.toMatchObject({ statusCode: 503 });
    expect(asked()).toHaveLength(L2BEAT_API_MAX_PER_MINUTE);
    vi.setSystemTime(Date.now() + MINUTE);
    expect((await L.getL2BeatDefi()).count).toBe(1);
  });

  it('drops the answers used longest ago once they take too much memory', async () => {
    const big = JSON.stringify([{ timestamp: 1, valueUsd: 1, amount: 1, pad: 'x'.repeat(3 * 1024 * 1024) }]);
    getFeed.mockImplementation(async () => answer(big));
    for (let i = 0; i < 7; i++) await L.getL2BeatTokenHistory(`t-${i}`);
    const { cached } = L.getL2BeatApiStatus();
    expect(cached.answers).toBe(5);
    expect(cached.bytes).toBeLessThanOrEqual(cached.maxBytes);
  });

  it('refuses an answer it does not know rather than pass it on', async () => {
    for (const bad of [answer('<html>'), answer({ error: 'x' }), answer('', { status: 500 }), answer('', { status: 404 })]) {
      L._resetL2BeatApiForTests();
      getFeed.mockResolvedValue(bad);
      await expect(L.getL2BeatDefi()).rejects.toMatchObject({ name: 'L2BeatApiError', statusCode: 502 });
    }
  });
});
