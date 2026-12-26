import { createHash } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import pkg from '../../../package.json' with { type: 'json' };
import { basename, resolve } from 'node:path';
import { getCachedData } from '../../store/cache.js';
import {
  getAllChains,
  getRpcMonitoringResults,
  countChainsByTag
} from '../../store/queries.js';
import { getAllKeywords } from '../../domain/keywords.js';
import { getNetworkResearchInfo } from '../../sources/networkResearch.js';
import { getPqcResearchInfo } from '../../sources/pqcResearch.js';
import { loadData } from '../../services/loader.js';
import { startRpcHealthCheck, getRpcMonitoringStatus } from '../../services/rpcHealth.js';
import { validateChainData } from '../../services/validation.js';
import { validationReport, findingsForChain } from '../../services/validationReport.js';
import { runIncidentSentinel, inspectCachedIncidents } from '../../services/incidentSentinel.js';
import { tokenMatches } from '../../util/token.js';
import { getL2BeatRefreshStatus } from '../../services/l2beatRefresher.js';
import {
  RELOAD_RATE_LIMIT_MAX,
  DIAGNOSTICS_TOKEN,
  RATE_LIMIT_WINDOW_MS,
  DATA_CACHE_ENABLED,
  DATA_CACHE_FILE,
  L2BEAT_STALE_AFTER_MS,
  L2BEAT_DATA_MAX_AGE_MS,
  ASSISTANT_ENABLED,
  ASSISTANT_MODEL
} from '../../../config.js';
import { sendError } from '../util/sendError.js';

function ageSeconds(isoTimestamp) {
  if (!isoTimestamp) return null;
  const ms = Date.now() - new Date(isoTimestamp).getTime();
  if (!Number.isFinite(ms) || ms < 0) return null;
  return Math.round(ms / 1000);
}

// SLIP-0044 only counts as loaded when it actually parsed rows: null = fetch
// failed, {} = fetched but parsed nothing (e.g. upstream table format drift).
// Both surface as "not loaded" so a silently empty registry stays visible.
function slip44Loaded(cache) {
  return cache.slip44 != null && Object.keys(cache.slip44).length > 0;
}

function sourceFreshness(cache) {
  const dataAge = ageSeconds(cache.lastUpdated);
  const hasL2Beat = cache.l2beat != null
    && Array.isArray(cache.l2beat.projects)
    && cache.l2beat.projects.length > 0;
  const hasSlip44 = slip44Loaded(cache);
  return {
    theGraph: { loaded: cache.theGraph != null, ageSeconds: cache.theGraph != null ? dataAge : null },
    chainlist: { loaded: cache.chainlist != null, ageSeconds: cache.chainlist != null ? dataAge : null },
    chains: { loaded: cache.chains != null, ageSeconds: cache.chains != null ? dataAge : null },
    slip44: { loaded: hasSlip44, ageSeconds: hasSlip44 ? dataAge : null },
    l2beat: {
      loaded: hasL2Beat,
      ageSeconds: ageSeconds(cache.l2beat?.fetchedAt),
      source: cache.l2beat?.source ?? null
    },
    defillama: {
      loaded: Array.isArray(cache.defillama?.chains) && cache.defillama.chains.length > 0,
      ageSeconds: ageSeconds(cache.defillama?.fetchedAt),
      source: cache.defillama?.source ?? null
    },
    web3icons: {
      loaded: Array.isArray(cache.web3icons?.networks) && cache.web3icons.networks.length > 0,
      ageSeconds: ageSeconds(cache.web3icons?.fetchedAt),
      source: cache.web3icons?.source ?? null
    },
    // Checked-in static dataset: dated by its research run, not by a fetch.
    research: { ...getNetworkResearchInfo(), source: 'static' },
    pqc: { ...getPqcResearchInfo(), source: 'static' }
  };
}

