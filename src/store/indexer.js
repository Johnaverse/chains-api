import { attachStatusPages } from '../sources/statusPages.js';
import { attachForums } from '../sources/forums.js';
import { attachNetworkResearch } from '../sources/networkResearch.js';
import { isKnownEolChain } from '../domain/eolChains.js';
import { findIdentityConflicts, graphChainId } from '../domain/sourceIdentity.js';
import { networkTypeClaims, resolveNetworkType, learnHintReliability, setNetworkTypeContext } from '../domain/networkType.js';
import { learnNetworkWords, testNetworkWords, kindWordsOf } from '../domain/networkWords.js';
import { iconUrls } from '../sources/web3icons.js';

/**
 * Build a mapping of network IDs to chain IDs from The Graph data
 */
function buildNetworkIdToChainIdMap(theGraph) {
  const networkIdToChainId = {};

  if (Array.isArray(theGraph?.networks)) {
    theGraph.networks.forEach(network => {
      // Extract chain ID from caip2Id (format: "eip155:1" or "beacon:11155111")
      // Note: only numeric chain IDs are mapped; named beacon chains
      // (e.g. "beacon:mainnet") still add tags via relations.
      if (network.caip2Id) {
        const match = network.caip2Id.match(/^(?:eip155|beacon):(\d+)$/);
        if (match) {
          const chainId = Number.parseInt(match[1], 10);
          networkIdToChainId[network.id] = chainId;
        }
      }
    });
  }

  return networkIdToChainId;
}

function addBeaconTagToTargetChain(indexed, targetChainId) {
  if (targetChainId !== undefined && indexed.byChainId[targetChainId]) {
    if (!indexed.byChainId[targetChainId].tags) {
      indexed.byChainId[targetChainId].tags = [];
    }
    if (!indexed.byChainId[targetChainId].tags.includes('Beacon')) {
      indexed.byChainId[targetChainId].tags.push('Beacon');
    }
  }
}

function getBridgeUrl(bridge) {
  if (typeof bridge === 'string') return bridge;
  return bridge?.url ?? null;
}

function mergeBridges(chain, newBridges) {
  if (!newBridges || !Array.isArray(newBridges)) return;

  if (!chain.bridges) chain.bridges = [];

  const existingBridgeUrls = new Set(
    chain.bridges.map(getBridgeUrl).filter(url => url !== null)
  );

  newBridges.forEach(bridge => {
    const url = getBridgeUrl(bridge);
    if (url && !existingBridgeUrls.has(url)) {
      chain.bridges.push(bridge);
      existingBridgeUrls.add(url);
    }
  });
}

function processL2ParentRelation(chain, indexed, source = 'chains') {
  if (chain.parent?.type !== 'L2' || !chain.parent?.chain) return;

  const match = chain.parent.chain.match(/^eip155-(\d+)$/);
  if (!match) return;

  const chainId = chain.chainId;
  const parentChainId = Number.parseInt(match[1], 10);

  if (!indexed.byChainId[chainId]) return;

  if (!indexed.byChainId[chainId].tags.includes('L2')) {
    indexed.byChainId[chainId].tags.push('L2');
  }

  const existingRelation = indexed.byChainId[chainId].relations.find(
    r => r.kind === 'l2Of' && r.chainId === parentChainId
  );

  if (!existingRelation) {
    indexed.byChainId[chainId].relations.push({
      kind: 'l2Of',
      network: chain.parent.chain,
      chainId: parentChainId,
      source
    });
  }

  mergeBridges(indexed.byChainId[chainId], chain.parent.bridges);
}

function processTestnetParentRelation(chain, indexed, source = 'chains') {
  if (chain.parent?.type !== 'testnet' || !chain.parent?.chain) return;

  const match = chain.parent.chain.match(/^eip155-(\d+)$/);
  if (!match) return;

  const chainId = chain.chainId;
  const mainnetChainId = Number.parseInt(match[1], 10);

  if (!indexed.byChainId[chainId]) return;

  const existingRelation = indexed.byChainId[chainId].relations.find(
    r => r.kind === 'testnetOf' && r.chainId === mainnetChainId
  );

  if (!existingRelation) {
    indexed.byChainId[chainId].relations.push({
      kind: 'testnetOf',
      network: chain.parent.chain,
      chainId: mainnetChainId,
      source
    });
  }
}

/**
 * Merge RPC URLs from a source array into an existing chain's rpc array,
 * deduplicating by URL string.
 */
