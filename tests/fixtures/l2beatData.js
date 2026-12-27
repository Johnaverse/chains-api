// Answers of the L2BEAT (ETHBEAT) API, cut down from real ones of 2026-12-26, and a helper that
// fills our copy from them the way the collector does.
const DAY = 86400;
export const MIDNIGHT = 1798243200; // 2026-12-26T00:00:00Z
export const NOW = MIDNIGHT + 16 * 3600; // 2026-12-26T16:00:00Z

const arbitrum = {
  id: 'arbitrum', slug: 'arbitrum', name: 'Arbitrum One', chainId: 42161, layer: 'layer2', type: 'Optimistic Rollup',
  isArchived: false, hostChain: 'Ethereum', stacks: ['Arbitrum'], ecosystem: 'arbitrum-orbit', gasTokens: ['ETH'],
  stage: 'Stage 1', purposes: ['Universal'], badges: ['EVM', 'Ethereum with blobs'], isUnderReview: true,
  risks: [{ name: 'Exit Window', value: 'None', sentiment: 'bad', description: 'Contracts are instantly upgradable.' }],
  tvs: { timestamp: NOW, breakdown: { total: 7205267125.538737, ether: 1506621597, stablecoin: 3702018597, associated: 765588544 }, change7d: -0.0199 },
  associatedTokens: ['ARB']
};

export const PROJECTS = [
  // Listed before Arbitrum on purpose: the collector goes by value secured, not by their order.
  { id: 'optimism', slug: 'op-mainnet', name: 'OP Mainnet', chainId: 10, layer: 'layer2', type: 'Optimistic Rollup', isArchived: false, tvs: null, badges: [], risks: [] },
  arbitrum,
  // Its chain ID is another network's in our registry (data/l2beat-chain-map.json).
  { id: 'aevo', slug: 'aevo', name: 'Aevo', chainId: 2999, layer: 'layer2', type: 'Other', isArchived: false, tvs: { timestamp: NOW, breakdown: { total: 1000 }, change7d: 0 } },
  { id: 'oldchain', slug: 'oldchain', name: 'Old Chain', chainId: 424242, layer: 'layer3', type: 'Other', isArchived: true, tvs: null },
  { id: 'ethereum', slug: 'ethereum', name: 'Ethereum', chainId: 1, isArchived: false, tvs: null },
  { id: 'lido', slug: 'lido', name: 'Lido', isArchived: false, tvs: { timestamp: NOW, breakdown: { total: 15124981760 }, change7d: 0.01 } }
];

const value = (timestamp, total) => ({
  timestamp, totalTvs: total + 0.123456,
  bySource: { native: 1, canonical: 2, external: total - 3 },
  byCategory: { stablecoins: 4, eth: 5, btc: 0, other: total - 9, publicRwa: 0, restrictedRwa: 0 },
  ethPrice: 1692.36
});
const activity = (timestamp, tx) => ({ timestamp, txCount: tx, uopsCount: tx + 10 });

/** `range=max`: one point per day up to the midnight before `now`, then the reading of `now`. */
export function fullHistory(now, point, days = 400) {
  const midnight = now - (now % DAY);
  return [...Array.from({ length: days }, (_, i) => point(midnight - (days - 1 - i) * DAY, 1000 + i)), point(now, 1500)];
}
/** `range=30d` of value secured: a point every six hours, then the reading of `now`. */
export function recentValue(now, base = 2000) {
  const last = now - (now % (6 * 3600));
  return [...Array.from({ length: 120 }, (_, i) => value(last - (119 - i) * 6 * 3600, base + i)), value(now, base + 500)];
}
/** `range=30d` of activity: a point per day. */
export function recentActivity(now, base = 2000) {
  const midnight = now - (now % DAY);
  return Array.from({ length: 30 }, (_, i) => activity(midnight - (29 - i) * DAY, base + i));
}

const crop = sentiment => ({ sentiment, status: 'reviewed', points: ['a point'], missing: [], additionalConsiderations: ['also this'], notReviewed: [] });
const uniswap = {
  id: 'uniswapv3', slug: 'uniswapv3', name: 'Uniswap v3', href: 'https://ethbeat.org/defi/projects/uniswapv3', inGarden: true, attestation: null,
  crops: {
    censorshipResistance: crop('good'), privacy: crop('neutral'), security: crop('good'),
    openSource: { ...crop('good'), license: { spdxId: 'BUSL-1.1', name: 'Business Source License 1.1', url: 'https://spdx.org/licenses/BUSL-1.1.html', categories: [] } }
  }
};

