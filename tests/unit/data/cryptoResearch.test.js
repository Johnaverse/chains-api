import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const dataset = JSON.parse(readFileSync(join(process.cwd(), 'data', 'crypto-research.json'), 'utf8'));
const FIELDS = ['accountSignatures', 'consensusSignatures', 'hashes', 'transport', 'zkProofs'];

describe('data/crypto-research.json', () => {
  it('has the dataset header', () => {
    expect(typeof dataset.source).toBe('string');
    expect(Number.isNaN(Date.parse(dataset.updatedAt))).toBe(false);
    expect(dataset.networks.length).toBeGreaterThan(0);
  });

  it('gives every network its primitives, sources and a known confidence', () => {
    for (const n of dataset.networks) {
      expect(n.network, 'network').toBeTruthy();
      for (const f of FIELDS) expect(typeof n[f], `${n.network}.${f}`).toBe('string');
      expect(['high', 'medium', 'low']).toContain(n.confidence);
      expect(Array.isArray(n.sources)).toBe(true);
      for (const s of n.sources) expect(s.url).toMatch(/^https:\/\//);
      for (const v of n.verified ?? []) {
        expect(['confirmed', 'corrected', 'unconfirmed']).toContain(v.result);
      }
    }
  });

  it('gives every network a unique id', () => {
    const ids = dataset.networks.map((n) => n.id);
    for (const id of ids) expect(id).toMatch(/^[a-z0-9][a-z0-9-]*$/);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('claims each chain id once, across the networks and the chain assignments', () => {
    const seen = new Map();
    const claim = (id, owner) => {
      expect(Number.isInteger(id), `${owner} id ${id}`).toBe(true);
      expect(seen.get(id), `chain ${id} in ${owner}`).toBeUndefined();
      seen.set(id, owner);
    };
    for (const n of dataset.networks) for (const id of n.chainIds) claim(id, n.id);
    for (const c of dataset.chains ?? []) claim(c.chainId, `chains[] -> ${c.network}`);
  });

  it('assigns each chain to a known network with its basis and evidence', () => {
    const ids = new Set(dataset.networks.map((n) => n.id));
    for (const c of dataset.chains ?? []) {
      expect(ids.has(c.network), `chain ${c.chainId} -> ${c.network}`).toBe(true);
      expect(['repository', 'repository-review', 'relation']).toContain(c.basis);
      if (c.basis === 'relation') {
        expect(seen(c.relatedChainId), `chain ${c.chainId} related ${c.relatedChainId}`).toBe(true);
      } else {
        // GitHub owner/name, or the full URL of a repository hosted elsewhere (GitLab, Bitbucket)
        expect(c.repository, `chain ${c.chainId}`).toMatch(/^([\w.-]+\/[\w.-]+|https:\/\/\S+)$/);
        expect(c.evidence.length, `chain ${c.chainId}`).toBeGreaterThan(0);
      }
      for (const u of c.evidence) expect(u).toMatch(/^https:\/\//);
    }
    function seen(id) {
      return dataset.networks.some((n) => n.chainIds.includes(id));
    }
  });
});