function mergeRpcUrlsFromArray(existingChain, newRpcUrls) {
  if (!newRpcUrls || !Array.isArray(newRpcUrls)) return;

  if (!existingChain.rpc) existingChain.rpc = [];

  const existingRpcUrls = new Set();
  existingChain.rpc.forEach(rpc => {
    const url = typeof rpc === 'string' ? rpc : rpc.url;
    if (url) existingRpcUrls.add(url);
  });

  newRpcUrls.forEach(rpc => {
    const url = typeof rpc === 'string' ? rpc : rpc.url;
    if (url && !existingRpcUrls.has(url)) {
      existingChain.rpc.push(rpc);
      existingRpcUrls.add(url);
    }
  });
}

function mergeChainlistEntry(chainData, indexed) {
  const chainId = chainData.chainId;

  if (indexed.byChainId[chainId]) {
    mergeRpcUrlsFromArray(indexed.byChainId[chainId], chainData.rpc);

    if (!indexed.byChainId[chainId].sources.includes('chainlist')) {
      indexed.byChainId[chainId].sources.push('chainlist');
    }

    if (chainData.status && !indexed.byChainId[chainId].status) {
      indexed.byChainId[chainId].status = chainData.status;
    }

    if (chainData.slip44 !== undefined && indexed.byChainId[chainId].slip44 === undefined) {
      indexed.byChainId[chainId].slip44 = chainData.slip44;
    }
  } else {
    indexed.byChainId[chainId] = {
      chainId: Number(chainId),
      name: chainData.name,
      rpc: chainData.rpc || [],
      sources: ['chainlist'],
      tags: [],
      relations: [],
      // Status is only stamped when the source states one — "no status" must
      // stay distinguishable from "active" until applyDefaultStatus, so the
      // curated EOL pass knows which chains upstream actually vouched for.
      ...(chainData.status && { status: chainData.status }),
      ...(chainData.slip44 !== undefined && { slip44: chainData.slip44 })
    };
  }

}

function extractChainIdFromCaip2Id(caip2Id) {
  if (!caip2Id) return null;
  const match = caip2Id.match(/^eip155:(\d+)$/);
  return match ? Number.parseInt(match[1], 10) : null;
}

function createTheGraphChainEntry(chainId, network) {
  return {
    chainId,
    name: network.fullName || network.shortName || network.id || 'Unknown',
    shortName: network.shortName,
    nativeCurrency: { symbol: network.nativeToken },
    rpc: network.rpcUrls || [],
    explorers: network.explorerUrls || [],
    sources: ['theGraph'],
    tags: [],
    relations: []
    // No status: the registry doesn't state one; applyDefaultStatus fills
    // 'active' at the end, AFTER the curated EOL pass has had first look.
  };
}

function processTheGraphRelation(relation, chainId, indexed, networkIdToChainId) {
  const { kind, network: targetNetworkId } = relation;
  const targetChainId = networkIdToChainId[targetNetworkId];

  const relationData = {
    kind,
    network: targetNetworkId,
    ...(targetChainId !== undefined && { chainId: targetChainId }),
    source: 'theGraph'
  };

  indexed.byChainId[chainId].relations.push(relationData);

  // testnetOf is one of the claims applyNetworkType weighs, not a tag on its own.
  if (kind === 'l2Of' && !indexed.byChainId[chainId].tags.includes('L2')) {
    indexed.byChainId[chainId].tags.push('L2');
  } else if (kind === 'beaconOf') {
    addBeaconTagToTargetChain(indexed, targetChainId);
  }
}

function createOrMergeTheGraphChain(chainId, network, indexed) {
  if (indexed.byChainId[chainId]) {
    if (!indexed.byChainId[chainId].sources.includes('theGraph')) {
      indexed.byChainId[chainId].sources.push('theGraph');
    }
    mergeRpcUrlsFromArray(indexed.byChainId[chainId], network.rpcUrls);

    if (!indexed.byChainId[chainId].tags) indexed.byChainId[chainId].tags = [];
    if (!indexed.byChainId[chainId].relations) indexed.byChainId[chainId].relations = [];
  } else {
    indexed.byChainId[chainId] = createTheGraphChainEntry(chainId, network);
  }
}

function processTheGraphNetworkRelations(network, chainId, indexed, networkIdToChainId) {
  if (network.relations && Array.isArray(network.relations)) {
    network.relations.forEach(relation => {
      processTheGraphRelation(relation, chainId, indexed, networkIdToChainId);
    });
  }
}