const STATIC = {
  '/projects': PROJECTS,
  '/project/arbitrum/contracts': [{ name: 'SequencerInbox', contractAddress: '0x1c479675ad559DC151F6Ec7ed3FbF8ceE79582B6', chain: 'ethereum' }],
  '/project/arbitrum/tokens': [
    { tokenId: 'arbitrum-ARB-1', symbol: 'ARB', name: 'Arbitrum', source: 'native', category: 'other', priceUsd: 0.1, valueUsd: 765, amount: 7650, isAssociated: true, isGasToken: false, bridgedUsing: null, timestamp: NOW },
    {
      tokenId: 'arbitrum-USDC-1', symbol: 'USDC', name: 'USD Coin', source: 'external', category: 'stablecoin', priceUsd: 0.999633, valueUsd: 1927.004, amount: 1927,
      addresses: [{ address: '0xaf88d065e77c8cC2239327C5EDb3A432268e5831', chain: 'arbitrum' }], isAssociated: false, isGasToken: false,
      bridgedUsing: { bridges: [{ name: 'Circle CCTP' }], warning: 'Check the issuer.' }, timestamp: NOW
    }
  ],
  '/project/aevo/contracts': [],
  '/project/aevo/tokens': [],
  '/interop/protocols': [
    {
      id: 'cctpv2', slug: 'cctpv2', name: 'CCTP v2', subgroupId: null, totalVolume: 211766338.38000008, totalTransferCount: 21725,
      avgTransferTime: { type: 'single', duration: 282 }, timestamp: NOW,
      chainsBreakdown: [{ id: 'arbitrum', name: 'Arbitrum One', volume: 71439185, transferCount: 9735, avgTransferTimeSeconds: 218 }, { id: 'solana', name: 'Solana', volume: 43596539, transferCount: 3320, avgTransferTimeSeconds: null }]
    },
    {
      id: 'opstack', slug: 'opstack', name: 'OP Stack bridge', subgroupId: 'canonical', totalVolume: 5, totalTransferCount: 2, timestamp: NOW,
      avgTransferTime: { type: 'split', splits: [{ label: 'L1 -> L2', duration: 74 }, { label: 'L2 -> L1', duration: 1072138 }] },
      chainsBreakdown: [{ id: 'ethereum', name: 'Ethereum', volume: 5, transferCount: 2, avgTransferTimeSeconds: 74 }]
    },
    { id: 'mystery', slug: 'mystery', name: 'Mystery', totalVolume: 1, totalTransferCount: 1, avgTransferTime: { type: 'unknown' }, timestamp: NOW, chainsBreakdown: [] }
  ],
  '/interop/chains': [
    { id: 'arbitrum', name: 'Arbitrum One', totalVolume: 137500000, totalTransferCount: 29090, inflowsUsd: 81200000, outflowsUsd: 56300000, avgTransferTimeSeconds: 2640, timestamp: NOW, protocolsBreakdown: [{ id: 'cctpv2', slug: 'cctpv2', name: 'CCTP v2', volume: 71439185, transferCount: 9735 }] },
    { id: 'polygonpos', name: 'Polygon PoS', totalVolume: 72900000, totalTransferCount: 22936, inflowsUsd: 29700000, outflowsUsd: 43300000, avgTransferTimeSeconds: 1200, timestamp: NOW, protocolsBreakdown: [] },
    { id: 'solana', name: 'Solana', totalVolume: 66900000, totalTransferCount: 65284, inflowsUsd: 27000000, outflowsUsd: 39900000, avgTransferTimeSeconds: null, timestamp: NOW, protocolsBreakdown: [] }
  ],
  '/defi/projects': [{
    id: 'lido', slug: 'lido', name: 'Lido', category: 'Liquid Staking', isUnderReview: false,
    tokens: [{ symbol: 'stETH', name: 'Liquid staked Ether 2.0', address: '0xae7ab96520DE3A18E5e111B5EaAb095312D7fE84', chain: 'ethereum' }],
    risks: [{ key: 'minting', name: 'Minting', value: 'Permissionless', secondLine: 'gated', sentiment: 'good', description: 'Anyone can stake.' }],
    metrics: [{ key: 'tvl', name: 'TVL', unit: 'usd', value: 15124981760, timestamp: NOW, isEstimated: false }]
  }],
  '/crops/projects.json': { attestations: { chainId: 1 }, generatedAt: NOW, commit: 'abc', projects: [uniswap] }
};

export const answer = (body, { status = 200, headers = {} } = {}) => ({
  ok: status >= 200 && status < 300, status, headers: new Headers(headers), json: async () => structuredClone(body)
});

/**
 * What getFeed answers: the body for the path, or their 404. Histories follow the clock, as theirs
 * do; they have Arbitrum's and the totals, Aevo's value only, and nothing for OP Mainnet.
 */
export const serve = async url => {
  const path = url.replace(/^https?:\/\/[^/]+\/v1/, '');
  if (path in STATIC) return answer(STATIC[path]);
  const now = Math.floor(Date.now() / 1000);
  const history = /^\/(tvs|activity)(?:\/(arbitrum|aevo))?\?range=(max|30d)$/.exec(path);
  if (history && !(history[1] === 'activity' && history[2] === 'aevo')) {
    const [, kind, , range] = history;
    if (range === 'max') return answer(fullHistory(now, kind === 'tvs' ? value : activity));
    return answer(kind === 'tvs' ? recentValue(now) : recentActivity(now));
  }
  return answer({ message: 'No project has that id' }, { status: 404 });
};

/** Run the collector until nothing is due; resolves to the datasets it read, in order. */
export async function collectAll(collectNext) {
  const keys = [];
  for (let key = await collectNext(); key; key = await collectNext()) keys.push(key);
  return keys;
}
