import pkg from '../../../package.json' with { type: 'json' };
import { getCachedData } from '../../store/cache.js';
import {
  getAllChains,
  getRpcMonitoringResults,
  countChainsByTag
} from '../../store/queries.js';
import { getAllKeywords } from '../../domain/keywords.js';
import { getNetworkResearchInfo } from '../../sources/networkResearch.js';
import { getPqcResearchInfo } from '../../sources/pqcResearch.js';
import { getRpcMonitoringStatus } from '../../services/rpcHealth.js';
import { validateChainData } from '../../services/validation.js';
import { validationReport, findingsForChain } from '../../services/validationReport.js';
import { inspectCachedIncidents } from '../../services/incidentSentinel.js';
import { getL2BeatRefreshStatus } from '../../services/l2beatRefresher.js';
import {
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
  // It reports over the copy of the feed this service already holds and never fetches
  // (SERVICE-CONTRACT §10: a public route must not be able to trigger an upstream call).
  fastify.get('/validate/incidents', {
    schema: {
      querystring: { type: 'object', additionalProperties: false, properties: {} }
    }
  }, async (_request, reply) => {
    const report = inspectCachedIncidents();
    if (!report) {
      // Nothing held yet is not a fault: the copy fills with the first read of the feed.
      return sendError(reply, 503, 'No live incident feed cached yet');
    }
    return report;
  });

  // The data-quality counts alone: the dashboard draws one number per rule, and the full
  // /validate report is ~180 KB to deliver them.
  fastify.get('/validate/summary', {
    schema: {
      querystring: { type: 'object', additionalProperties: false, properties: {} }
    }
  }, async (_request, reply) => {
    const results = validationReport(validateChainData);
    if (results.error) return sendError(reply, 503, results.error);
    const { totalErrors, bySeverity, summary } = results;
    return { totalErrors, bySeverity, summary };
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