function addTheGraphSpecificData(chainId, network, indexed) {
  indexed.byChainId[chainId].theGraph = {
    id: network.id,
    fullName: network.fullName,
    shortName: network.shortName,
    caip2Id: network.caip2Id,
    aliases: network.aliases,
    networkType: network.networkType,
    services: network.services,
    nativeToken: network.nativeToken
  };
}

function addChainToNameIndex(chainId, network, indexed) {
  const nameLower = (network.fullName || network.shortName || '').toLowerCase();
  if (nameLower && !indexed.byName[nameLower]) {
    indexed.byName[nameLower] = [];
  }
  if (nameLower && !indexed.byName[nameLower].includes(chainId)) {
    indexed.byName[nameLower].push(chainId);
  }
}

function processBeaconChainRelations(network, networkIdToChainId, indexed) {
  if (network.relations && Array.isArray(network.relations)) {
    network.relations.forEach(relation => {
      if (relation.kind === 'beaconOf') {
        const targetChainId = networkIdToChainId[relation.network];
        addBeaconTagToTargetChain(indexed, targetChainId);
      }
    });
  }
}

function processTheGraphNetwork(network, indexed, networkIdToChainId) {
  const chainId = extractChainIdFromCaip2Id(network.caip2Id);
  const isBeaconChain = network.caip2Id?.startsWith('beacon:');

  if (chainId !== null) {
    createOrMergeTheGraphChain(chainId, network, indexed);
    processTheGraphNetworkRelations(network, chainId, indexed, networkIdToChainId);
    addTheGraphSpecificData(chainId, network, indexed);
    addChainToNameIndex(chainId, network, indexed);
  } else if (isBeaconChain) {
    processBeaconChainRelations(network, networkIdToChainId, indexed);
  }
}

function indexChainsSource(chains, indexed) {
  if (!Array.isArray(chains)) return;

  chains.forEach(chain => {
    const chainId = chain.chainId;
    if (chainId === undefined) return;

    if (!indexed.byChainId[chainId]) {
      indexed.byChainId[chainId] = {
        chainId,
        name: chain.name,
        shortName: chain.shortName,
        network: chain.network,
        nativeCurrency: chain.nativeCurrency,
        rpc: chain.rpc || [],
        explorers: chain.explorers || [],
        infoURL: chain.infoURL,
        sources: ['chains'],
        tags: [],
        relations: [],
        // Only stamped when upstream states one (see mergeChainlistEntry).
        ...(chain.status && { status: chain.status }),
        ...(chain.slip44 !== undefined && { slip44: chain.slip44 })
      };
    } else {
      if (chain.slip44 !== undefined && indexed.byChainId[chainId].slip44 === undefined) {
        indexed.byChainId[chainId].slip44 = chain.slip44;
      }
      // An upstream status must reach entries another source created first —
      // this branch used to merge only slip44, silently dropping it.
      if (chain.status && !indexed.byChainId[chainId].status) {
        indexed.byChainId[chainId].status = chain.status;
      }
    }

    const nameLower = (chain.name || '').toLowerCase();
    if (!indexed.byName[nameLower]) indexed.byName[nameLower] = [];
    indexed.byName[nameLower].push(chainId);
  });

  chains.forEach(chain => {
    if (chain.chainId !== undefined) {
      processL2ParentRelation(chain, indexed);
      processTestnetParentRelation(chain, indexed);
    }
  });
}

function indexChainlistSource(chainlist, indexed) {
  if (!chainlist || !Array.isArray(chainlist)) return;

  chainlist.forEach(chainData => {
    const chainId = chainData.chainId;
    if (chainId === undefined || chainId === null || Number.isNaN(Number(chainId))) return;
    mergeChainlistEntry(chainData, indexed);
  });

  chainlist.forEach(chainData => {
    const chainId = chainData.chainId;
    if (chainId === undefined || chainId === null || Number.isNaN(Number(chainId))) return;
    if (!indexed.byChainId[chainId]) return;

    processL2ParentRelation(chainData, indexed, 'chainlist');
    processTestnetParentRelation(chainData, indexed, 'chainlist');

    if (chainData.parent?.bridges) {
      mergeBridges(indexed.byChainId[chainId], chainData.parent.bridges);
    }
  });
}

function indexTheGraphSource(theGraph, indexed, networkIdToChainId) {
  if (Array.isArray(theGraph?.networks)) {
    theGraph.networks.forEach(network => {
      processTheGraphNetwork(network, indexed, networkIdToChainId);
    });
  }
}

