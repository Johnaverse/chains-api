import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../../../fetchUtil.js', () => ({ proxyFetch: vi.fn() }));
vi.mock('../../../config.js', () => ({
  DATA_SOURCE_WEB3ICONS_NETWORKS: 'https://web3icons.test/networks.json',
  WEB3ICONS_SVG_BASE_URL: 'https://icons.test/svgs/',
  WEB3ICONS_FETCH_TIMEOUT_MS: 1000
}));

import { proxyFetch } from '../../../fetchUtil.js';
import { fetchWeb3Icons, normalizeWeb3Icons, iconUrls } from '../../../src/sources/web3icons.js';

const all = ['background', 'branded', 'mono'];

describe('normalizeWeb3Icons', () => {
  it('returns nothing for a payload that is not a list', () => {
    expect(normalizeWeb3Icons(null)).toEqual([]);
    expect(normalizeWeb3Icons({ networks: [] })).toEqual([]);
  });

  it('keeps a network with a chain ID, naming the icon by its file and ordering the variants', () => {
    expect(normalizeWeb3Icons([
      { id: 'zksync', filePath: 'network:zksync', chainId: 324, name: 'zkSync era', shortName: 'zkSync', variants: all }
    ])).toEqual([
      { chainId: 324, id: 'zksync', dir: 'networks', icon: 'zksync', name: 'zkSync era', shortName: 'zkSync', variants: ['branded', 'mono', 'background'] }
    ]);
  });

  it('draws a network with the file its filePath names, not its own id', () => {
    const [sepolia] = normalizeWeb3Icons([{ id: 'sepolia', filePath: 'network:ethereum', chainId: '11155111', name: 'Sepolia Testnet', variants: all }]);
    expect(sepolia).toMatchObject({ chainId: 11155111, id: 'sepolia', dir: 'networks', icon: 'ethereum' });
  });

  it('draws a network listed with its token\'s icon from the tokens directory', () => {
    const [shibarium] = normalizeWeb3Icons([{ id: 'shibarium', filePath: 'token:SHIB', chainId: 109, name: 'Shibarium', variants: ['branded', 'background'] }]);
    expect(shibarium).toMatchObject({ dir: 'tokens', icon: 'SHIB', variants: ['branded', 'background'] });
  });

  it('drops networks without an EVM chain ID, a safe file name or a known variant', () => {
    expect(normalizeWeb3Icons([
      null,
      { id: 'bitcoin', filePath: 'network:bitcoin', variants: all },
      { id: 'ton', filePath: 'network:ton', chainId: -239, variants: all },
      { id: 'evil', filePath: 'network:../../evil', chainId: 5, variants: all },
      { id: 'wallet', filePath: 'wallet:metamask', chainId: 8, variants: all },
      { id: 'nopath', chainId: 9, variants: all },
      { id: 'bare', filePath: 'network:bare', chainId: 6, variants: ['sketch'] },
      { id: 'none', filePath: 'network:none', chainId: 7 }
    ])).toEqual([]);
  });

  it('keeps every entry of a chain ID listed twice, in order', () => {
    const result = normalizeWeb3Icons([
      { id: 'eos', filePath: 'network:eos', chainId: 17777, name: 'EOS EVM', variants: all },
      { id: 'vaulta', filePath: 'network:vaulta', chainId: 17777, name: 'Vaulta EVM', variants: ['branded'] }
    ]);
    expect(result.map(n => n.icon)).toEqual(['eos', 'vaulta']);
    expect(result[1].variants).toEqual(['branded']);
  });
});

describe('iconUrls', () => {
  it('builds one SVG URL per variant under the configured base', () => {
    expect(iconUrls('networks', 'ethereum', ['branded', 'mono'])).toEqual({
      branded: 'https://icons.test/svgs/networks/branded/ethereum.svg',
      mono: 'https://icons.test/svgs/networks/mono/ethereum.svg'
    });
  });
});

describe('fetchWeb3Icons', () => {
  beforeEach(() => proxyFetch.mockReset());

  it('returns live data when the file answers', async () => {
    proxyFetch.mockResolvedValue({ ok: true, json: async () => [{ id: 'base', filePath: 'network:base', chainId: 8453, name: 'Base', variants: all }] });
    const result = await fetchWeb3Icons();
    expect(result.source).toBe('live');
    expect(result.networks).toEqual([expect.objectContaining({ chainId: 8453, icon: 'base' })]);
    expect(proxyFetch).toHaveBeenCalledWith('https://web3icons.test/networks.json', expect.any(Object));
  });

  it.each([
    ['a non-2xx status', () => proxyFetch.mockResolvedValue({ ok: false, status: 503, json: async () => [] })],
    ['a payload with no usable networks', () => proxyFetch.mockResolvedValue({ ok: true, json: async () => ({}) })]
  ])('falls back to the checked-in snapshot on %s', async (_label, arrange) => {
    arrange();
    const result = await fetchWeb3Icons();
    expect(result.source).toBe('fallback');
    expect(result.networks.length).toBeGreaterThan(100);
    expect(result.networks.find(n => n.chainId === 1)).toMatchObject({ icon: 'ethereum' });
  });

  it('falls back to the checked-in snapshot on a network error', async () => {
    proxyFetch.mockRejectedValueOnce(new Error('ECONNRESET'));
    const result = await fetchWeb3Icons();
    expect(result.source).toBe('fallback');
    expect(result.networks.length).toBeGreaterThan(100);
  });
});
