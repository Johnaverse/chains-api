import { describe, it, expect, vi, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import { getFeed } from '../../../src/sources/feedHttp.js';
import { NOW, collectAll, serve } from '../../fixtures/l2beatData.js';

vi.mock('../../../src/sources/feedHttp.js', () => ({ getFeed: vi.fn() }));

const { buildApp } = await import('../../../index.js');
const L = await import('../../../src/sources/l2beatData.js');

let app;
beforeAll(async () => { app = await buildApp({ logger: false, loadDataOnStartup: false }); });
afterAll(async () => { await app.close(); });
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW * 1000 });
  L._resetL2BeatDataForTests();
  getFeed.mockReset();
  getFeed.mockImplementation(serve);
});
afterEach(() => vi.useRealTimers());
const get = async url => {
  const res = await app.inject({ method: 'GET', url });
  return { status: res.statusCode, body: res.json(), headers: res.headers };
};

const ROUTES = [
  ['/scaling/projects?archived=false&layer=layer2', b => b.count === 3],
  ['/scaling/history', b => b.range === '30d' && b.valueSecured.count === 31 && b.activity.transactions.length === 31],
  ['/scaling/history?range=max', b => b.valueSecured.totalUsd.length === 401],
  ['/scaling/42161/history?range=90d', b => b.project.id === 'arbitrum' && b.valueSecured.bySource.external.length === 91],
  ['/scaling/arbitrum/tokens', b => b.tokens[0].symbol === 'USDC'],
  ['/scaling/arbitrum/contracts', b => b.count === 1],
  ['/interop/chains', b => b.count === 3 && b.chains[1].chainId === 137],
  ['/interop/chains/137', b => b.chain.id === 'polygonpos'],
  ['/interop/chains/solana', b => b.chain.chainId === null],
  ['/interop/bridges', b => b.bridges[0].chains[0].chainId === 42161],
  ['/reviews/defi', b => b.projects[0].risks[0].detail === 'gated'],
  ['/reviews/defi/lido', b => b.project.name === 'Lido'],
  ['/reviews/crops', b => b.commit === 'abc' && b.projects[0].review.privacy.sentiment === 'neutral'],
  ['/reviews/crops/uniswapv3', b => b.project.inGarden === true]
];

describe('L2BEAT data routes', () => {
  it.each(ROUTES)('%s answers from the copy, with attribution and when it was collected', async (url, ok) => {
    await collectAll(L.collectNext);
    const { status, body } = await get(url);
    expect(status).toBe(200);
    expect(body.attribution).toMatchObject({ source: 'L2BEAT', url: 'https://ethbeat.org' });
    expect(JSON.stringify(body)).toContain(`"collectedAt":"${new Date(NOW * 1000).toISOString()}"`);
    expect(ok(body)).toBe(true);
  });

  it('never ask L2BEAT: not while the copy is empty, and not for something it does not hold', async () => {
    for (const [url] of ROUTES) {
      const { status, body, headers } = await get(url);
      expect([url, status, headers['retry-after']]).toEqual([url, 503, '120']);
      expect(body.error).toMatch(/not been collected yet/);
    }
    expect(getFeed).not.toHaveBeenCalled();
    await collectAll(L.collectNext);
    getFeed.mockClear();
    for (const url of [...ROUTES.map(([path]) => path), '/scaling/base/tokens', '/scaling/history?range=1y', '/reviews/crops/tornado']) await get(url);
    expect(getFeed).not.toHaveBeenCalled();
  });

  it.each([
    ['/scaling/424243/history', 'L2BEAT has no history for this project (it is collected for current layer 2s and layer 3s)'],
    ['/scaling/lido/history', 'L2BEAT has no history for this project (it is collected for current layer 2s and layer 3s)'],
    ['/scaling/optimism/tokens', 'L2BEAT has none for this project (collected for current layer 2s and layer 3s)'],
    ['/scaling/oldchain/contracts', 'L2BEAT has none for this project (collected for current layer 2s and layer 3s)'],
    ['/interop/chains/8453', 'L2BEAT does not measure transfers for this chain'],
    ['/reviews/defi/nothing', 'L2BEAT has not assessed this protocol'],
    ['/reviews/crops/nothing', 'L2BEAT has not reviewed this protocol']
  ])('%s is 404 when L2BEAT has nothing', async (url, error) => {
    await collectAll(L.collectNext);
    expect(await get(url)).toMatchObject({ status: 404, body: { error } });
  });

  it.each([
    '/scaling/history?range=7d', '/scaling/history?nope=1', '/scaling/arbitrum/history?range=2d', '/scaling/a%20b/tokens',
    '/scaling/projects?layer=layer9', '/interop/chains/a%2Fb', '/reviews/defi?x=1'
  ])('%s is refused', async url => {
    expect((await get(url)).status).toBe(400);
  });

  it('are gone under their old address', async () => {
    for (const url of ['/l2beat/projects', '/l2beat/tvs', '/l2beat/interop/chains', '/l2beat/status']) expect((await get(url)).status).toBe(404);
  });

  it('leave /scaling/:id to the chain record', async () => {
    expect(await get('/scaling/abc')).toMatchObject({ status: 400 });
    expect(await get('/scaling/999999999')).toMatchObject({ status: 404, body: { error: 'Chain not found' } });
  });

  it('/scaling/status says how far the collection is', async () => {
    expect((await get('/scaling/status')).body.collector).toMatchObject({ enabled: true, collecting: false, datasets: { total: 7, collected: 0, due: 7 }, lastError: null });
    await collectAll(L.collectNext);
    const { collector } = (await get('/scaling/status')).body;
    expect(collector).toMatchObject({ projects: 3, datasets: { total: 19, collected: 19, due: 0 }, requestsSent: 19, savedToDisk: false });
    expect(collector.lastCollectedAt).toBe(new Date(NOW * 1000).toISOString());
  });
});