function attachSlip44Info(slip44, indexed) {
  if (!slip44) return;
  Object.keys(indexed.byChainId).forEach(chainId => {
    const chain = indexed.byChainId[chainId];
    if (chain.slip44 !== undefined && slip44[chain.slip44]) {
      chain.slip44Info = slip44[chain.slip44];
    }
  });
}

function applyDefaultStatus(indexed) {
  Object.keys(indexed.byChainId).forEach(chainId => {
    const chain = indexed.byChainId[chainId];
    if (!chain.status) chain.status = 'active';
  });
}

// The famous dead networks (Ropsten, Goerli, Mumbai, the Kovan/Goerli-era
// L2 testnets…) carry no status in ANY upstream source, so they used to
// default to 'active'. Seed them from the curated list — but never override
// a status a source explicitly stated, so upstream stays authoritative.
function applyCuratedEolStatus(indexed) {
  Object.values(indexed.byChainId).forEach(chain => {
    if (!chain.status && isKnownEolChain(chain)) {
      chain.status = 'deprecated';
      chain.statusReason = 'curated: known end-of-life network';
    }
  });
}

// "Parent EOL → dependents EOL": a chain built on (l2Of) or testing
// (testnetOf) a deprecated chain is itself deprecated, transitively. The
// fixpoint loop handles L3-and-deeper stacks; propagation never runs upward
// (a dead testnet must not kill its mainnet).
//
// Status precedence, weakest to strongest:
//   1. applyDefaultStatus 'active' fill (no one vouched for the chain)
//   2. curated EOL seed — DEFERS to any explicit source status
//   3. explicit source status (chains.json / chainlist)
//   4. propagation — OVERRIDES even an explicit 'active'
// Propagation deliberately outranks upstream: chains.json still says
// 'active' on e.g. Linea Goerli while its Goerli parent is dead — stale
// child statuses are exactly what this pass exists to correct, and the
// rule-17 validation invariant (no active child of a deprecated parent)
// is only satisfiable if propagation wins. Do not add an explicit-status
// exemption here without removing that rule.
function propagateDeprecatedStatus(indexed) {
  const chains = Object.values(indexed.byChainId);
  let changed = true;
  while (changed) {
    changed = false;
    for (const chain of chains) {
      if (chain.status === 'deprecated') continue;
      const deadParent = (chain.relations || []).find(r =>
        (r.kind === 'l2Of' || r.kind === 'testnetOf') &&
        r.chainId !== undefined &&
        indexed.byChainId[r.chainId]?.status === 'deprecated'
      );
      if (deadParent) {
        chain.status = 'deprecated';
        chain.statusReason = `inherited: ${deadParent.kind} chain ${deadParent.chainId} is deprecated`;
        changed = true;
      }
    }
  }
}

function addReverseRelations(indexed) {
  Object.keys(indexed.byChainId).forEach(chainId => {
    const chain = indexed.byChainId[chainId];
    if (!chain.relations || !Array.isArray(chain.relations)) return;

    chain.relations.forEach(relation => {
      if (relation.kind === 'testnetOf' && relation.chainId !== undefined) {
        const mainnetChain = indexed.byChainId[relation.chainId];
        if (mainnetChain) {
          const existing = mainnetChain.relations.find(
            r => r.kind === 'mainnetOf' && r.chainId === Number.parseInt(chainId, 10)
          );
          if (!existing) {
            mainnetChain.relations.push({
              kind: 'mainnetOf',
              network: chain.name || chain.shortName || chainId.toString(),
              chainId: Number.parseInt(chainId, 10),
              source: relation.source
            });
          }
        }
      }

      if (relation.kind === 'l2Of' && relation.chainId !== undefined) {
        const parentChain = indexed.byChainId[relation.chainId];
        if (parentChain) {
          const existing = parentChain.relations.find(
            r => r.kind === 'parentOf' && r.chainId === Number.parseInt(chainId, 10)
          );
          if (!existing) {
            parentChain.relations.push({
              kind: 'parentOf',
              network: chain.name || chain.shortName || chainId.toString(),
              chainId: Number.parseInt(chainId, 10),
              source: relation.source
            });
          }
        }
      }
    });
  });
}

// Tags that this function attaches solely because L2BEAT classified the chain.
// Listed here so the stale-cleanup pass can drop them when a project disappears.
const L2BEAT_DERIVED_TAGS = new Set(['L2', 'ZK', 'Validium', 'Optimium']);

