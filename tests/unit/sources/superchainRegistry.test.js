import { describe, it, expect, vi, beforeEach } from 'vitest';
import { proxyFetch } from '../../../fetchUtil.js';
import {
  normalizeChainList, linkSuperchainRegistry, refreshSuperchainRegistry, superchainRegistryVersion,
  getSuperchainRegistryStatus, _setSuperchainChainsForTests, SUPERCHAIN_REGISTRY_REPO
} from '../../../src/sources/superchainRegistry.js';

vi.mock('../../../fetchUtil.js', () => ({ proxyFetch: vi.fn() }));

const LIST = [
  { name: 'BOB', identifier: 'mainnet/bob', chainId: 60808 },
  { name: 'Ethernity', identifier: 'mainnet/ethernity', chainId: 183 },
  { name: 'sepolia-devnet-2', identifier: 'sepolia-devnet-2/devnet', chainId: 420130015 }
];
const network = (chainId, repositories = []) => ({ chainId, name: `chain ${chainId}`, repositories, hardware: { status: null, identityStatus: null, sources: [], profiles: [] } });

describe('superchain-registry chain list', () => {
  beforeEach(() => {
    proxyFetch.mockReset();
    _setSuperchainChainsForTests(LIST);
  });

  it('keeps chains with a chain ID and a network/chain identifier, once each, by chain ID', () => {
    expect(normalizeChainList([
      ...LIST,
      { identifier: 'mainnet/bob-again', chainId: 60808 },
      { identifier: 'not-a-path', chainId: 5 },
      { identifier: 'mainnet/x', chainId: '7' },
      { identifier: '../../etc/x', chainId: 9 },
      null
    ])).toEqual([
      { chainId: 183, identifier: 'mainnet/ethernity', name: 'Ethernity' },
      { chainId: 60808, identifier: 'mainnet/bob', name: 'BOB' },
      { chainId: 420130015, identifier: 'sepolia-devnet-2/devnet', name: 'sepolia-devnet-2' }
    ]);
    expect(normalizeChainList({})).toEqual([]);
  });

  it('links the registry to each listed chain, with its own config file as evidence', () => {
    // As research has it: the config file's URL, no `repo`.
    const config = 'https://github.com/ethereum-optimism/superchain-registry/blob/main/superchain/configs/mainnet/ethernity.toml';
    const ethernityRow = { url: config, repo: null, kind: 'packaging', kindLabel: 'network configuration', evidence: [config] };
    const networks = [network(183, [ethernityRow]), network(60808, [{ repo: 'bob-collective/bob' }])];
    // 420130015 is a devnet the chain registry does not know: skipped.
    linkSuperchainRegistry(networks, () => null);
    const bob = networks.find(n => n.chainId === 60808);
    expect(bob.repositories.map(r => r.repo)).toEqual(['bob-collective/bob', SUPERCHAIN_REGISTRY_REPO]);
    expect(bob.repositories[1]).toMatchObject({
      kind: 'other', status: 'checked', audit: 'confirmed', source: 'superchain-registry',
      evidence: ['https://github.com/ethereum-optimism/superchain-registry/blob/main/superchain/configs/mainnet/bob.toml']
    });
    // Research already links it to Ethernity: that row stays, not doubled.
    expect(networks.find(n => n.chainId === 183).repositories).toEqual([ethernityRow]);
    expect(networks.map(n => n.chainId)).toEqual([183, 60808]);
  });

  it('recognises an existing row by its repo or any URL into the repository, and nothing else', () => {
    const rows = [
      { repo: 'Ethereum-Optimism/Superchain-Registry', url: null },
      { url: 'https://github.com/ethereum-optimism/superchain-registry' },
      { url: 'https://www.github.com/ethereum-optimism/superchain-registry.git' },
      { url: 'HTTPS://GITHUB.COM/ethereum-optimism/superchain-registry/tree/main/superchain' }
    ];
    for (const row of rows) {
      const networks = [network(60808, [row])];
      linkSuperchainRegistry(networks);
      expect(networks[0].repositories).toEqual([row]);
    }
    const other = { url: 'https://github.com/ethereum-optimism/superchain-registry-tools' };
    const networks = [network(60808, [other])];
    linkSuperchainRegistry(networks);
    expect(networks[0].repositories.map(r => r.repo ?? r.url)).toEqual([other.url, SUPERCHAIN_REGISTRY_REPO]);
  });

  it('adds a listed chain research has no row for when the chain registry names it, in chain ID order', () => {
    const networks = [network(1), network(500000000)];
    linkSuperchainRegistry(networks, id => (id === 60808 ? 'BOB' : null));
    expect(networks.map(n => n.chainId)).toEqual([1, 60808, 500000000]);
    expect(networks[1]).toMatchObject({ name: 'BOB', repositories: [{ repo: SUPERCHAIN_REGISTRY_REPO }], hardware: { profiles: [] } });
  });

  it('reads the live list, moves its version on a change, and keeps the last list when a read fails', async () => {
    const before = superchainRegistryVersion();
    proxyFetch.mockResolvedValueOnce({ ok: true, json: async () => [...LIST, { identifier: 'mainnet/new', chainId: 777 }] });
    await refreshSuperchainRegistry();
    expect(getSuperchainRegistryStatus()).toMatchObject({ source: 'live', chains: 4 });
    expect(superchainRegistryVersion()).toBe(before + 1);

    proxyFetch.mockResolvedValueOnce({ ok: false, status: 503 });
    await refreshSuperchainRegistry();
    proxyFetch.mockResolvedValueOnce({ ok: true, json: async () => [] });
    await refreshSuperchainRegistry();
    proxyFetch.mockRejectedValueOnce(new Error('timeout'));
    await refreshSuperchainRegistry();
    expect(getSuperchainRegistryStatus()).toMatchObject({ source: 'live', chains: 4 });
    expect(superchainRegistryVersion()).toBe(before + 1);

    // The same list again is no change.
    proxyFetch.mockResolvedValueOnce({ ok: true, json: async () => [...LIST, { identifier: 'mainnet/new', chainId: 777 }] });
    await refreshSuperchainRegistry();
    expect(superchainRegistryVersion()).toBe(before + 1);
  });

  it('ships a snapshot of the registry with OP Mainnet and BOB in it', async () => {
    const { readFile } = await import('node:fs/promises');
    const snapshot = JSON.parse(await readFile(new URL('../../../data/superchain-registry-fallback.json', import.meta.url), 'utf8'));
    expect(normalizeChainList(snapshot.chains)).toEqual(snapshot.chains);
    expect(snapshot.chains.map(c => c.chainId)).toEqual(expect.arrayContaining([10, 60808]));
  });
});
