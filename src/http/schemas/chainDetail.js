// These schemas describe the public projection, not the raw registry/index. Keep
// research objects extensible: the checked-in exports can add audited metadata,
// and Fastify's response serializer otherwise silently drops undeclared fields.
const string = { type: 'string' };
const nullableString = { type: ['string', 'null'] };
const nullableNumber = { type: ['number', 'null'] };
const strings = { type: 'array', items: string };
const array = items => ({ type: 'array', items });
const object = properties => ({ type: 'object', properties, additionalProperties: true });

const evidenceProperties = {
  status: nullableString,
  audit: nullableString,
  evidence: strings
};

// Post-quantum cryptography readiness (src/sources/pqcResearch.js); shared with /pqc.
export const pqcScheme = object({
  scheme: { type: 'string', description: 'Standard name: ML-DSA-65, Falcon-512, SLH-DSA-SHA2-128s, XMSS, WOTS+, ML-KEM-768, hash-based, lattice or unspecified.' },
  family: { type: 'string', description: 'lattice, hash-based, isogeny, code-based or unspecified.' },
  use: { type: 'string', description: 'What it protects: accounts, consensus, precompile, vault, light-client, p2p, identity or proofs.' },
  stage: { type: 'string', description: 'mainnet, testnet, planned or discussed.' }
});
export const pqcEvidence = object({ url: string, date: nullableString, title: nullableString });
export const pqcBlock = object({
  status: { type: 'string', description: 'supported (PQ signatures for accounts on mainnet), partial (another PQ component on mainnet, or testnet only), planned, discussed, not_supported (reviewed, none found) or unknown.' },
  network: nullableString,
  summary: nullableString,
  schemes: array(pqcScheme),
  since: nullableString,
  evidence: array(pqcEvidence),
  checkedAt: nullableString
});

const requirement = object({
  component: string,
  metric: string,
  value: {
    type: ['number', 'string', 'boolean', 'null'],
    description: 'Publisher value, unchanged. Missing or null does not mean zero.'
  },
  min: nullableNumber,
  max: nullableNumber,
  unit: { ...nullableString, description: 'Original published unit; never converted.' },
  qualifier: string,
  notes: nullableString,
  source: string
});

const hardwareProfile = object({
  id: string,
  role: string,
  level: string,
  scope: string,
  client: nullableString,
  clientVersion: nullableString,
  deployment: string,
  verification: { ...string, description: 'Includes unresolved profiles; these are unverified.' },
  notes: nullableString,
  verificationNotes: nullableString,
  evidence: strings,
  requirements: array(requirement),
  requiredWhen: nullableString,
  sizing: nullableString,
  historicalStateEra: nullableString,
  prerequisiteFor: array(object({
    role: string, requiredWhen: string, sizing: string, notes: nullableString, sources: strings
  })),
  snapshotArtifact: object({
    file: string,
    type: string,
    url: string,
    publishedAt: nullableString,
    sizes: array(object({ value: nullableNumber, unit: string, source: string }))
  }),
  dependencies: array(object({
    component: string,
    requiredWhen: nullableString,
    clientOptions: strings,
    selfHosted: { type: 'boolean' },
    hosting: nullableString,
    sizing: nullableString,
    notes: nullableString,
    sources: strings
  }))
});

const research = {
  ...object({
    family: nullableString,
    coverage: nullableString,
    auditStatus: nullableString,
    checkedAt: nullableString,
    updatedAt: nullableString,
    repositories: array(object({
      url: string, repo: nullableString, kind: string, kindLabel: string, ...evidenceProperties
    })),
    papers: array(object({ url: string, title: string, ...evidenceProperties })),
    features: array(object({ text: string, ...evidenceProperties })),
    forums: array(object({
      url: string,
      title: string,
      type: string,
      relationship: string,
      scope: string,
      access: string,
      activity: string,
      lastActivity: nullableString,
      verification: string,
      notes: nullableString,
      evidence: strings
    })),
    forumsCheckedAt: nullableString,
    forumsStatus: nullableString,
    channels: array(object({
      platform: string,
      url: string,
      canonicalUrl: nullableString,
      title: string,
      mode: string,
      audience: strings,
      language: nullableString,
      relationship: string,
      scope: string,
      access: string,
      invitation: string,
      lastActivity: nullableString,
      alternateInvites: strings,
      verification: string,
      notes: nullableString,
      evidence: strings,
      activity: { ...nullableString, description: 'Research-time activity assessment, not current responsiveness.' },
      checkedAt: nullableString,
      evidenceMode: nullableString,
      current_availability_checks: {
        ...array(object({
          platform: string,
          url: string,
          checked_at_utc: nullableString,
          status: string,
          observed_title: nullableString,
          resolved_url: nullableString,
          evidence_urls: strings,
          activity_status: nullableString,
          latest_observed_activity: nullableString,
          observed_historical_status: nullableString,
          notes: nullableString,
          evidence_mode: nullableString
        })),
        description: 'Optional raw availability evidence, preserved verbatim; not a live probe.'
      },
      independent_verification: {
        ...object({ checked_at_utc: nullableString, status: string, source_urls: strings, evidence_mode: nullableString, notes: nullableString }),
        description: 'Optional raw independent-verification metadata, preserved verbatim.'
      }
    })),
    channelsCheckedAt: nullableString,
    channelsIdentityStatus: nullableString,
    channelsStatus: nullableString,
    hardware: {
      ...object({
        status: nullableString,
        identityStatus: nullableString,
        checkedAt: nullableString,
        notes: nullableString,
        sources: array(object({ url: string, title: nullableString, access: nullableString, notes: nullableString })),
        profiles: array(hardwareProfile)
      }),
      description: 'Static research, including status, notes and sources when no sizing profile was found. All profiles are retained, including unresolved and conditionally required unsized components.'
    }
  }),
  description: 'Detail-only audited research. Optional source metadata is retained at every level. Absent if no research items or hardware research entry exist; omitted from list and search responses.'
};