export function indexL2BeatSource(l2beat, indexed) {
  // l2beat itself missing (e.g. data load skipped entirely) → no-op.
  if (!l2beat) return;

  // Normalize project chainIds to numbers up front so all downstream
  // comparisons (Set membership + byChainId lookups) use one type.
  const projects = Array.isArray(l2beat.projects) ? l2beat.projects : [];
  const normalizedProjects = projects
    .map(p => ({ ...p, chainId: Number(p.chainId) }))
    .filter(p => Number.isSafeInteger(p.chainId));
  const freshChainIds = new Set(normalizedProjects.map(p => p.chainId));

  // Stale cleanup: a chain that previously had l2Beat data but isn't in the
  // fresh project list (project removed from L2BEAT, or empty refresh) loses
  // its l2Beat field, the 'l2beat' source, and any L2BEAT-attributable tags.
  // Tag cleanup is conservative — only tags that this function is the sole
  // emitter of are removed.
  for (const chain of Object.values(indexed.byChainId)) {
    if (chain.l2Beat && !freshChainIds.has(chain.chainId)) {
      delete chain.l2Beat;
      if (Array.isArray(chain.sources)) {
        chain.sources = chain.sources.filter(s => s !== 'l2beat');
      }
      if (Array.isArray(chain.tags)) {
        chain.tags = chain.tags.filter(t => !L2BEAT_DERIVED_TAGS.has(t));
      }
    }
  }

  for (const project of normalizedProjects) {
    const chain = indexed.byChainId[project.chainId];
    if (!chain) continue;

    chain.l2Beat = {
      slug: project.slug,
      displayName: project.displayName,
      stage: project.stage,
      category: project.category,
      stack: project.stack,
      daLayer: project.daLayer,
      hostChainId: project.hostChainId,
      purposes: project.purposes ?? [],
      tvs: project.tvs,
      tvsBreakdown: project.tvsBreakdown,
      activity: project.activity,
      links: project.links,
      riskView: project.riskView,
      milestones: project.milestones,
      shortName: project.shortName ?? null,
      layer: project.layer ?? null,
      isUnderReview: project.isUnderReview ?? null,
      hostChain: project.hostChain ?? null,
      ecosystem: project.ecosystem ?? null,
      stacks: project.stacks ?? [],
      gasTokens: project.gasTokens ?? [],
      associatedTokens: project.associatedTokens ?? [],
      badges: project.badges ?? [],
      risks: project.risks ?? [],
      tvsChange7d: project.tvsChange7d ?? null,
      tvsAsOf: project.tvsAsOf ?? null,
      url: project.url ?? null,
      dataFreshness: l2beat.source,
      fetchedAt: l2beat.fetchedAt
    };

    if (!Array.isArray(chain.tags)) chain.tags = [];
    if (!chain.tags.includes('L2')) chain.tags.push('L2');
    if (project.category === 'ZK Rollup' && !chain.tags.includes('ZK')) {
      chain.tags.push('ZK');
    }
    if (project.category === 'Validium' && !chain.tags.includes('Validium')) {
      chain.tags.push('Validium');
    }
    if (project.category === 'Optimium' && !chain.tags.includes('Optimium')) {
      chain.tags.push('Optimium');
    }

    if (!Array.isArray(chain.sources)) chain.sources = [];
    if (!chain.sources.includes('l2beat')) chain.sources.push('l2beat');
  }
}

export function indexDefiLlamaSource(defillama, indexed) {
  if (!defillama) return;

  const entries = Array.isArray(defillama.chains) ? defillama.chains : [];
  const fresh = new Map();
  for (const entry of entries) {
    const chainId = Number(entry?.chainId);
    if (Number.isSafeInteger(chainId)) fresh.set(chainId, entry);
  }

  for (const chain of Object.values(indexed.byChainId)) {
    if (chain.defillama && !fresh.has(chain.chainId)) {
      delete chain.defillama;
      if (Array.isArray(chain.sources)) chain.sources = chain.sources.filter(s => s !== 'defillama');
    }
  }

  for (const [chainId, entry] of fresh) {
    const chain = indexed.byChainId[chainId];
    if (!chain) continue;
    const { chainId: _ignored, ...metadata } = entry;
    chain.defillama = { ...metadata, dataFreshness: defillama.source, fetchedAt: defillama.fetchedAt };
    if (!Array.isArray(chain.sources)) chain.sources = [];
    if (!chain.sources.includes('defillama')) chain.sources.push('defillama');
  }
}