function deriveOverallStatus(sources, refreshers) {
  const coreSources = ['theGraph', 'chainlist', 'chains'];
  const coreLoaded = coreSources.every(s => sources[s].loaded);
  if (!coreLoaded) return 'down';

  // Supplementary data is "degraded" when it's entirely absent. L2BEAT serving
  // a recent static fallback (source: 'fallback') is graceful degradation, not
  // a failure, so on its own it does NOT degrade overall status; the per-source
  // `source` field still surfaces it. Data past L2BEAT_DATA_MAX_AGE_MS does.
  const supplementaryDegraded = !sources.slip44.loaded || !sources.l2beat.loaded;
  const rpcStale = refreshers.rpc.lastRunAt &&
    ageSeconds(refreshers.rpc.lastRunAt) > 30 * 60; // > 30 min
  // L2BEAT refreshes once per full rolling sweep (tens of minutes for ~3k
  // chains), so it's only "stale" when a genuinely stuck refresher leaves it
  // un-refreshed for far longer than a normal sweep — see L2BEAT_STALE_AFTER_MS.
  const l2beatStale = refreshers.l2beat.lastRefreshAt &&
    ageSeconds(refreshers.l2beat.lastRefreshAt) > L2BEAT_STALE_AFTER_MS / 1000;

  const l2beatDataOld = sources.l2beat.ageSeconds > L2BEAT_DATA_MAX_AGE_MS / 1000;

  if (supplementaryDegraded || rpcStale || l2beatStale || l2beatDataOld) return 'degraded';
  return 'ok';
}

