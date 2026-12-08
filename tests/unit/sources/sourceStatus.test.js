import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  getSourceStatus, SOURCE_STATUSES, _setNetworkResearchForTests, _setSourceResearchForTests
} from '../../../src/sources/networkResearch.js';
import { _setSuperchainChainsForTests } from '../../../src/sources/superchainRegistry.js';
import { filterChainsBySource } from '../../../src/store/queries.js';

const row = (url, kind) => ({ url, repo: url.replace('https://github.com/', ''), kind, kindLabel: kind, status: 'checked', audit: 'confirmed', evidence: [] });
const DATASET = {
  updatedAt: '2026-12-08T00:00:00Z',
  networks: [
    { chainId: 488, repositories: [row('https://github.com/BlackFortGroup/bxn-ansible', 'packaging')], papers: [], features: [] },
    // Docs and contracts only: not the network's node.
    { chainId: 500, repositories: [row('https://github.com/x/docs', 'other'), row('https://github.com/x/contracts', 'contracts')], papers: [], features: [] },
    // A node repository the client registry review excluded as unrelated.
    { chainId: 501, repositories: [row('https://github.com/someone/notes', 'node')], papers: [], features: [] },
    // Linked, but the review keeps the repository for another chain only.
    { chainId: 502, repositories: [row('https://github.com/shared/node', 'node')], papers: [], features: [] },
    // Only a binary distribution is linked.
    { chainId: 503, repositories: [row('https://github.com/anubis/geth', 'node')], papers: [], features: [] },
    // Binaries beside real source: the source decides.
    { chainId: 504, repositories: [row('https://github.com/w/bin', 'packaging'), row('https://github.com/w/src', 'node')], papers: [], features: [] }
  ]
};
const OVERRIDES = {
  reviewedAt: '2026-12-01',
  repositories: {
    'github:someone/notes': { role: 'unrelated', poll: false, exclude: true },
    'github:shared/node': { role: 'client', poll: true, keep: [600] },
    'github:x/added': { role: 'client', poll: true, add: { 700: 'execution' } },
    // No role: the kind given with each added chain decides.
    'github:erigontech/erigon': { add: { 1: 'execution', 710: 'docs' } },
    'github:anubis/geth': { role: 'client-fork', poll: false, binaries: true },
    'github:w/bin': { role: 'node-packaging', poll: false, binaries: true }
  }
};
const REVIEW = {
  updatedAt: '2026-12-08T01:00:00Z',
  networks: [
    { chainId: 500, status: 'closed_source', software: 'own client', basis: 'Binaries only.' },
    { chainId: 801, status: 'open_stack', software: 'op-geth (Conduit)', basis: 'conduit-op-reth client string.', checkedAt: '2026-12-08T00:30:00Z' },
    { chainId: 488, status: 'closed_source', basis: 'outranked by the linked repository' },
    { chainId: 802, status: 'nonsense' }
  ]
};

let dir;
const write = (name, value) => { const p = join(dir, name); writeFileSync(p, JSON.stringify(value)); return p; };

beforeAll(() => { dir = mkdtempSync(join(tmpdir(), 'source-')); });
afterAll(() => rmSync(dir, { recursive: true, force: true }));
afterEach(() => { _setNetworkResearchForTests(); _setSourceResearchForTests(); _setSuperchainChainsForTests([]); });

function useFixtures() {
  _setNetworkResearchForTests(write('d.json', DATASET), undefined, undefined, undefined, write('o.json', OVERRIDES));
  _setSourceResearchForTests(write('s.json', REVIEW));
  _setSuperchainChainsForTests([]);
}

describe('source status', () => {
  it('is open_source when a node or packaging repository is linked, outranking the review', () => {
    useFixtures();
    expect(getSourceStatus(488)).toMatchObject({ status: 'open_source', origin: 'repositories', repositories: ['https://github.com/BlackFortGroup/bxn-ansible'] });
  });

  it('takes the review where no node repository counts', () => {
    useFixtures();
    // Docs and contracts are not node source.
    expect(getSourceStatus(500)).toMatchObject({ status: 'closed_source', origin: 'review', software: 'own client', checkedAt: REVIEW.updatedAt });
    expect(getSourceStatus(801)).toMatchObject({ status: 'open_stack', checkedAt: '2026-12-08T00:30:00Z' });
  });

  it('applies the client registry review: excluded, kept elsewhere, and added links', () => {
    useFixtures();
    expect(getSourceStatus(501).status).toBe('unknown');
    expect(getSourceStatus(502).status).toBe('unknown');
    expect(getSourceStatus(700)).toMatchObject({ status: 'open_source', repositories: ['https://github.com/x/added'] });
  });

  it('makes a chain whose only linked repository ships binaries closed_source', () => {
    useFixtures();
    expect(getSourceStatus(503)).toMatchObject({ status: 'closed_source', origin: 'repositories', repositories: ['https://github.com/anubis/geth'] });
    expect(getSourceStatus(504)).toMatchObject({ status: 'open_source', repositories: ['https://github.com/w/src'] });
  });

  it('reads the kind of a link the review added without a role', () => {
    useFixtures();
    expect(getSourceStatus(1)).toMatchObject({ status: 'open_source', repositories: ['https://github.com/erigontech/erigon'] });
    expect(getSourceStatus(710).status).toBe('unknown');
  });

  it('is unknown when not reviewed, or the review status is not one of the four', () => {
    useFixtures();
    expect(getSourceStatus(999)).toEqual({ status: 'unknown', software: null, basis: null, repositories: [], origin: null, checkedAt: null });
    expect(getSourceStatus(802).status).toBe('unknown');
    expect(SOURCE_STATUSES).toEqual(['open_source', 'open_stack', 'closed_source', 'unknown']);
  });

  it('counts a chain listed in the OP superchain-registry as open source', () => {
    useFixtures();
    _setSuperchainChainsForTests([{ chainId: 801, identifier: 'mainnet/x', name: 'X' }]);
    expect(getSourceStatus(801)).toMatchObject({ status: 'open_source', repositories: ['https://github.com/ethereum-optimism/superchain-registry'] });
  });

  it('filters the chain list by status', () => {
    const chains = [{ chainId: 1, sourceStatus: 'open_source' }, { chainId: 2, sourceStatus: 'closed_source' }];
    expect(filterChainsBySource(chains, 'closed_source').map(c => c.chainId)).toEqual([2]);
    expect(filterChainsBySource(chains, undefined)).toBe(chains);
  });
});
