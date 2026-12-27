import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getFeed } from '../../../src/sources/feedHttp.js';
import { MIDNIGHT, NOW, answer, collectAll, serve } from '../../fixtures/l2beatData.js';

vi.mock('../../../src/sources/feedHttp.js', () => ({ getFeed: vi.fn() }));

const L = await import('../../../src/sources/l2beatData.js');
const asked = () => getFeed.mock.calls.map(([url]) => url.replace('https://api.ethbeat.org/v1', ''));
const collect = () => collectAll(L.collectNext);
const HOUR = 3600 * 1000;
const DAY = 86400;
const later = ms => vi.setSystemTime(Date.now() + ms);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW * 1000 });
  L._resetL2BeatDataForTests();
  getFeed.mockReset();
  getFeed.mockImplementation(serve);
});
afterEach(() => vi.useRealTimers());

describe('the collector', () => {
  it('reads the shared datasets first, then project by project, largest value secured first', async () => {
    await collect();
    expect(asked()).toEqual([
      '/projects', '/tvs?range=max', '/activity?range=max', '/interop/chains', '/interop/protocols', '/defi/projects', '/crops/projects.json',
      '/tvs/arbitrum?range=max', '/activity/arbitrum?range=max', '/project/arbitrum/tokens', '/project/arbitrum/contracts',
      '/tvs/aevo?range=max', '/activity/aevo?range=max', '/project/aevo/tokens', '/project/aevo/contracts',
      '/tvs/optimism?range=max', '/activity/optimism?range=max', '/project/optimism/tokens', '/project/optimism/contracts'
    ]);
  });

  it('collects for current layer 2s and 3s only: not archived projects, bridges or DeFi protocols', async () => {
    await collect();
    expect(asked().filter(path => /oldchain|lido|ethereum/.test(path))).toEqual([]);
    expect(L.getL2BeatDataStatus()).toMatchObject({ projects: 3, datasets: { total: 19, collected: 19, due: 0 }, requestsSent: 19 });
  });

  it('reads one dataset per call and nothing while one is being read', async () => {
    let release;
    getFeed.mockImplementationOnce(() => new Promise(resolve => { release = () => resolve(serve('https://api.ethbeat.org/v1/projects')); }));
    const first = L.collectNext();
    expect(await L.collectNext()).toBeNull();
    release();
    expect(await first).toBe('projects');
    expect(getFeed).toHaveBeenCalledTimes(1);
  });

  it('reads again only what has come due', async () => {
    await collect();
    getFeed.mockClear();
    expect(await collect()).toEqual([]);
    later(HOUR);
    expect(await collect()).toEqual(['total:value', 'total:activity', 'interop:chains', 'interop:bridges']);
    later(5 * HOUR);
    expect((await collect()).slice(0, 7)).toEqual(['projects', 'total:value', 'total:activity', 'interop:chains', 'interop:bridges', 'value:arbitrum', 'activity:arbitrum']);
  });

  it('remembers that L2BEAT has nothing for a project, and does not ask again before it is due', async () => {
    await collect();
    expect(L._slotForTests('tokens:optimism')).toMatchObject({ none: true, data: null });
    expect(L.getL2BeatTokens('optimism')).toBeNull();
    expect(L.getL2BeatHistory('optimism')).toBeNull();
    // An empty answer is "nothing" as well.
    expect(L.getL2BeatHistory('aevo').activity).toBeNull();
    later(HOUR);
    await collect();
    expect(asked().filter(path => path === '/project/optimism/tokens')).toHaveLength(1);
  });

  it('keeps the last copy when a read fails, and tries that dataset again later while the others go on', async () => {
    await collect();
    const before = L.getL2BeatInteropChains();
    later(HOUR);
    getFeed.mockImplementation(async url => (url.endsWith('/interop/chains') ? answer('', { status: 500 }) : serve(url)));
    expect(await collect()).toEqual(['total:value', 'total:activity', 'interop:chains', 'interop:bridges']);
    expect(L.getL2BeatInteropChains()).toEqual(before);
    expect(L.getL2BeatDataStatus().lastError).toMatchObject({ dataset: 'interop:chains', message: 'HTTP 500' });
    later(20 * 1000);
    expect(await collect()).toEqual([]);
    later(20 * 1000);
    getFeed.mockImplementation(serve);
    expect(await collect()).toEqual(['interop:chains']);
    expect(L.getL2BeatInteropChains().collectedAt).not.toBe(before.collectedAt);
  });

  it('does not take an answer of an unknown shape for data', async () => {
    getFeed.mockImplementation(async url => (url.endsWith('/v1/projects') ? answer({ nope: true }) : serve(url)));
    await collect();
    expect(L._slotForTests('projects')).toBeUndefined();
    expect(L.getL2BeatDataStatus().lastError.message).toMatch(/unknown shape/);
  });

  it('reads how long a 429 asks it to wait, in seconds or as a date, and keeps to all of it', () => {
    const now = NOW * 1000;
    expect(L.retryAfterMs('3600', now)).toBe(3600 * 1000);
    expect(L.retryAfterMs(new Date(now + 2 * HOUR).toUTCString(), now)).toBe(2 * HOUR);
    // Nothing stated, nonsense, or a time that has passed: a minute. Never less.
    expect([null, '', 'soon', '0', '5', new Date(now - HOUR).toUTCString()].map(v => L.retryAfterMs(v, now))).toEqual(Array(6).fill(60 * 1000));
    // Only a header that makes no sense is cut: to a day.
    expect(L.retryAfterMs('99999999', now)).toBe(24 * HOUR);
  });

  it('waits the full hour a 429 asks for, also when it names a date', async () => {
    getFeed.mockResolvedValueOnce(answer('', { status: 429, headers: { 'retry-after': new Date(NOW * 1000 + HOUR).toUTCString() } }));
    expect(await collect()).toEqual(['projects']);
    later(59 * 60 * 1000);
    expect(await L.collectNext()).toBeNull();
    expect(getFeed).toHaveBeenCalledTimes(1);
    later(61 * 1000);
    expect(await L.collectNext()).toBe('projects');
  });

  it('stops asking for as long as L2BEAT says when it answers 429', async () => {
    getFeed.mockResolvedValueOnce(answer('', { status: 429, headers: { 'retry-after': '90' } }));
    expect(await collect()).toEqual(['projects']);
    expect(L.getL2BeatDataStatus().waitingUntil).toBe(new Date((NOW + 90) * 1000).toISOString());
    later(60 * 1000);
    expect(await L.collectNext()).toBeNull();
    later(31 * 1000);
    expect(await L.collectNext()).toBe('projects');
    expect(L._slotForTests('projects').data.projects).toHaveLength(6);
  });

  it('does not start while a test holds it, and stops cleanly', () => {
    L.startL2BeatCollector();
    expect(L.getL2BeatDataStatus().collecting).toBe(false);
    L.stopL2BeatCollector();
    expect(getFeed).not.toHaveBeenCalled();
  });
});