export const chainDetailSchema = {
  ...object({
    chainId: { type: 'integer' },
    name: string,
    shortName: nullableString,
    'theGraph-id': string,
    fullName: nullableString,
    caip2Id: string,
    aliases: strings,
    nativeCurrency: object({ name: string, symbol: string, decimals: { type: 'integer' } }),
    explorers: array({
      anyOf: [string, object({ name: string, url: string, standard: nullableString, icon: nullableString })]
    }),
    infoURL: string,
    infoURLSource: string,
    registryInfoURL: nullableString,
    family: string,
    sources: strings,
    tags: strings,
    status: string,
    statusReason: string,
    bridges: array({ anyOf: [string, object({ url: string })] }),
    forumUrl: string,
    sourceStatus: { type: 'string', description: 'Whether the node software is open source: open_source, open_stack, closed_source or unknown.' },
    source: object({
      status: string,
      software: nullableString,
      basis: nullableString,
      repositories: strings,
      origin: nullableString,
      checkedAt: nullableString
    }),
    pqcStatus: { type: 'string', description: 'Post-quantum cryptography readiness: supported, partial, planned, discussed, not_supported or unknown.' },
    pqc: pqcBlock,
    l2Beat: object({
      slug: string,
      displayName: string,
      stage: nullableString,
      category: nullableString,
      stack: nullableString,
      daLayer: nullableString,
      hostChainId: { type: ['integer', 'null'] },
      purposes: strings,
      tvs: nullableNumber,
      tvsBreakdown: { description: 'L2BEAT value-secured breakdown, when available.' },
      activity: { description: 'L2BEAT activity metrics, when available.' },
      links: { description: 'L2BEAT project links, when available.' },
      riskView: { description: 'L2BEAT risk assessment, when available.' },
      milestones: { description: 'L2BEAT project milestones, when available.' },
      shortName: nullableString,
      layer: { ...nullableString, description: 'layer2 or layer3.' },
      isUnderReview: { type: ['boolean', 'null'], description: 'L2BEAT is reviewing the project again: its stage and risks may be out of date.' },
      hostChain: { ...nullableString, description: 'Name of the chain the project settles on.' },
      ecosystem: nullableString,
      stacks: strings,
      gasTokens: strings,
      associatedTokens: { ...strings, description: "The project's own tokens that count in its value secured." },
      badges: strings,
      risks: array(object({
        name: string,
        value: nullableString,
        sentiment: { ...nullableString, description: 'good, neutral, warning, bad or UnderReview.' },
        description: nullableString
      })),
      tvsChange7d: { ...nullableNumber, description: 'Change of the value secured over 7 days, as a fraction (0.05 is +5%).' },
      tvsAsOf: nullableString,
      url: { ...nullableString, description: 'The project on the L2BEAT (ETHBEAT) website.' },
      dataFreshness: string,
      fetchedAt: nullableString
    }),
    defillama: object({
      name: string,
      aliases: strings,
      website: nullableString,
      twitter: nullableString,
      github: strings,
      symbol: nullableString,
      gasTokenSymbol: nullableString,
      geckoId: nullableString,
      gasTokenGeckoId: nullableString,
      cmcId: nullableString,
      categories: strings,
      parent: {
        ...object({ chain: string, types: strings, da: nullableString }),
        type: ['object', 'null']
      },
      deprecated: { type: 'boolean' },
      deadFrom: nullableString,
      dataFreshness: string,
      fetchedAt: nullableString
    }),
    icon: {
      ...object({
        id: { ...string, description: 'web3icons file name of the icon.' },
        url: { ...string, description: 'The icon as an SVG (its first listed variant).' },
        variants: { ...object({ branded: string, mono: string, background: string }), description: 'SVG URL per rendering web3icons draws of this icon.' },
        source: string,
        inheritedFrom: { type: 'integer', description: 'Set when web3icons does not list this chain: the chain ID whose icon is shown instead.' },
        via: { ...string, description: "How an inherited icon was reached: 'testnetOf' (its main network) or 'family' (its research family)." }
      }),
      description: 'Network icon from web3icons (MIT), joined by chain ID. Absent when web3icons draws neither this chain nor a relative of it.'
    },
    research,
    price: {
      ...object({
        usd: { type: 'number' },
        vol24h: nullableNumber,
        marketCap: nullableNumber,
        asOf: nullableString,
        stale: { type: 'boolean' },
        updatedAt: string
      }),
      type: ['object', 'null'],
      description: 'Native-asset USD quote, or null when unavailable. Stale quotes retain price and age but null volume and market cap.'
    }
  }),
  required: ['chainId', 'price'],
  description: 'A single chain metadata projection, with optional static research and native-asset price. RPC endpoints and relations have separate routes.'
};

export const chainErrorSchema = {
  type: 'object',
  properties: { error: string },
  required: ['error']
};