export async function adminRoutes(fastify) {
  fastify.get('/health', async () => {
    const cachedData = getCachedData();
    const sources = sourceFreshness(cachedData);
    const rpcStatus = getRpcMonitoringStatus();
    const l2beatStatus = getL2BeatRefreshStatus();
    const refreshers = {
      rpc: {
        isRunning: rpcStatus.isMonitoring,
        lastRunAt: rpcStatus.lastUpdated
      },
      l2beat: l2beatStatus
    };

    return {
      status: deriveOverallStatus(sources, refreshers),
      // The running build, so a deployed version is identifiable from the API
      // rather than only from the container image tag.
      version: pkg.version,
      dataLoaded: cachedData.indexed !== null,
      lastUpdated: cachedData.lastUpdated,
      totalChains: cachedData.indexed ? cachedData.indexed.all.length : 0,
      sources,
      refreshers,
      // Only advertised when configured; an unreachable local LLM must not
      // degrade the data API's overall status, so it stays out of
      // deriveOverallStatus and the key is omitted entirely when disabled.
      ...(ASSISTANT_ENABLED ? { assistant: { enabled: true, model: ASSISTANT_MODEL } } : {})
    };
  });

  // Readiness is distinct from liveness. /health stays 200 whenever the process
  // is alive (it reports degradation in its body), which is right for a liveness
  // probe but wrong for routing: before the first load the index is empty, so
  // every query would truthfully answer "no chains". 503 here keeps a starting
  // pod out of the Service instead of serving confidently empty results.
  fastify.get('/ready', async (_request, reply) => {
    const cachedData = getCachedData();
    if (cachedData.indexed === null) {
      return reply.code(503).send({ status: 'starting', dataLoaded: false });
    }
    return {
      status: 'ok',
      dataLoaded: true,
      totalChains: cachedData.indexed.all.length,
      lastUpdated: cachedData.lastUpdated
    };
  });

  fastify.get('/sources', async () => {
    const cachedData = getCachedData();
    return {
      lastUpdated: cachedData.lastUpdated,
      sources: {
        theGraph: cachedData.theGraph ? 'loaded' : 'not loaded',
        chainlist: cachedData.chainlist ? 'loaded' : 'not loaded',
        chains: cachedData.chains ? 'loaded' : 'not loaded',
        slip44: slip44Loaded(cachedData) ? 'loaded' : 'not loaded',
        l2beat: cachedData.l2beat?.projects?.length > 0 ? 'loaded' : 'not loaded',
        defillama: cachedData.defillama?.chains?.length > 0 ? 'loaded' : 'not loaded',
        web3icons: cachedData.web3icons?.networks?.length > 0 ? 'loaded' : 'not loaded',
        research: getNetworkResearchInfo().loaded ? 'loaded' : 'not loaded',
        pqc: getPqcResearchInfo().loaded ? 'loaded' : 'not loaded'
      }
    };
  });

  fastify.get('/export', {
    config: {
      rateLimit: {
        max: RELOAD_RATE_LIMIT_MAX,
        timeWindow: RATE_LIMIT_WINDOW_MS
      }
    }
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
      const etag = `"${createHash('sha1').update(`${mtimeMs}:${size}`).digest('hex')}"`;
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

  fastify.post('/reload', {
    config: {
      rateLimit: {
        max: RELOAD_RATE_LIMIT_MAX,
        timeWindow: RATE_LIMIT_WINDOW_MS
      }
    }
  }, async (_request, reply) => {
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

  fastify.get('/validate', {
    schema: {
      querystring: {
        type: 'object',
        additionalProperties: false,
        properties: {
          chainId: { type: 'integer', description: 'Only the findings about this chain (a chain profile reads these, not the whole report)' }
        }
      }
    }
  }, async (request, reply) => {
    const validationResults = validationReport(validateChainData);
    if (validationResults.error) {
      return sendError(reply, 503, validationResults.error);
    }
    const { chainId } = request.query;
    return chainId == null ? validationResults : findingsForChain(validationResults, chainId);
  });

  // Separate from /validate rather than folded into it: that one is synchronous over the
  // in-memory registry, while this describes the live incident feed. Merging them would make
  // a registry check fail whenever a third-party feed was down.
  //
  // Two paths, split on SERVICE-CONTRACT §10. Reporting over the cache we already hold reaches
  // nothing upstream, so it is open. `?refresh=true` DOES reach upstream, which makes it an
  // amplifying endpoint, so it needs the token and is closed by default — 404 when no token is
  // configured, per §10, because these services are routed publicly with `PathPrefix: /`.
  fastify.get('/validate/incidents', {
    schema: {
      querystring: {
        type: 'object',
        additionalProperties: false,
        properties: {
          refresh: { type: 'boolean', default: false }
        }
      },
      // Optional: cached reads are open; only ?refresh=true needs it. Declared so Swagger UI and
      // generated clients can send it.
      headers: {
        type: 'object',
        properties: {
          'x-diagnostics-token': { type: 'string', description: 'DIAGNOSTICS_TOKEN; required with ?refresh=true' }
        }
      }
    }
  }, async (request, reply) => {
    if (request.query.refresh) {
      if (!DIAGNOSTICS_TOKEN) return sendError(reply, 404, 'Not found');
      // Header only: a query-string token would land in every request log line and proxy log.
      const provided = request.headers['x-diagnostics-token'];
      if (!tokenMatches(DIAGNOSTICS_TOKEN, provided)) {
        return sendError(reply, 401, 'Invalid or missing token');
      }
      try {
        return await runIncidentSentinel();
      } catch (error) {
        fastify.log.error(error, 'Incident sentinel refresh failed');
        return sendError(reply, 503, 'Live incident feed unavailable');
      }
    }

    const report = inspectCachedIncidents();
    if (!report) {
      // Nothing cached yet is not a fault, and inventing a fetch to hide it is the amplification
      // this split exists to avoid. Say so, and name the authenticated way to populate it.
      return sendError(reply, 503, 'No live incident feed cached yet; retry with ?refresh=true and the x-diagnostics-token header');
    }
    return report;
  });

  fastify.get('/keywords', async () => {
    const keywordResults = getAllKeywords();
    const cachedData = getCachedData();
    return { lastUpdated: cachedData.lastUpdated, ...keywordResults };
  });

  fastify.get('/stats', async () => {
    const chains = getAllChains();
    const monitorResults = getRpcMonitoringResults();

    const { totalChains, totalMainnets, totalTestnets, totalL2s, totalBeacons, byStatus, activeChains, deprecatedChains } = countChainsByTag(chains);

    const rpcWorking = monitorResults.workingEndpoints;
    const rpcFailed = monitorResults.failedEndpoints || 0;
    const rpcRateLimited = monitorResults.rateLimitedEndpoints || 0;
    const rpcTested = monitorResults.testedEndpoints;
    // Over the endpoints with a verdict: one a provider is throttling us on has none.
    const rpcJudged = rpcWorking + rpcFailed;
    const rpcHealthPercent = rpcJudged > 0
      ? Math.round((rpcWorking / rpcJudged) * 10000) / 100
      : null;

    return {
      totalChains,
      totalMainnets,
      totalTestnets,
      totalL2s,
      totalBeacons,
      activeChains,
      deprecatedChains,
      byStatus,
      rpc: {
        totalEndpoints: monitorResults.totalEndpoints,
        tested: rpcTested,
        working: rpcWorking,
        failed: rpcFailed,
        rateLimited: rpcRateLimited,
        healthPercent: rpcHealthPercent
      },
      lastUpdated: monitorResults.lastUpdated
    };
  });
}