describe('history', () => {
  it('is read in full the first time: a point per day and the newest reading', async () => {
    await collect();
    const { valueSecured: v, activity: a, project } = L.getL2BeatHistory('arbitrum', { range: 'max' });
    expect(project).toEqual({ id: 'arbitrum', name: 'Arbitrum One', chainId: 42161, url: 'https://ethbeat.org/layer2s/projects/arbitrum' });
    expect(v).toMatchObject({ count: 401, collectedAt: new Date(NOW * 1000).toISOString() });
    expect(v.timestamps.slice(-2)).toEqual([MIDNIGHT, NOW]);
    // To the cent, in columns.
    expect([v.totalUsd.at(-1), v.bySource.external.at(-1), v.byAsset.other.at(-1), v.ethPriceUsd.at(-1)]).toEqual([1500.12, 1497, 1491, 1692.36]);
    expect(Object.keys(v.bySource)).toEqual(['native', 'canonical', 'external']);
    expect(Object.keys(v.byAsset)).toEqual(['stablecoins', 'eth', 'btc', 'other', 'publicRwa', 'restrictedRwa']);
    expect(a).toMatchObject({ count: 401 });
    expect([a.transactions.at(-1), a.userOperations.at(-1)]).toEqual([1500, 1510]);
  });

  it('then merges the last 30 days in: days only, the old newest reading replaced by the new one', async () => {
    await collect();
    getFeed.mockClear();
    later(26 * HOUR);
    await collect();
    expect(asked()).toContain('/tvs/arbitrum?range=30d');
    // Only what they had nothing for is asked for in full again.
    expect(asked().filter(path => path.includes('range=max'))).toEqual(['/activity/aevo?range=max', '/tvs/optimism?range=max', '/activity/optimism?range=max']);
    const { valueSecured: v } = L.getL2BeatHistory('arbitrum', { range: 'max' });
    // One more day, and the reading of now; yesterday's 16:00 reading and the six-hourly points are gone.
    expect(v.count).toBe(402);
    expect(v.timestamps.slice(-3)).toEqual([MIDNIGHT, MIDNIGHT + DAY, NOW + 26 * 3600]);
    expect(v.timestamps.slice(0, -1).every(t => t % DAY === 0)).toBe(true);
    // A day inside the 30 carries the newer figure; one before them is as it was.
    expect(v.totalUsd[v.timestamps.indexOf(MIDNIGHT)]).toBeGreaterThan(2000);
    expect(v.totalUsd[0]).toBe(1000.12);
  });

  it('is read in full again after a week', async () => {
    await collect();
    getFeed.mockClear();
    later(7 * 24 * HOUR);
    await collect();
    expect(asked()).toContain('/tvs/arbitrum?range=max');
    expect(asked()).not.toContain('/tvs/arbitrum?range=30d');
  });

  it('is not answered before both value and activity have been read once, however often one of them fails', async () => {
    getFeed.mockImplementation(async url => (url.includes('/activity/arbitrum') ? answer('', { status: 500 }) : serve(url)));
    await collect();
    expect(L._slotForTests('value:arbitrum').data.timestamps).toHaveLength(401);
    // Value is there, activity is not known yet: "pending", not a history without activity.
    expect(() => L.getL2BeatHistory('arbitrum')).toThrow(expect.objectContaining({ statusCode: 503 }));
    later(60 * 1000);
    await collect();
    expect(() => L.getL2BeatHistory('arbitrum')).toThrow(/not been collected yet/);
    getFeed.mockImplementation(serve);
    later(5 * 60 * 1000);
    await collect();
    expect(L.getL2BeatHistory('arbitrum')).toMatchObject({ valueSecured: { count: 31 }, activity: { count: 31 } });
    // Read and found empty is an answer: Aevo has value and no activity.
    expect(L.getL2BeatHistory('aevo')).toMatchObject({ valueSecured: { count: 31 }, activity: null });
  });

  it('cuts to the period asked for, counted back from the newest reading', async () => {
    await collect();
    expect(L.getL2BeatHistory('42161').range).toBe('30d');
    expect(L.getL2BeatHistory('42161').valueSecured.count).toBe(31);
    expect(L.getL2BeatHistory('arbitrum', { range: '90d' }).activity.count).toBe(91);
    expect(L.getL2BeatHistory(null, { range: '1y' }).valueSecured.count).toBe(366);
    expect(L.getL2BeatHistory(null)).not.toHaveProperty('project');
  });
});