const iconWords = (kind, names) => new Set(names.flatMap(name => String(name ?? '').toLowerCase().split(/[^a-z0-9]+/))
  .filter(w => w && !/^\d+$/.test(w) && !kind.has(w)));

/** Two sets of name words share one, whole or as the start of the other ("okx" / "okxchain"). */
function shareWord(a, b) {
  for (const x of a) {
    for (const y of b) {
      if (x === y || (Math.min(x.length, y.length) >= 3 && (x.startsWith(y) || y.startsWith(x)))) return true;
    }
  }
  return false;
}

/**
 * A chain's own name words. DefiLlama's names are joined by chain ID with no identity check, so
 * they count only when they agree with the registry's: on a reused ID (42 is Kovan in the
 * registry, LUKSO in DefiLlama) they would otherwise vouch for the other network's icon.
 */
function chainIconWords(chain, kind) {
  const own = iconWords(kind, [
    chain.name, chain.shortName, chain.theGraph?.id, chain.theGraph?.fullName,
    ...(Array.isArray(chain.theGraph?.aliases) ? chain.theGraph.aliases.filter(a => !/^evm-\d+$/.test(a)) : [])
  ]);
  const llama = iconWords(kind, [chain.defillama?.name, ...(Array.isArray(chain.defillama?.aliases) ? chain.defillama.aliases : [])]);
  if (own.size && llama.size && !shareWord(own, llama)) return own;
  return new Set([...own, ...llama]);
}

/**
 * Attach a network icon (`chain.icon`) from web3icons, joined by chain ID.
 *
 * Chain IDs get reused (web3icons lists 10001 as EthereumPoW, the registry as Smart Bitcoin Cash
 * Testnet), so a listed icon is refused on positive evidence: both names have distinctive words
 * (the registry's kind words set aside) and share none. A chain that takes its listed icon gets
 * 'web3icons' in `sources`.
 *
 * A chain web3icons does not list borrows an icon, marked `inheritedFrom` (the chain ID it came
 * from) and `via`:
 *   - `testnetOf`: the icon of the main network the registry says it is a test network of;
 *   - `family`: the icon of its research family, when every listed chain of that family is
 *     drawn with the same file (a family whose chains carry different icons lends none). A test
 *     network borrows on the family alone; any other chain is a brand of its own unless its
 *     name says otherwise, so it must also share a name word with the chain it borrows from
 *     (a family can be a shared stack: "OP Stack" lends Optimism's icon to no other mainnet).
 * Idempotent, and clears icons the source no longer lists.
 */
export function indexWeb3IconsSource(web3icons, indexed) {
  if (!web3icons || !indexed?.byChainId) return;

  const chains = Object.values(indexed.byChainId);
  for (const chain of chains) {
    if (!chain.icon) continue;
    delete chain.icon;
    if (Array.isArray(chain.sources)) chain.sources = chain.sources.filter(s => s !== 'web3icons');
  }

  const kind = kindWordsOf(chains);
  const lenderWords = new Map(); // chain -> its own name words plus those of its web3icons entry
  for (const network of Array.isArray(web3icons.networks) ? web3icons.networks : []) {
    const chain = indexed.byChainId[Number(network?.chainId)];
    if (!chain || chain.icon || !network.icon || !network.dir || !Array.isArray(network.variants) || !network.variants.length) continue;
    const theirs = iconWords(kind, [network.name, network.shortName, network.id, network.icon]);
    const ours = chainIconWords(chain, kind);
    if (theirs.size && ours.size && !shareWord(theirs, ours)) continue;
    const variants = iconUrls(network.dir, network.icon, network.variants);
    chain.icon = { id: network.icon, url: variants[network.variants[0]], variants, source: 'web3icons' };
    lenderWords.set(chain, new Set([...theirs, ...ours]));
    if (!Array.isArray(chain.sources)) chain.sources = [];
    if (!chain.sources.includes('web3icons')) chain.sources.push('web3icons');
  }

  const byFamily = new Map(); // family -> the one listed chain whose icon its listed chains share, or null
  for (const chain of lenderWords.keys()) {
    if (!chain.family) continue;
    const known = byFamily.get(chain.family);
    if (known === undefined) byFamily.set(chain.family, chain);
    else if (known && known.icon.url !== chain.icon.url) byFamily.set(chain.family, null);
  }
  for (const chain of chains) {
    if (chain.icon) continue;
    const main = (Array.isArray(chain.relations) ? chain.relations : [])
      .filter(r => r.kind === 'testnetOf').map(r => indexed.byChainId[r.chainId]).find(c => lenderWords.has(c));
    if (main) { chain.icon = { ...main.icon, inheritedFrom: main.chainId, via: 'testnetOf' }; continue; }
    const relative = chain.family ? byFamily.get(chain.family) : null;
    if (!relative) continue;
    const isTestnet = Array.isArray(chain.tags) && chain.tags.includes('Testnet');
    if (!isTestnet && !shareWord(chainIconWords(chain, kind), lenderWords.get(relative))) continue;
    chain.icon = { ...relative.icon, inheritedFrom: relative.chainId, via: 'family' };
  }
}

