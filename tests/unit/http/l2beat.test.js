import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest';
import { getFeed } from '../../../src/sources/feedHttp.js';
import { UNISWAP_FACTORY, answer, serve } from '../../fixtures/l2beatApi.js';

vi.mock('../../../src/sources/feedHttp.js', () => ({ getFeed: vi.fn() }));

const { buildApp } = await import('../../../index.js');
const { _resetL2BeatApiForTests } = await import('../../../src/sources/l2beatApi.js');

let app;
beforeAll(async () => { app = await buildApp({ logger: false, loadDataOnStartup: false }); });
afterAll(async () => { await app.close(); });
beforeEach(() => {
  _resetL2BeatApiForTests();
  getFeed.mockReset();
  getFeed.mockImplementation(serve);
});
const get = async url => {
  const res = await app.inject({ method: 'GET', url });
  return { status: res.statusCode, body: res.json(), headers: res.headers };
};

describe('/l2beat', () => {
  it.each([
    ['/l2beat/projects?archived=false&layer=layer2', b => b.count === 3],
    ['/l2beat/projects/42161', b => b.project.id === 'arbitrum'],
    ['/l2beat/projects/arbitrum/tokens', b => b.tokens[0].symbol === 'USDC'],
    ['/l2beat/projects/arbitrum/contracts', b => b.count === 1],
    ['/l2beat/projects/arbitrum/tvs', b => b.range === '30d' && b.count === 121],
    ['/l2beat/projects/arbitrum/activity', b => b.points[0].txCount === 100],
    ['/l2beat/tvs?category=scaling&range=1y&excludeAssociatedTokens=true', b => b.count === 121],
    ['/l2beat/activity', b => b.count === 31],
    ['/l2beat/tokens/arbitrum-ETH%2B?range=7d', b => b.tokenId === 'arbitrum-ETH+' && b.count === 3],
    ['/l2beat/interop/protocols', b => b.protocols[0].name === 'CCTP v2'],
    ['/l2beat/interop/chains', b => b.count === 3],
    ['/l2beat/interop/chains/137', b => b.chain.name === 'Polygon PoS'],
    ['/l2beat/defi', b => b.count === 1],
    ['/l2beat/defi/lido', b => b.project.name === 'Lido'],
    ['/l2beat/crops', b => b.projects[0].id === 'uniswapv3'],
    ['/l2beat/crops/uniswapv3', b => b.project.inGarden === true],
    [`/l2beat/crops/address/1/${UNISWAP_FACTORY}`, b => b.matches.length === 1],
    ['/l2beat/status', b => b.enabled === true]
  ])('%s answers with attribution', async (url, check) => {
    const { status, body } = await get(url);
    expect(status).toBe(200);
    expect(body.attribution.source).toBe('L2BEAT');
    expect(check(body)).toBe(true);
  });

  it('404 for what L2BEAT does not cover, 400 for a bad request', async () => {
    for (const url of ['/l2beat/projects/999999', '/l2beat/projects/lido/activity', '/l2beat/interop/chains/5000', '/l2beat/defi/x', '/l2beat/crops/x', '/l2beat/tokens/no-such',
      `/l2beat/crops/address/1/0x${'0'.repeat(40)}`]) {
      expect([url, (await get(url)).status]).toEqual([url, 404]);
    }
    for (const url of ['/l2beat/projects/a%20b', '/l2beat/tvs?range=2d', '/l2beat/projects/arbitrum/activity?range=7d', '/l2beat/crops/address/1/0x12', '/l2beat/defi?x=1']) {
      expect([url, (await get(url)).status]).toEqual([url, 400]);
    }
  });

  it('says when L2BEAT fails or asks to slow down', async () => {
    getFeed.mockResolvedValue(answer('', { status: 500 }));
    expect(await get('/l2beat/defi')).toMatchObject({ status: 502, body: { error: 'L2BEAT answered HTTP 500' } });
    getFeed.mockResolvedValue(answer('', { status: 429 }));
    const limited = await get('/l2beat/defi');
    expect(limited.status).toBe(503);
    expect(limited.headers['retry-after']).toBe('60');
  });
});
