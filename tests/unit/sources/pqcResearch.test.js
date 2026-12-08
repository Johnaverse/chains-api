import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

vi.mock('../../../src/sources/forumNews.js', () => ({
  getForumTopicPosts: vi.fn(async ({ chainId }) => ({ complete: forumComplete, items: [
    { title: 'EIP draft: ML-DSA precompile', url: 'https://f/1', publishedAt: '2026-12-01T00:00:00Z', forum: { id: 'ethereum', name: 'Ethereum Magicians' }, chains: [{ chainId: 1, name: 'Ethereum' }] },
    { title: 'Falcon accounts', url: 'https://f/2', publishedAt: '2026-11-01T00:00:00Z', forum: { id: 'algorand' }, chains: [{ chainId: 4160, name: 'Algorand' }] }
  ].filter(p => chainId == null || p.chains.some(c => c.chainId === chainId)) }))
}));
let forumComplete = true;
let newsDown = true;
vi.mock('../../../src/sources/web3News.js', () => ({
  getWeb3TopicPosts: vi.fn(async () => {
    if (newsDown) throw new Error('down');
    return { complete: true, items: [
      { title: 'Bitcoin quantum plan', url: 'https://n/1', publishedAt: '2026-12-05T00:00:00Z', source: { id: 'coindesk', name: 'CoinDesk' }, chains: [] },
      { title: 'Ethereum PQ roadmap', url: 'https://n/2', publishedAt: '2026-12-03T00:00:00Z', source: { id: 'ef', name: 'EF blog' }, chains: [{ chainId: 1, name: 'Ethereum' }] }
    ] };
  })
}));

const {
  PQC_STATUSES, PQC_TERMS, getPqcStatus, listPqcNetworks, getRecentPqcPosts, getPqcDiscussions, getPqcResearchInfo, _setPqcResearchForTests
} = await import('../../../src/sources/pqcResearch.js');
const { filterChainsByPqc } = await import('../../../src/store/queries.js');

const scheme = (name, family, use, stage) => ({ scheme: name, family, use, stage });
const DATA = {
  updatedAt: '2026-12-08T00:00:00Z',
  networks: [
    { network: 'Algorand', chainIds: [4160], status: 'supported', summary: 'Falcon accounts', since: '2026-08', schemes: [scheme('Falcon-1024', 'lattice', 'accounts', 'mainnet')], evidence: [{ url: 'https://a', date: '2026-08-12', title: 'release' }] },
    { network: 'Ethereum', chainIds: [1, 11155111], status: 'planned', summary: 'EIPs', schemes: [scheme('XMSS', 'hash-based', 'consensus', 'planned'), scheme('ML-DSA', 'lattice', 'precompile', 'planned')], evidence: [] },
    { network: 'Bitcoin', chainIds: [], status: 'planned', summary: 'BIP-360', schemes: [scheme('hash-based', 'hash-based', 'vault', 'planned')], evidence: [] },
    // A weaker claim on chain 1 never overrides the stronger one.
    { network: 'Ethereum mirror', chainIds: [1], status: 'discussed', schemes: [], evidence: [] },
    { network: 'Bad', chainIds: [5], status: 'nonsense' },
    { network: 'KyberSwap only', chainIds: [7], status: 'not_supported', summary: 'Kyber here is KyberSwap', schemes: [], evidence: [] }
  ],
  // The website screen: 7 is claimed by a network above, 8 is not.
  screened: { checkedAt: '2026-12-09T00:00:00Z', basis: 'Nothing found', chainIds: [7, 8] }
};

let dir;
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'pqc-'));
  writeFileSync(join(dir, 'pqc.json'), JSON.stringify(DATA));
  _setPqcResearchForTests(join(dir, 'pqc.json'));
});
afterAll(() => {
  _setPqcResearchForTests();
  rmSync(dir, { recursive: true, force: true });
});

