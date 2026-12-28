import { readFileSync } from 'node:fs';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import Fastify from 'fastify';

// The handler's decisions are the subject here, not the rules — those are covered by
// tests/unit/services/incidentSentinel.test.js. So the sentinel is mocked and each test asks
// only: did the route take the right branch, and can anything a caller sends make it fetch?

vi.mock('../../../src/services/incidentSentinel.js', () => ({
  inspectCachedIncidents: vi.fn()
}));

// The feed itself: the route must never reach it, whatever the request looks like.
vi.mock('../../../src/sources/liveIncidents.js', () => ({
  getLiveEvents: vi.fn(),
  getLiveIncidents: vi.fn(),
  peekLiveEvents: vi.fn()
}));

vi.mock('../../../src/store/cache.js', () => ({ getCachedData: vi.fn(() => ({})) }));
vi.mock('../../../src/services/rpcHealth.js', () => ({
  getRpcMonitoringStatus: vi.fn(() => ({ isMonitoring: false, lastUpdated: null }))
}));

import { adminRoutes } from '../../../src/http/routes/admin.js';
import { inspectCachedIncidents } from '../../../src/services/incidentSentinel.js';
import { getLiveEvents, getLiveIncidents } from '../../../src/sources/liveIncidents.js';

const CACHED = { fetchedAt: '2026-09-27T09:00:00.000Z', totalEvents: 3, totalFindings: 1, summary: {}, rules: {} };

/**
 * The AJV options mirror src/http/app.js. Fastify's DEFAULT is `removeAdditional: true`, which
 * silently strips an unknown query key instead of rejecting it — so a bare Fastify here would
 * accept `?refresh=true` while production answers 400, and the schema tests would be asserting
 * behaviour production does not have.
 */
async function build() {
  const app = Fastify({
    logger: false,
    ajv: { customOptions: { removeAdditional: false, useDefaults: true, coerceTypes: 'array', allErrors: true } }
  });
  await app.register(adminRoutes);
  return app;
}

function expectNoFetch() {
  expect(getLiveEvents).not.toHaveBeenCalled();
  expect(getLiveIncidents).not.toHaveBeenCalled();
}

describe('GET /validate/incidents', () => {
  beforeEach(() => vi.clearAllMocks());

  it('serves the report over the copy of the feed the service holds', async () => {
    const app = await build();
    inspectCachedIncidents.mockReturnValue(CACHED);

    const res = await app.inject({ method: 'GET', url: '/validate/incidents' });
    expect(res.statusCode).toBe(200);
    expect(res.json().fetchedAt).toBe(CACHED.fetchedAt);
    expectNoFetch();
  });

  it('answers 503 when nothing is held yet, rather than fetching', async () => {
    const app = await build();
    inspectCachedIncidents.mockReturnValue(null);

    const res = await app.inject({ method: 'GET', url: '/validate/incidents' });
    expect(res.statusCode).toBe(503);
    expect(res.json().error).toBe('No live incident feed cached yet');
    expectNoFetch();
  });

  describe('the refresh variant is gone', () => {
    it('rejects ?refresh=true with 400, with or without the old token header', async () => {
      const app = await build();
      inspectCachedIncidents.mockReturnValue(CACHED);

      for (const headers of [{}, { 'x-diagnostics-token': 's3cret' }]) {
        const res = await app.inject({ method: 'GET', url: '/validate/incidents?refresh=true', headers });
        expect(res.statusCode).toBe(400);
      }
      expect(inspectCachedIncidents).not.toHaveBeenCalled();
      expectNoFetch();
    });

    it('rejects any other query parameter too', async () => {
      const app = await build();
      for (const query of ['refresh=false', 'refrsh=true', 'token=s3cret']) {
        const res = await app.inject({ method: 'GET', url: `/validate/incidents?${query}` });
        expect(res.statusCode).toBe(400);
      }
      expectNoFetch();
    });

    it('is not in the published API description', () => {
      const doc = JSON.parse(readFileSync(new URL('../../../public/openapi.json', import.meta.url), 'utf8'));
      expect(doc.paths['/validate/incidents'].get.parameters ?? []).toEqual([]);
      expect(JSON.stringify(doc)).not.toMatch(/diagnostics-token|DIAGNOSTICS_TOKEN/i);
    });

    it('leaves no setting for it behind', async () => {
      const config = await import('../../../config.js');
      expect(config).not.toHaveProperty('DIAGNOSTICS_TOKEN');
      expect(readFileSync(new URL('../../../.env.example', import.meta.url), 'utf8')).not.toMatch(/DIAGNOSTICS_TOKEN/);
    });
  });
});

describe('GET /validate/summary', () => {
  it('rejects a query parameter', async () => {
    const app = await build();
    expect((await app.inject({ method: 'GET', url: '/validate/summary?chainId=1' })).statusCode).toBe(400);
  });
});
