import { describe, it, expect } from 'vitest';
import { indexData, indexWeb3IconsSource } from '../../../src/store/indexer.js';
import { applyDataToCache } from '../../../src/store/cache.js';
import { getChainById, _resetGetAllChainsCacheForTests } from '../../../src/store/queries.js';

const variants = ['branded', 'mono', 'background'];
const net = (chainId, icon, name, extra = {}) => ({ chainId, id: icon, dir: 'networks', icon, name, shortName: name, variants, ...extra });
const icons = (networks, source = 'live') => ({ source, fetchedAt: '2026-12-02T00:00:00.000Z', networks });
const index = (chains, networks) => indexData(null, null, chains, null, null, null, icons(networks));
const svg = (variant, icon, dir = 'networks') => expect.stringMatching(new RegExp(`/svgs/${dir}/${variant}/${icon}\\.svg$`));

describe('indexer — web3icons integration', () => {
  it('attaches the listed icon by chain ID and records the source', () => {
    const indexed = index(
      [{ chainId: 1, name: 'Ethereum Mainnet' }, { chainId: 8453, name: 'Base' }],
      [net(8453, 'base', 'Base'), net(999999, 'nowhere', 'Nowhere')]
    );

    expect(indexed.byChainId[8453].icon).toEqual({
      id: 'base',
      url: svg('branded', 'base'),
      variants: { branded: svg('branded', 'base'), mono: svg('mono', 'base'), background: svg('background', 'base') },
      source: 'web3icons'
    });
    expect(indexed.byChainId[8453].sources).toContain('web3icons');
    expect(indexed.byChainId[1].icon).toBeUndefined();
    expect(indexed.byChainId[1].sources ?? []).not.toContain('web3icons');
  });

  it('uses the first listed variant as the icon URL', () => {
    const indexed = index([{ chainId: 8453, name: 'Base' }], [net(8453, 'base', 'Base', { variants: ['mono'] })]);
    expect(indexed.byChainId[8453].icon.url).toEqual(svg('mono', 'base'));
    expect(Object.keys(indexed.byChainId[8453].icon.variants)).toEqual(['mono']);
  });

  it('refuses an icon whose network is a different one under the same chain ID', () => {
    const indexed = index(
      [{ chainId: 10001, name: 'Smart Bitcoin Cash Testnet', shortName: 'smartbchtest' }],
      [net(10001, 'ethereum-pow', 'EthereumPoW')]
    );
    expect(indexed.byChainId[10001].icon).toBeUndefined();
    expect(indexed.byChainId[10001].sources ?? []).not.toContain('web3icons');
  });

  it('accepts a renamed network whose names still share the start of a word', () => {
    const indexed = index([{ chainId: 66, name: 'OKXChain Mainnet', shortName: 'okt' }], [net(66, 'okex', 'OKX Chain')]);
    expect(indexed.byChainId[66].icon.id).toBe('okex');
  });

  it('links a token-backed icon under the tokens directory', () => {
    const indexed = index([{ chainId: 109, name: 'Shibarium' }], [net(109, 'SHIB', 'Shibarium', { id: 'shibarium', dir: 'tokens', variants: ['branded'] })]);
    expect(indexed.byChainId[109].icon).toMatchObject({ id: 'SHIB', url: svg('branded', 'SHIB', 'tokens') });
  });

  it('accepts a renamed network known by the new name only through a registry alias', () => {
    const graph = { networks: [{ id: 'klaytn', fullName: 'Klaytn Mainnet', shortName: 'Klaytn', caip2Id: 'eip155:8217', aliases: ['kaia', 'evm-8217'] }] };
    const indexed = indexData(graph, null, [{ chainId: 8217, name: 'Klaytn Mainnet Cypress', shortName: 'cypress' }], null, null, null, icons([net(8217, 'kaia', 'Kaia')]));
    expect(indexed.byChainId[8217].icon.id).toBe('kaia');
  });

  it('does not let DefiLlama vouch for another network under a reused chain ID', () => {
    const llama = { source: 'live', fetchedAt: null, chains: [{ chainId: 42, name: 'LUKSO', aliases: [] }, { chainId: 10, name: 'OP Mainnet', aliases: ['Optimism'] }] };
    const indexed = indexData(null, null, [{ chainId: 42, name: 'Kovan', shortName: 'kov' }, { chainId: 10, name: 'OP Mainnet', shortName: 'oeth' }],
      null, null, llama, icons([net(42, 'lukso', 'LUKSO'), net(10, 'optimism', 'Optimism')]));
    expect(indexed.byChainId[42].defillama.name).toBe('LUKSO');
    expect(indexed.byChainId[42].icon).toBeUndefined();
    // A DefiLlama alias that agrees with the registry's name still counts.
    expect(indexed.byChainId[10].icon.id).toBe('optimism');
  });

  it('takes, of two entries for one chain ID, the first whose name agrees', () => {
    const indexed = index(
      [{ chainId: 17777, name: 'EOS EVM Network', shortName: 'eos' }],
      [net(17777, 'vaulta', 'Vaulta'), net(17777, 'eos', 'EOS EVM')]
    );
    expect(indexed.byChainId[17777].icon.id).toBe('eos');
  });

  it('lends a main network\'s icon to the test network the registry ties to it', () => {
    const indexed = index(
      [
        { chainId: 30, name: 'Rootstock Mainnet' },
        { chainId: 31, name: 'Rootstock Testnet', parent: { type: 'testnet', chain: 'eip155-30' } }
      ],
      [net(30, 'rootstock', 'Rootstock')]
    );
    expect(indexed.byChainId[31].icon).toMatchObject({ id: 'rootstock', inheritedFrom: 30, via: 'testnetOf', source: 'web3icons' });
    expect(indexed.byChainId[31].sources ?? []).not.toContain('web3icons');
  });

  describe('family', () => {
    const withFamilies = (chains, networks, families) => {
      const indexed = indexData(null, null, chains, null, null, null, null);
      for (const [chainId, family] of Object.entries(families)) indexed.byChainId[chainId].family = family;
      indexWeb3IconsSource(icons(networks), indexed);
      return indexed;
    };

    it('lends the family icon to a test network, whatever it is called', () => {
      const indexed = withFamilies(
        [{ chainId: 137, name: 'Polygon Mainnet' }, { chainId: 80001, name: 'Mumbai' }],
        [net(137, 'polygon', 'Polygon')],
        { 137: 'Polygon PoS', 80001: 'Polygon PoS' }
      );
      indexed.byChainId[80001].tags = ['Testnet'];
      indexWeb3IconsSource(icons([net(137, 'polygon', 'Polygon')]), indexed);
      expect(indexed.byChainId[80001].icon).toMatchObject({ id: 'polygon', inheritedFrom: 137, via: 'family' });
    });

    it('lends it to another main network only when the names share a word', () => {
      const indexed = withFamilies(
        [
          { chainId: 10, name: 'Optimism', shortName: 'oeth' },
          { chainId: 424, name: 'PGN (Public Goods Network)', shortName: 'PGN' },
          { chainId: 1666600000, name: 'Harmony Mainnet Shard 0' },
          { chainId: 1666600001, name: 'Harmony Mainnet Shard 1' }
        ],
        [net(10, 'optimism', 'Optimism'), net(1666600000, 'harmony', 'Harmony')],
        { 10: 'OP Stack', 424: 'OP Stack', 1666600000: 'Harmony', 1666600001: 'Harmony' }
      );
      expect(indexed.byChainId[424].icon).toBeUndefined();
      expect(indexed.byChainId[1666600001].icon).toMatchObject({ id: 'harmony', inheritedFrom: 1666600000, via: 'family' });
    });

    it('lends nothing from a family whose listed chains carry different icons', () => {
      const indexed = withFamilies(
        [{ chainId: 10, name: 'Optimism' }, { chainId: 8453, name: 'Base' }, { chainId: 84532, name: 'Base Sepolia Testnet' }],
        [net(10, 'optimism', 'Optimism'), net(8453, 'base', 'Base')],
        { 10: 'OP Stack', 8453: 'OP Stack', 84532: 'OP Stack' }
      );
      indexed.byChainId[84532].tags = ['Testnet'];
      indexWeb3IconsSource(icons([net(10, 'optimism', 'Optimism'), net(8453, 'base', 'Base')]), indexed);
      expect(indexed.byChainId[84532].icon).toBeUndefined();
    });
  });

  it('is a no-op when web3icons did not load', () => {
    const indexed = indexData(null, null, [{ chainId: 1, name: 'Ethereum' }], null, null, null, null);
    expect(indexed.byChainId[1].icon).toBeUndefined();
  });

  it('clears icons the source no longer lists on a re-index', () => {
    const chains = [
      { chainId: 30, name: 'Rootstock Mainnet' },
      { chainId: 31, name: 'Rootstock Testnet', parent: { type: 'testnet', chain: 'eip155-30' } },
      { chainId: 8453, name: 'Base' }
    ];
    const indexed = index(chains, [net(30, 'rootstock', 'Rootstock')]);
    indexWeb3IconsSource(icons([net(8453, 'base', 'Base')], 'fallback'), indexed);

    expect(indexed.byChainId[30].icon).toBeUndefined();
    expect(indexed.byChainId[30].sources).not.toContain('web3icons');
    expect(indexed.byChainId[31].icon).toBeUndefined();
    expect(indexed.byChainId[8453].icon.id).toBe('base');
  });

  it('exposes the icon through the public chain shape', () => {
    _resetGetAllChainsCacheForTests();
    const indexed = index([{ chainId: 1, name: 'Ethereum Mainnet' }, { chainId: 8453, name: 'Base' }], [net(1, 'ethereum', 'Ethereum')]);
    applyDataToCache({ indexed, lastUpdated: '2026-12-02T00:00:00.000Z' });

    expect(getChainById(1).icon).toMatchObject({ id: 'ethereum', source: 'web3icons' });
    expect(getChainById(8453).icon).toBeUndefined();
  });
});