describe('PQC research', () => {
  it('gives a chain its network block, and unknown otherwise', () => {
    const a = getPqcStatus(4160);
    expect(a).toMatchObject({ status: 'supported', network: 'Algorand', checkedAt: '2026-12-08T00:00:00Z' });
    expect(a.schemes[0]).toEqual({ scheme: 'Falcon-1024', family: 'lattice', use: 'accounts', stage: 'mainnet' });
    expect(getPqcStatus(11155111).network).toBe('Ethereum');
    expect(getPqcStatus(1).status).toBe('planned');
    expect(getPqcStatus(5).status).toBe('unknown');
    expect(getPqcStatus(424242)).toMatchObject({ status: 'unknown', network: null, schemes: [], evidence: [] });
  });

  it('marks reviewed chains with nothing found not_supported, a network entry first', () => {
    expect(getPqcStatus(7)).toMatchObject({ status: 'not_supported', network: 'KyberSwap only', summary: 'Kyber here is KyberSwap' });
    expect(getPqcStatus(8)).toMatchObject({ status: 'not_supported', network: null, summary: 'Nothing found', checkedAt: '2026-12-09T00:00:00Z' });
  });

  it('returns copies', () => {
    getPqcStatus(4160).schemes[0].scheme = 'x';
    expect(getPqcStatus(4160).schemes[0].scheme).toBe('Falcon-1024');
  });

  it('lists networks strongest first, with non-EVM ones, filtered by status or scheme', () => {
    expect(listPqcNetworks().map(n => n.network)).toEqual(['Algorand', 'Bitcoin', 'Ethereum', 'Ethereum mirror']);
    expect(PQC_STATUSES).toContain('not_supported');
    expect(listPqcNetworks({ status: 'planned' }).map(n => n.network)).toEqual(['Bitcoin', 'Ethereum']);
    expect(listPqcNetworks({ scheme: 'falcon' }).map(n => n.network)).toEqual(['Algorand']);
    expect(listPqcNetworks({ scheme: 'hash-based' }).map(n => n.network)).toEqual(['Bitcoin', 'Ethereum']);
    expect(listPqcNetworks({ status: 'not_supported' }).map(n => n.network)).toEqual(['KyberSwap only']);
    expect(getPqcResearchInfo()).toEqual({
      loaded: true, updatedAt: '2026-12-08T00:00:00Z', networks: 5,
      chains: { supported: 1, planned: 2, not_supported: 2 }
    });
    expect(PQC_STATUSES).toContain('unknown');
  });

  it('filters chain projections on pqcStatus', () => {
    const chains = [{ chainId: 1, pqcStatus: 'planned' }, { chainId: 2, pqcStatus: 'unknown' }];
    expect(filterChainsByPqc(chains, 'planned')).toEqual([chains[0]]);
    expect(filterChainsByPqc(chains, undefined)).toBe(chains);
  });

  it('matches post-quantum posts only', () => {
    for (const t of ['Post-Quantum roadmap', 'quantum-resistant accounts', 'Falcon-512 verifier', 'SLH-DSA precompile', 'BIP-360 P2QRH', 'Kyber KEM']) {
      expect(PQC_TERMS.test(t), t).toBe(true);
    }
    for (const t of ['Gas limit increase', 'Quantum of solace', 'Falcon Finance launch', 'KyberSwap listing']) {
      expect(PQC_TERMS.test(t), t).toBe(false);
    }
  });

  it('collects recent PQC posts and survives a feed that is down', async () => {
    newsDown = true;
    const posts = await getRecentPqcPosts(1);
    expect(posts).toEqual([{ kind: 'forum', from: 'Ethereum Magicians', title: 'EIP draft: ML-DSA precompile', url: 'https://f/1', publishedAt: '2026-12-01T00:00:00Z' }]);
  });

  it('groups every PQC post by chain, busiest first, with the reviewed status', async () => {
    newsDown = false;
    const d = await getPqcDiscussions({ limit: 1 });
    expect(d).toMatchObject({ complete: true, totalPosts: 4, unattributed: 1, count: 2 });
    expect(d.chains[0]).toMatchObject({ chainId: 1, name: 'Ethereum', pqcStatus: 'planned', total: 2, forum: 1, news: 1, latestAt: '2026-12-03T00:00:00Z' });
    expect(d.chains[0].posts).toHaveLength(1);
    expect(d.chains[1]).toMatchObject({ chainId: 4160, pqcStatus: 'supported', total: 1 });
    const recent = await getPqcDiscussions({ since: '2026-12-02T00:00:00Z' });
    expect(recent).toMatchObject({ totalPosts: 2, unattributed: 1, count: 1 });
    newsDown = true;
    expect((await getPqcDiscussions()).complete).toBe(false);
    newsDown = false;
    forumComplete = false;
    expect((await getPqcDiscussions()).complete).toBe(false);
    forumComplete = true;
  });
});