/**
 * The Testnet tag, from every source's claim (src/domain/networkType.js). Runs once all three
 * registries are in, so no single source's hint tags a chain the others call a mainnet.
 */
export function applyNetworkType(indexed, raw) {
  const decided = classifyNetworkTypes(indexed, raw);
  Object.values(indexed.byChainId).forEach(chain => {
    const isTestnet = decided.get(chain.chainId)?.isTestnet === true;
    if (!Array.isArray(chain.tags)) chain.tags = [];
    const has = chain.tags.includes('Testnet');
    if (isTestnet && !has) chain.tags.unshift('Testnet');
    if (!isTestnet && has) chain.tags = chain.tags.filter(t => t !== 'Testnet');
  });
}

/**
 * Raw source entries by chain id, as the indexer and the snapshot path both read them, without the
 * entries an identity conflict left out of a record (`identityConflicts`: {chainId, excluded}).
 */
export function rawEntriesByChainId({ chains, chainlist, theGraph }, identityConflicts = []) {
  const excluded = new Set((identityConflicts ?? []).flatMap(c => (c.excluded ?? []).map(source => `${source}:${c.chainId}`)));
  const keep = (source, map) => {
    for (const id of [...map.keys()]) if (excluded.has(`${source}:${id}`)) map.delete(id);
    return map;
  };
  return {
    chains: keep('chains', byChainIdMap(Array.isArray(chains) ? chains : [], c => Number(c?.chainId))),
    chainlist: keep('chainlist', byChainIdMap(Array.isArray(chainlist) ? chainlist : [], c => Number(c?.chainId))),
    theGraph: keep('theGraph', byChainIdMap(theGraph?.networks ?? [], graphChainId))
  };
}

// Each chain's parent as the sources file it (chains.json's, else chainlist's): `eip155-<id>`.
function parentIdOf(raw, id) {
  const entry = raw.chains.get(id)?.parent ? raw.chains.get(id) : raw.chainlist.get(id);
  const m = /^eip155-(\d+)$/.exec(String(entry?.parent?.chain ?? ''));
  return m ? Number(m[1]) : null;
}

// Chains on a parent cycle (A under B under A): their parents give no hint, here and in
// validation alike, so neither can decide the other.
function parentCycles(raw, ids) {
  const onCycle = new Set();
  const done = new Set();
  for (const start of ids) {
    const path = [];
    const index = new Map();
    let id = start;
    while (id != null && !done.has(id) && !index.has(id)) {
      index.set(id, path.length);
      path.push(id);
      id = parentIdOf(raw, id);
    }
    if (id != null && index.has(id)) for (const c of path.slice(index.get(id))) onCycle.add(c);
    for (const c of path) done.add(c);
  }
  return onCycle;
}

/**
 * Mainnet or test network for every chain, and the context (learned test words, decided types,
 * hint reliability) that validation's rule 2 reads the same claims with. Also run on a snapshot
 * loaded at startup, which was indexed by another process.
 *   1. Each chain's own claims — no parent, no hostnames — with hint reliability trained on them.
 *   2. Test-network words learned from those decisions (no chain is tagged yet when this runs),
 *      kept as this index's fixed set.
 *   3. The full claims: hostnames, and the parent's type resolved recursively, so an L3 sees its
 *      L2's inferred type; a parent on a parent cycle gives no hint. Reliability is retrained on them.
 * @returns {Map<number, {isTestnet:boolean, decidedBy:object|null}>}
 */
