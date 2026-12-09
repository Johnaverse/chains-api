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

  it('claims each chain id for at most one network', () => {
    const seen = new Map();
    for (const n of dataset.networks) {
      for (const id of n.chainIds) {
        expect(Number.isInteger(id), `${n.network} id ${id}`).toBe(true);
        expect(seen.get(id), `chain ${id} in ${n.network}`).toBeUndefined();
        seen.set(id, n.network);
      }
    }
  });
});
