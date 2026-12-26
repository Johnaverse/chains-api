// Answers of the L2BEAT (ETHBEAT) API, cut down from real ones of 2026-12-26.
const T = 1798300800; // 2026-12-26T16:00:00Z
const DAY = 86400;

const arbitrum = {
  id: 'arbitrum', slug: 'arbitrum', name: 'Arbitrum One', chainId: 42161, layer: 'layer2', type: 'Optimistic Rollup',
  isArchived: false, hostChain: 'Ethereum', stacks: ['Arbitrum'], ecosystem: 'arbitrum-orbit', gasTokens: ['ETH'],
  stage: 'Stage 1', purposes: ['Universal'], badges: ['EVM', 'Ethereum with blobs'], isUnderReview: true,
  risks: [{
    name: 'Exit Window', value: 'None', sentiment: 'bad', description: 'Contracts are instantly upgradable.',
    regular: { value: '10d', sentiment: 'warning', description: 'Non-emergency upgrades are delayed.' }
  }],
  tvs: { timestamp: T, breakdown: { total: 7205267125.5, ether: 1506621597, stablecoin: 3702018597, associated: 765588544 }, change7d: -0.0199 },
  associatedTokens: ['ARB']
};

export const PROJECTS = [
  arbitrum,
  { id: 'optimism', slug: 'op-mainnet', name: 'OP Mainnet', chainId: 10, layer: 'layer2', type: 'Optimistic Rollup', isArchived: false, tvs: null, badges: [], risks: [] },
  // Its chain ID is another network's in our registry (data/l2beat-chain-map.json).
  { id: 'aevo', slug: 'aevo', name: 'Aevo', chainId: 2999, layer: 'layer2', type: 'Other', isArchived: false, tvs: { timestamp: T, breakdown: { total: 1000 }, change7d: 0 } },
  { id: 'oldchain', slug: 'oldchain', name: 'Old Chain', chainId: 424242, layer: 'layer3', type: 'Other', isArchived: true, tvs: null },
  { id: 'lido', slug: 'lido', name: 'Lido', isArchived: false, tvs: { timestamp: T, breakdown: { total: 15124981760 }, change7d: 0.01 } }
];

const series = (count, step, point) => Array.from({ length: count }, (_, i) => point(T - (count - 1 - i) * step, i));
const TVS = series(121, 6 * 3600, (timestamp, i) => ({
  timestamp, totalTvs: 1000 + i, bySource: { native: 1, canonical: 2, external: 3 }, byCategory: { stablecoins: 4, eth: 5 }, ethPrice: 1692.36
}));
const ACTIVITY = series(31, DAY, (timestamp, i) => ({ timestamp, txCount: 100 + i, uopsCount: 110 + i }));

const crop = sentiment => ({ sentiment, status: 'reviewed', points: ['a point'], missing: [], additionalConsiderations: [], notReviewed: [] });
const uniswap = {
  id: 'uniswapv3', slug: 'uniswapv3', name: 'Uniswap v3', href: 'https://ethbeat.org/defi/projects/uniswapv3', inGarden: true, attestation: null,
  crops: { censorshipResistance: crop('good'), openSource: crop('good'), privacy: crop('neutral'), security: crop('good') }
};
export const UNISWAP_FACTORY = '0x1f98431c8ad98523631ae4a59f267346ea31f984';

export const BODIES = {
  '/projects': PROJECTS,
  '/project/arbitrum/contracts': [{ name: 'SequencerInbox', contractAddress: '0x1c479675ad559DC151F6Ec7ed3FbF8ceE79582B6', chain: 'ethereum' }],
  '/project/arbitrum/tokens': [
    { tokenId: 'arbitrum-ARB-1', symbol: 'ARB', name: 'Arbitrum', source: 'native', category: 'other', priceUsd: 0.1, valueUsd: 765, amount: 7650, isAssociated: true, isGasToken: false, bridgedUsing: null },
    { tokenId: 'arbitrum-USDC-1', symbol: 'USDC', name: 'USD Coin', source: 'external', category: 'stablecoin', priceUsd: 1, valueUsd: 1927, amount: 1927, isAssociated: false, isGasToken: false, bridgedUsing: { bridges: [{ name: 'Circle CCTP' }] } }
  ],
  '/tvs/arbitrum?range=30d': TVS,
  '/tvs?range=30d': TVS,
  '/tvs?category=scaling&range=1y&excludeAssociatedTokens=true': TVS,
  '/tvs/token/arbitrum-ETH%2B?range=7d': series(3, 3600, timestamp => ({ timestamp, valueUsd: 83235.99, amount: 48.34 })),
  '/activity/arbitrum?range=30d': ACTIVITY,
  '/activity?range=30d': ACTIVITY,
  '/interop/protocols': [{
    id: 'cctpv2', slug: 'cctpv2', name: 'CCTP v2', subgroupId: null, totalVolume: 211766338.38, totalTransferCount: 21725,
    avgTransferTime: { type: 'single', duration: 282 }, timestamp: T,
    chainsBreakdown: [{ id: 'arbitrum', name: 'Arbitrum One', volume: 71439185, transferCount: 9735, avgTransferTimeSeconds: 218 }, { id: 'solana', name: 'Solana', volume: 43596539, transferCount: 3320, avgTransferTimeSeconds: null }]
  }],
  '/interop/chains': [
    { id: 'arbitrum', name: 'Arbitrum One', totalVolume: 137500000, totalTransferCount: 29090, inflowsUsd: 81200000, outflowsUsd: 56300000, avgTransferTimeSeconds: 2640, timestamp: T, protocolsBreakdown: [{ id: 'cctpv2', slug: 'cctpv2', name: 'CCTP v2', volume: 71439185, transferCount: 9735 }] },
    { id: 'polygonpos', name: 'Polygon PoS', totalVolume: 72900000, totalTransferCount: 22936, inflowsUsd: 29700000, outflowsUsd: 43300000, avgTransferTimeSeconds: 1200, timestamp: T, protocolsBreakdown: [] },
    { id: 'solana', name: 'Solana', totalVolume: 66900000, totalTransferCount: 65284, inflowsUsd: 27000000, outflowsUsd: 39900000, avgTransferTimeSeconds: null, timestamp: T, protocolsBreakdown: [] }
  ],
  '/defi/projects': [{
    id: 'lido', slug: 'lido', name: 'Lido', category: 'Liquid Staking', isUnderReview: false, tokens: [],
    risks: [{ key: 'minting', name: 'Minting', value: 'Permissionless', secondLine: 'gated', sentiment: 'good', description: 'Anyone can stake.' }],
    metrics: [{ key: 'tvl', name: 'TVL', unit: 'usd', value: 15124981760, timestamp: T, isEstimated: false }]
  }],
  '/crops/projects.json': { attestations: { chainId: 1 }, generatedAt: T, commit: 'abc', projects: [uniswap] },
  [`/crops/address/1/${UNISWAP_FACTORY}.json`]: { chainId: 1, address: UNISWAP_FACTORY, matches: [{ id: 'uniswapv3', name: 'Uniswap v3' }] }
};

export const answer = (body, { status = 200, headers = {} } = {}) => ({
  ok: status >= 200 && status < 300, status, headers: new Headers(headers), text: async () => (typeof body === 'string' ? body : JSON.stringify(body))
});

/** What getFeed answers: the body for the path, or their 404. */
export const serve = async url => {
  const path = url.replace(/^https?:\/\/[^/]+\/v1/, '');
  return path in BODIES ? answer(BODIES[path]) : answer({ message: 'No project has that id' }, { status: 404 });
};
