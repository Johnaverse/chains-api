import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import Fastify from 'fastify';

vi.mock('../../../src/store/queries.js', () => ({
  getChainById: vi.fn(id => (id === 4160 ? { chainId: 4160, name: 'Algorand' } : null))
}));
vi.mock('../../../src/sources/forumNews.js', () => ({ getForumTopicPosts: vi.fn(async () => ({ items: [], complete: true })) }));
vi.mock('../../../src/sources/web3News.js', () => ({ getWeb3TopicPosts: vi.fn(async () => ({ items: [], complete: true })) }));

const { pqcRoutes } = await import('../../../src/http/routes/pqc.js');

let app;
beforeAll(async () => {
  app = Fastify({ ajv: { customOptions: { allErrors: true }, plugins: [(await import('ajv-errors')).default] } });
  await app.register(pqcRoutes);
});
afterAll(() => app.close());

describe('/pqc', () => {
  it('lists the researched networks strongest first, with counts', async () => {
    const body = (await app.inject('/pqc')).json();
    expect(body.count).toBe(body.networks.length);
    expect(body.count).toBeGreaterThan(0);
    // The list leaves out not_supported networks; byStatus still counts them.
    expect(Object.values(body.byStatus).reduce((a, b) => a + b, 0) - body.byStatus.not_supported).toBe(body.count);
    expect(body.networks[0].status).toBe('supported');
    expect(body.networks[0].schemes[0]).toHaveProperty('stage');
  });

  it('filters by status and scheme, and rejects an unknown status', async () => {
    const planned = (await app.inject('/pqc?status=planned')).json();
    expect(planned.networks.every(n => n.status === 'planned')).toBe(true);
    const falcon = (await app.inject('/pqc?scheme=Falcon')).json();
    expect(falcon.networks.every(n => n.schemes.some(s => s.scheme.toLowerCase().startsWith('falcon')))).toBe(true);
    expect((await app.inject('/pqc?status=maybe')).statusCode).toBe(400);
    // byStatus counts every reviewed network, whatever the status filter.
    const all = (await app.inject('/pqc')).json();
    expect(planned.byStatus).toEqual(all.byStatus);
    expect(all.byStatus.not_supported).toBeGreaterThan(0);
  });

  it('serves the discussions view and validates since', async () => {
    const body = (await app.inject('/pqc/discussions?limit=2')).json();
    expect(body).toMatchObject({ complete: true, totalPosts: 0, count: 0, chains: [] });
    expect((await app.inject('/pqc/discussions?since=yesterday')).statusCode).toBe(400);
  });

  it('serves one chain with its recent posts, and 404 for an unknown chain', async () => {
    const body = (await app.inject('/pqc/4160')).json();
    expect(body).toMatchObject({ chainId: 4160, name: 'Algorand', network: 'Algorand', recentPosts: [] });
    expect((await app.inject('/pqc/123456789')).statusCode).toBe(404);
  });
});