export function classifyNetworkTypes(indexed, raw) {
  const ids = [...new Set([...Object.keys(indexed.byChainId).map(Number), ...raw.chains.keys(), ...raw.chainlist.keys(), ...raw.theGraph.keys()])];
  const entriesOf = (id) => ({ chains: raw.chains.get(id), chainlist: raw.chainlist.get(id), theGraph: raw.theGraph.get(id) });
  const cyclic = parentCycles(raw, ids);
  const typeIn = (map) => (id) => {
    if (cyclic.has(id)) return null;
    const r = map.get(id);
    return r?.decidedBy ? (r.isTestnet ? 'testnet' : 'mainnet') : null;
  };

  setNetworkTypeContext({});
  const own = new Map(ids.map(id => [id, networkTypeClaims(entriesOf(id))]));
  learnHintReliability(own.values());
  const first = new Map(ids.map(id => [id, resolveNetworkType(own.get(id))]));

  const provisional = Object.values(indexed.byChainId).map(chain => ({
    ...chain,
    tags: [...(first.get(chain.chainId)?.isTestnet ? ['Testnet'] : []), ...(chain.tags ?? []).filter(t => t !== 'Testnet')]
  }));
  learnNetworkWords(provisional);
  const words = new Set(testNetworkWords());
  const isTestWord = (w) => words.has(String(w ?? '').toLowerCase());

  learnHintReliability(ids.map(id => networkTypeClaims(entriesOf(id), { isTestWord, typeOf: typeIn(first) })));
  const final = new Map();
  const visiting = new Set();
  const resolveFinal = (id) => {
    if (final.has(id)) return final.get(id);
    if (visiting.has(id) || !own.has(id)) return first.get(id) ?? null;
    visiting.add(id);
    const typeOf = (parent) => {
      if (cyclic.has(parent)) return null;
      const r = resolveFinal(parent);
      return r?.decidedBy ? (r.isTestnet ? 'testnet' : 'mainnet') : null;
    };
    const decided = resolveNetworkType(networkTypeClaims(entriesOf(id), { isTestWord, typeOf }));
    visiting.delete(id);
    final.set(id, decided);
    return decided;
  };
  for (const id of ids) resolveFinal(id);
  setNetworkTypeContext({ isTestWord, typeOf: typeIn(final) });
  return final;
}

function byChainIdMap(list, idOf) {
  const map = new Map();
  for (const entry of list) {
    const id = idOf(entry);
    if (Number.isFinite(id) && !map.has(id)) map.set(id, entry);
  }
  return map;
}

/**
 * Index all data into a searchable structure.
 */
export function indexData(theGraph, chainlist, chains, slip44, l2beat, defillama = null, web3icons = null) {
  const indexed = {
    byChainId: {},
    byName: {},
    all: [],
    identityConflicts: []
  };

  // A source naming a different network under a chain ID stays out of that chain's record
  // (src/domain/sourceIdentity.js); validation rule 20 reports it with each source's word.
  const conflicts = findIdentityConflicts({ theGraph, chainlist, chains });
  const excluded = (source, id) => conflicts.get(Number(id))?.excluded.includes(source) ?? false;
  const cleanChains = Array.isArray(chains) ? chains.filter(c => !excluded('chains', c?.chainId)) : chains;
  const cleanChainlist = Array.isArray(chainlist) ? chainlist.filter(c => !excluded('chainlist', c?.chainId)) : chainlist;
  const cleanTheGraph = Array.isArray(theGraph?.networks)
    ? { ...theGraph, networks: theGraph.networks.filter(n => !excluded('theGraph', graphChainId(n))) }
    : theGraph;
  indexed.identityConflicts = [...conflicts].map(([chainId, c]) => ({ chainId, ...c }));

  const networkIdToChainId = buildNetworkIdToChainIdMap(cleanTheGraph);

  indexChainsSource(cleanChains, indexed);
  indexChainlistSource(cleanChainlist, indexed);
  indexTheGraphSource(cleanTheGraph, indexed, networkIdToChainId);
  applyNetworkType(indexed, rawEntriesByChainId({ chains: cleanChains, chainlist: cleanChainlist, theGraph: cleanTheGraph }));
  attachSlip44Info(slip44, indexed);
  attachStatusPages(indexed);
  attachForums(indexed);
  attachNetworkResearch(indexed);
  // Status resolution order matters: curated EOL seeds (only where no source
  // stated a status) → propagate deprecated to l2Of/testnetOf dependents →
  // default the rest to 'active'.
  applyCuratedEolStatus(indexed);
  propagateDeprecatedStatus(indexed);
  applyDefaultStatus(indexed);
  addReverseRelations(indexed);
  indexL2BeatSource(l2beat, indexed);
  indexDefiLlamaSource(defillama, indexed);
  indexWeb3IconsSource(web3icons, indexed);

  indexed.all = Object.values(indexed.byChainId);

  return indexed;
}