describe('readers', () => {
  it('say "not collected yet" until the collector has been there, and never ask L2BEAT themselves', async () => {
    for (const read of [() => L.getL2BeatProjects(), () => L.getL2BeatHistory(null), () => L.getL2BeatHistory('arbitrum'), () => L.getL2BeatTokens('arbitrum'),
      () => L.getL2BeatInteropChains(), () => L.getL2BeatInteropBridges(), () => L.getL2BeatDefiReviews(), () => L.getL2BeatCropsReviews('uniswapv3')]) {
      expect(read).toThrow(expect.objectContaining({ name: 'L2BeatDataUnavailable', statusCode: 503 }));
    }
    await L.collectNext();
    expect(L.getL2BeatProjects().count).toBe(6);
    expect(() => L.getL2BeatHistory('arbitrum')).toThrow(/not been collected yet/);
    expect(getFeed).toHaveBeenCalledTimes(1);
  });

  it('list every project they track, with our chain ID and their page', async () => {
    await collect();
    const all = L.getL2BeatProjects();
    expect(all).toMatchObject({ attribution: { source: 'L2BEAT' }, collectedAt: new Date(NOW * 1000).toISOString(), count: 6 });
    expect(all.projects.find(p => p.id === 'arbitrum')).toEqual({
      id: 'arbitrum', slug: 'arbitrum', name: 'Arbitrum One', chainId: 42161, url: 'https://ethbeat.org/layer2s/projects/arbitrum',
      layer: 'layer2', type: 'Optimistic Rollup', stage: 'Stage 1', hostChain: 'Ethereum', isArchived: false, isUnderReview: true,
      valueSecuredUsd: 7205267125.54, change7d: -0.0199
    });
    // Aevo's chain ID is another network's in our registry.
    expect(all.projects.find(p => p.id === 'aevo').chainId).toBeNull();
    expect(L.getL2BeatProjects({ archived: true }).projects.map(p => p.id)).toEqual(['oldchain']);
    expect(L.getL2BeatProjects({ archived: false, layer: 'layer2', type: 'optimistic rollup' }).projects.map(p => p.id)).toEqual(['optimism', 'arbitrum']);
  });

  it('find a project by id, page slug or chain ID, and have nothing for what is not collected', async () => {
    await collect();
    expect(L.getL2BeatContracts('op-mainnet')).toBeNull();
    expect(L.getL2BeatTokens('10')).toBeNull();
    for (const ref of ['nothing', 'oldchain', '424242', 'lido', '2999']) expect([ref, L.getL2BeatTokens(ref), L.getL2BeatHistory(ref)]).toEqual([ref, null, null]);
    // Not chain IDs: a leading zero, zero, and a number too large to be exact.
    for (const ref of ['042161', '0', '00', '42161000000000000001', '9007199254740993']) {
      expect([ref, L.getL2BeatTokens(ref), L.getL2BeatInteropChain(ref)]).toEqual([ref, null, null]);
    }
    expect(L.getL2BeatInteropChain(42161).chain.id).toBe('arbitrum');
  });

  it('give tokens largest first and contracts, in our fields', async () => {
    await collect();
    const tokens = L.getL2BeatTokens('arbitrum');
    expect(tokens).toMatchObject({ count: 2, asOf: new Date(NOW * 1000).toISOString(), project: { chainId: 42161 } });
    expect(tokens.tokens[0]).toEqual({
      id: 'arbitrum-USDC-1', symbol: 'USDC', name: 'USD Coin', source: 'external', category: 'stablecoin', valueUsd: 1927, amount: 1927, priceUsd: 0.999633,
      isGasToken: false, isAssociated: false, bridges: ['Circle CCTP'], warning: 'Check the issuer.',
      addresses: [{ address: '0xaf88d065e77c8cC2239327C5EDb3A432268e5831', chain: 'arbitrum' }]
    });
    expect(tokens.tokens[1]).toMatchObject({ symbol: 'ARB', isAssociated: true, bridges: [], warning: null, addresses: [] });
    expect(L.getL2BeatContracts(42161)).toMatchObject({ count: 1, contracts: [{ name: 'SequencerInbox', address: '0x1c479675ad559DC151F6Ec7ed3FbF8ceE79582B6', chain: 'ethereum' }] });
    expect(L.getL2BeatTokens('aevo')).toMatchObject({ count: 0, tokens: [] });
  });

  it('give transfers per chain and per bridge with our chain IDs', async () => {
    await collect();
    const chains = L.getL2BeatInteropChains();
    expect(chains).toMatchObject({ period: '24h', periodEnd: new Date(NOW * 1000).toISOString(), count: 3 });
    expect(chains.chains[0]).toEqual({
      id: 'arbitrum', name: 'Arbitrum One', chainId: 42161, volumeUsd: 137500000, transfers: 29090, inflowsUsd: 81200000, outflowsUsd: 56300000,
      avgTransferSeconds: 2640, bridges: [{ id: 'cctpv2', name: 'CCTP v2', volumeUsd: 71439185, transfers: 9735 }]
    });
    expect(chains.chains.map(c => c.chainId)).toEqual([42161, 137, null]);
    expect(L.getL2BeatInteropChain('137').chain.name).toBe('Polygon PoS');
    expect(L.getL2BeatInteropChain('solana').chain.avgTransferSeconds).toBeNull();
    expect(L.getL2BeatInteropChain('8453')).toBeNull();
    const { bridges } = L.getL2BeatInteropBridges();
    expect(bridges[0]).toMatchObject({ id: 'cctpv2', group: null, volumeUsd: 211766338.38, avgTransferSeconds: 282, avgTransferSecondsByDirection: null });
    expect(bridges[0].chains.map(c => [c.name, c.chainId])).toEqual([['Arbitrum One', 42161], ['Solana', null]]);
    expect(bridges[1]).toMatchObject({
      group: 'canonical', avgTransferSeconds: null,
      avgTransferSecondsByDirection: [{ direction: 'L1 -> L2', seconds: 74 }, { direction: 'L2 -> L1', seconds: 1072138 }], chains: [{ chainId: 1 }]
    });
    expect(bridges[2]).toMatchObject({ avgTransferSeconds: null, avgTransferSecondsByDirection: null });
  });

  it('give the DeFi and CROPS reviews, all or one', async () => {
    await collect();
    expect(L.getL2BeatDefiReviews()).toMatchObject({ count: 1, attribution: { source: 'L2BEAT' } });
    expect(L.getL2BeatDefiReviews('lido').project).toEqual({
      id: 'lido', slug: 'lido', name: 'Lido', category: 'Liquid Staking', isUnderReview: false,
      tokens: [{ symbol: 'stETH', name: 'Liquid staked Ether 2.0', address: '0xae7ab96520DE3A18E5e111B5EaAb095312D7fE84', chain: 'ethereum' }],
      risks: [{ key: 'minting', name: 'Minting', value: 'Permissionless', detail: 'gated', sentiment: 'good', description: 'Anyone can stake.' }],
      metrics: [{ key: 'tvl', name: 'TVL', unit: 'usd', value: 15124981760, at: new Date(NOW * 1000).toISOString(), isEstimated: false }]
    });
    expect(L.getL2BeatDefiReviews('nothing')).toBeNull();
    const crops = L.getL2BeatCropsReviews();
    expect(crops).toMatchObject({ count: 1, reviewedAt: new Date(NOW * 1000).toISOString(), commit: 'abc', attestations: { chainId: 1 } });
    const { project } = L.getL2BeatCropsReviews('uniswapv3');
    expect(project).toMatchObject({ name: 'Uniswap v3', url: 'https://ethbeat.org/defi/projects/uniswapv3', inGarden: true });
    expect(project.review.privacy).toEqual({ sentiment: 'neutral', status: 'reviewed', found: ['a point'], missing: [], alsoConsidered: ['also this'], notReviewed: [], license: null });
    expect(project.review.openSource.license).toEqual({ name: 'Business Source License 1.1', spdxId: 'BUSL-1.1', url: 'https://spdx.org/licenses/BUSL-1.1.html' });
  });
});

