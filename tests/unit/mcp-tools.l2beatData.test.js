import { describe, it, expect, vi, beforeEach } from 'vitest';
import { getFeed } from '../../src/sources/feedHttp.js';
import { UNISWAP_FACTORY, answer, serve } from '../fixtures/l2beatApi.js';

vi.mock('../../src/sources/feedHttp.js', () => ({ getFeed: vi.fn() }));

const { handleToolCall } = await import('../../mcp-tools.js');
const { _resetL2BeatApiForTests } = await import('../../src/sources/l2beatApi.js');
const raw = args => handleToolCall('get_l2beat_data', args);
const call = async args => JSON.parse((await raw(args)).content[0].text);

beforeEach(() => {
  _resetL2BeatApiForTests();
  getFeed.mockReset();
  getFeed.mockImplementation(serve);
});

describe('get_l2beat_data', () => {
  it('ranks current projects by value secured, with honest counts and attribution', async () => {
    const out = await call({ limit: 2 });
    expect(out).toMatchObject({ view: 'projects', attribution: { source: 'L2BEAT' }, total: 4, count: 2, truncated: true });
    expect(out.projects.map(p => p.id)).toEqual(['lido', 'arbitrum']);
    expect(out.projects[1]).toMatchObject({ chainId: 42161, stage: 'Stage 1', isUnderReview: true });
  });

  it('gives one project in full, by chain ID or id', async () => {
    const out = await call({ chainId: 42161 });
    expect(out.view).toBe('project');
    expect(out.project.risks[0]).toMatchObject({ value: 'None', sentiment: 'bad', regular: { value: '10d' } });
    expect(out.project.tvs.timestamp).toBe('2026-12-26T16:00:00.000Z');
    expect((await call({ project: 'op-mainnet' })).project.chainId).toBe(10);
  });

  it('thins a long history, keeps both ends, and splits the value only there', async () => {
    const out = await call({ view: 'tvs', chainId: 42161 });
    expect(out).toMatchObject({ count: 121, pointsShown: 45, range: '30d' });
    expect(out.points).toHaveLength(45);
    expect([out.points[0].totalUsd, out.points.at(-1).totalUsd]).toEqual([1000, 1120]);
    expect(out.points.at(-1).bySource).toEqual({ native: 1, canonical: 2, external: 3 });
    expect(out.points[1]).not.toHaveProperty('bySource');
    expect((await call({ view: 'tvs' })).project).toBeUndefined();
  });

  it('activity, tokens, token history and contracts', async () => {
    expect((await call({ view: 'activity' })).points.at(-1)).toEqual({ day: '2026-12-26', txCount: 130, uopsCount: 140 });
    const tokens = await call({ view: 'tokens', chainId: 42161, limit: 1 });
    expect(tokens).toMatchObject({ total: 2, count: 1, truncated: true });
    expect(tokens.tokens[0]).toMatchObject({ tokenId: 'arbitrum-USDC-1', bridgedUsing: ['Circle CCTP'] });
    expect((await call({ view: 'token_history', tokenId: 'arbitrum-ETH+', range: '7d' })).points).toHaveLength(3);
    expect((await call({ view: 'contracts', project: 'arbitrum' })).contracts).toHaveLength(1);
  });

  it('transfers per chain and per protocol', async () => {
    const chains = await call({ view: 'interop_chains' });
    expect(chains).toMatchObject({ period: '24h', total: 3 });
    expect(chains.chains[0]).toMatchObject({ name: 'Arbitrum One', inflowsUsd: 81200000, protocols: [{ name: 'CCTP v2' }] });
    expect((await call({ view: 'interop_chains', chainId: 137 })).chain.name).toBe('Polygon PoS');
    expect((await call({ view: 'interop_protocols' })).protocols[0].chains.map(c => c.name)).toEqual(['Arbitrum One', 'Solana']);
    expect((await call({ view: 'interop_protocols', project: 'nope' })).covered).toBe(false);
  });

  it('DeFi and CROPS reviews', async () => {
    expect((await call({ view: 'defi' })).projects[0]).toMatchObject({ name: 'Lido', risks: { Minting: 'Permissionless (good)' }, metrics: { 'TVL [usd]': 15125000000 } });
    expect((await call({ view: 'defi', project: 'lido' })).project.risks[0].description).toBe('Anyone can stake.');
    expect((await call({ view: 'crops' })).projects[0]).toMatchObject({ id: 'uniswapv3', inGarden: true, privacy: 'neutral' });
    expect((await call({ view: 'crops', project: 'uniswapv3' })).project.crops.security.points).toEqual(['a point']);
    expect((await call({ view: 'crops_address', chainId: 1, address: UNISWAP_FACTORY })).matches[0].id).toBe('uniswapv3');
  });

  it('says plainly when L2BEAT does not cover something, and names a missing argument', async () => {
    expect(await call({ chainId: 424243 })).toMatchObject({ covered: false, attribution: { source: 'L2BEAT' } });
    for (const args of [{ view: 'tokens' }, { view: 'token_history' }, { view: 'crops_address', chainId: 1 }, { view: 'nope' }, { view: 'toString' },
      { view: 'activity', range: '7d' }, { range: '2d' }, { chainId: 'abc' }]) {
      expect([args, (await raw(args)).isError]).toEqual([args, true]);
    }
  });

  it('reports a failed read as an error', async () => {
    getFeed.mockResolvedValue(answer('', { status: 500 }));
    const res = await raw({ view: 'defi' });
    expect(res.isError).toBe(true);
    expect(JSON.parse(res.content[0].text).message).toBe('L2BEAT answered HTTP 500');
  });
});
