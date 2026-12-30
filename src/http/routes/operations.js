import { createHash } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import { basename, resolve } from 'node:path';
import { getCachedData } from '../../store/cache.js';
import { loadData } from '../../services/loader.js';
import { startRpcHealthCheck } from '../../services/rpcHealth.js';
import { tokenMatches } from '../../util/token.js';
import {
  ADMIN_TOKEN,
  RELOAD_RATE_LIMIT_MAX,
  RATE_LIMIT_WINDOW_MS,
  DATA_CACHE_ENABLED,
  DATA_CACHE_FILE
} from '../../../config.js';
import { sendError } from '../util/sendError.js';

// The operator's routes: the one that changes what the service holds (/reload) and the two that
// are for the people who run it, not for visitors (/export here, /metrics in metrics.js). With
// ADMIN_PORT set they are served on that port alone (src/http/adminApp.js) and the public
// port does not have them; without it they stay on the public port, as before.
export const OPERATOR_PATHS = ['/reload', '/export', '/metrics'];

// No route here takes a query parameter: any is a 400 (SERVICE-CONTRACT §6), a token in the
// query string included.
export const NO_QUERY = { type: 'object', additionalProperties: false, properties: {} };

const WHERE = 'Served on the admin port only when ADMIN_PORT is set (the public address then answers 404).';

const reloadLimit = {
  rateLimit: {
    max: RELOAD_RATE_LIMIT_MAX,
    timeWindow: RATE_LIMIT_WINDOW_MS
  }
};

export async function exportRoute(fastify) {
  fastify.get('/export', {
    schema: { description: `The data snapshot file, whole. ${WHERE}`, querystring: NO_QUERY },
    config: reloadLimit
  }, async (request, reply) => {
    if (!DATA_CACHE_ENABLED) {
      return sendError(reply, 503, 'Data cache export is disabled');
    }

    const filePath = resolve(DATA_CACHE_FILE);

    try {
      // ETag keyed on file identity (mtime+size) — hashing the multi-MB body
      // per request would defeat the point. Unchanged snapshots revalidate as
      // 304 without reading the file at all.
      const { mtimeMs, size } = await stat(filePath);
      const etag = `"${createHash('sha256').update(`${mtimeMs}:${size}`).digest('hex')}"`;
      reply.header('ETag', etag);
      reply.header('Cache-Control', 'public, max-age=60, stale-while-revalidate=600');
      if (request.headers['if-none-match'] === etag) {
        return reply.code(304).send();
      }

      const raw = await readFile(filePath, 'utf8');
      JSON.parse(raw); // validate before serving; corrupt cache → 500 below

      reply.header('Content-Type', 'application/json; charset=utf-8');
      reply.header('Content-Disposition', `attachment; filename="${basename(filePath)}"`);
      // Send the raw bytes — re-serializing the parsed object would double
      // the CPU cost of every request for an identical body.
      return reply.send(raw);
    } catch (error) {
      if (error?.code === 'ENOENT') {
        return sendError(reply, 404, 'Export file not found');
      }

      if (error instanceof SyntaxError) {
        return sendError(reply, 500, 'Export file is not valid JSON');
      }

      fastify.log.error(error, 'Failed to export cache file');
      return sendError(reply, 500, 'Failed to export cache file');
    }
  });
}

/**
 * POST /reload: read every source again.
 *
 * `requireToken` is how the admin port registers it (SERVICE-CONTRACT §10: a route with side
 * effects needs a token, and with none configured it answers 404, closed by default). On the
 * public port of a service run without an admin port it stays as it was, rate-limited only,
 * unless a token is configured: then it is asked for there too.
 */
export async function reloadRoute(fastify, { requireToken = false, token = ADMIN_TOKEN } = {}) {
  fastify.post('/reload', {
    schema: {
      description: `Read every data source again. ${WHERE} There it needs ADMIN_TOKEN in the x-admin-token header.`,
      querystring: NO_QUERY,
      headers: {
        type: 'object',
        properties: {
          'x-admin-token': { type: 'string', description: 'ADMIN_TOKEN, where the route asks for it' }
        }
      }
    },
    config: reloadLimit
  }, async (request, reply) => {
    if (requireToken || token) {
      if (!token) return sendError(reply, 404, 'Not found');
      // Header only: a token in the query string would land in request and proxy logs.
      if (!tokenMatches(token, request.headers['x-admin-token'])) {
        return sendError(reply, 401, 'Invalid or missing token');
      }
    }
    try {
      await loadData();
      startRpcHealthCheck();
      const cachedData = getCachedData();
      return {
        status: 'success',
        lastUpdated: cachedData.lastUpdated,
        totalChains: cachedData.indexed ? cachedData.indexed.all.length : 0
      };
    } catch (error) {
      fastify.log.error(error, 'Failed to reload data');
      return sendError(reply, 500, 'Failed to reload data');
    }
  });
}