describe('the copy on disk', () => {
  let dir;
  beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), 'l2beat-copy-')); });
  // The writes are not awaited by the collector: wait for them, or one lands in the directory while it is removed.
  afterEach(async () => {
    await L._savedForTests();
    await rm(dir, { recursive: true, force: true, maxRetries: 3 });
  });

  it('lets a restart go on from what was collected, reading only what is due', async () => {
    L._resetL2BeatDataForTests({ dir });
    await collect();
    await L._savedForTests();
    expect((await readdir(dir)).sort()).toEqual(expect.arrayContaining(['projects.json', 'value_arbitrum.json', 'reviews_crops.json']));
    expect(await readdir(dir)).toHaveLength(19);
    const before = L.getL2BeatHistory('arbitrum', { range: 'max' });

    // A broken file and one from the future are left out.
    await writeFile(join(dir, 'tokens_arbitrum.json'), '{ not json');
    await writeFile(join(dir, 'contracts_arbitrum.json'), JSON.stringify({ format: 1, key: 'contracts:arbitrum', slot: { at: Date.now() + HOUR, data: { contracts: [] } } }));
    L._resetL2BeatDataForTests({ dir });
    getFeed.mockClear();
    await L._loadSavedForTests();
    expect(L.getL2BeatHistory('arbitrum', { range: 'max' })).toEqual(before);
    later(2 * HOUR);
    expect(await collect()).toEqual(['total:value', 'total:activity', 'interop:chains', 'interop:bridges', 'tokens:arbitrum', 'contracts:arbitrum']);
    expect(asked()).toContain('/tvs?range=30d');
    expect(L.getL2BeatDataStatus().savedToDisk).toBe(true);
  });

  it('goes on in memory when the disk cannot be written', async () => {
    await writeFile(join(dir, 'a-file'), '');
    L._resetL2BeatDataForTests({ dir: join(dir, 'a-file', 'below') });
    expect(await L.collectNext()).toBe('projects');
    await L._savedForTests();
    expect(L.getL2BeatProjects().count).toBe(6);
    expect(L.getL2BeatDataStatus().savedToDisk).toBe(false);
  });
});
