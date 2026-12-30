import Fastify from 'fastify';
import compress from '@fastify/compress';
import rateLimit from '@fastify/rate-limit';
import pkg from '../../package.json' with { type: 'json' };
import { traceRequests, withLogIds } from '../util/telemetry.js';
import { registerAccessLog } from './accessLog.js';
import { registerErrorHandler, validationOptions } from './errorHandler.js';
import { metricsRoute } from './routes/metrics.js';
import { exportRoute, reloadRoute, NO_QUERY } from './routes/operations.js';
import { ADMIN_PORT, ADMIN_HOST, ADMIN_TOKEN } from '../../config.js';

/**
 * The admin listener: the routes for the people who run the service, on a port of their own.
 *
 * The public port (src/http/app.js) is what the edge and the tunnel route to, and every path on
 * it is one a stranger can call. With ADMIN_PORT set, the route that changes what the service
 * holds (POST /reload) and the two operator reads (GET /metrics, GET /export) live here
 * instead, and the public port answers 404 for them: whether a stranger can reach them is then
 * a matter of which port a network rule opens, not of a path rule somebody has to remember.
 *
 * It reads the same in-memory store as the public app (one process), starts no refresher and
 * has no visitor surface: no CORS, no dashboard, no docs.
 */
export async function buildAdminApp(options = {}) {
  const { logger = true, adminToken = ADMIN_TOKEN } = options;

  const fastify = Fastify({
    logger: withLogIds(logger),
    disableRequestLogging: true,
    // As on the public port: an unknown query parameter is a 400.
    ...validationOptions()
  });
  registerErrorHandler(fastify);

  // Only the routes that ask for it (/reload, /export): a scraper reads /metrics all day.
  await fastify.register(rateLimit, { global: false });
  // The snapshot is several MB of JSON.
  await fastify.register(compress, { threshold: 1024 });

  fastify.get('/', { schema: { querystring: NO_QUERY } }, async () => ({
    name: 'Chains API (admin)',
    version: pkg.version,
    endpoints: {
      '/metrics': 'Prometheus exposition format',
      '/export': 'Export cached snapshot file',
      '/reload': adminToken
        ? 'Reload data from sources (POST, ADMIN_TOKEN in the x-admin-token header)'
        : 'Reload data from sources (POST): off until ADMIN_TOKEN is set'
    }
  }));

  // Audited, counted and traced as the public port is (accessLog.js, telemetry.js), under an
  // audit name of its own: a reload changes what every visitor is served and an export hands
  // out the whole snapshot, so each attempt leaves a line ("admin access") and a count. A
  // scrape of /metrics does neither, as on the public port. No caller's trace is continued.
  // (Before the routes: a hook covers the routes registered after it.)
  registerAccessLog(fastify, { audit: 'admin' });
  traceRequests(fastify);

  await fastify.register(metricsRoute);
  await fastify.register(exportRoute);
  await fastify.register(reloadRoute, { requireToken: true, token: adminToken });

  return fastify;
}

/**
 * True when the operator's routes are on their own port; false for 0, the one value that means
 * none. Anything else that is not a port throws: taken for "none", it would leave those routes
 * on the public port without a word (config.js stops the start on such an ADMIN_PORT too).
 */
export function adminPortEnabled(port = ADMIN_PORT) {
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new RangeError(`Not an admin port: ${port} (expected 1 to 65535, or 0 for none)`);
  }
  return port > 0;
}

/**
 * Start the admin listener when ADMIN_PORT is set; null otherwise.
 *
 * A port that cannot be bound (already taken by PORT or MCP_PORT, say) rejects, and the caller
 * lets that stop the process: the public app has already left these routes out, so running on
 * without the admin listener would leave /metrics nowhere.
 */
export async function startAdminApp(options = {}) {
  const { port = ADMIN_PORT, host = ADMIN_HOST, ...rest } = options;
  if (!adminPortEnabled(port)) return null;
  const app = await buildAdminApp(rest);
  await app.listen({ port, host });
  app.log.info(`Admin listener at http://${host}:${port}`);
  return app;
}
