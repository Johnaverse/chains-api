import {
  ACTIVITY_RANGES, L2BeatApiError, TVS_CATEGORIES, TVS_RANGES,
  getL2BeatActivity, getL2BeatApiStatus, getL2BeatContracts, getL2BeatCrops, getL2BeatCropsAddress,
  getL2BeatCropsProject, getL2BeatDefi, getL2BeatDefiProject, getL2BeatInteropChain, getL2BeatInteropChains,
  getL2BeatInteropProtocols, getL2BeatProject, getL2BeatProjects, getL2BeatTokenHistory, getL2BeatTokens, getL2BeatTvs
} from '../../sources/l2beatApi.js';
import { sendError } from '../util/sendError.js';

const object = (properties, required) => ({
  type: 'object', additionalProperties: false, properties, ...(required ? { required } : {})
});

const project = {
  type: 'string', pattern: '^[A-Za-z0-9._-]{1,64}$',
  description: 'L2BEAT id (arbitrum), page slug (op-mainnet) or EVM chain ID (42161).',
  errorMessage: 'Invalid project: give an L2BEAT id, a page slug or a chain ID'
};
const projectParams = object({ project }, ['project']);
const boolean = description => ({ type: 'boolean', description });

const tvsQuery = {
  range: { type: 'string', enum: TVS_RANGES, default: '30d', description: 'Points are hourly up to 7 days, six-hourly below 180 days, daily otherwise.' },
  excludeAssociatedTokens: boolean("Leave out the projects' own tokens."),
  excludeRwaRestrictedTokens: boolean('Leave out restricted real-world-asset tokens.')
};
const activityQuery = { range: { type: 'string', enum: ACTIVITY_RANGES, default: '30d' } };

/**
 * Everything L2BEAT's public API provides (src/sources/l2beatApi.js), read when asked for and kept
 * in memory. Every answer carries `attribution`, `dataSource` ('live', or 'stale' when L2BEAT has
 * not answered for a long time) and `fetchedAt`. A missing record is 404; L2BEAT failing is 502,
 * and its rate limit (or ours towards it) 503, only when there is no earlier copy to serve.
 *
 * What is attached to our own chains stays at /scaling.
 */
export async function l2beatRoutes(fastify) {
  const answer = (read, missing) => async (request, reply) => {
    try {
      const out = await read(request);
      return out ?? sendError(reply, 404, missing);
    } catch (err) {
      if (!(err instanceof L2BeatApiError)) throw err;
      if (err.statusCode === 503) reply.header('retry-after', '60');
      return sendError(reply, err.statusCode, err.message);
    }
  };
  const get = (path, description, read, { params, querystring, missing = 'L2BEAT has no such record' } = {}) =>
    fastify.get(path, {
      schema: { description, ...(params ? { params } : {}), querystring: querystring ?? object({}) }
    }, answer(read, missing));

  const noProject = 'L2BEAT does not track this project';

  get('/l2beat/status', 'Reads of the L2BEAT API by this service: answers kept, requests in the last minute and the last error.', () => getL2BeatApiStatus());

  get('/l2beat/projects', 'Every project L2BEAT (now named ETHBEAT) tracks: layer 2s and 3s with stage, risks, badges and value secured, and the bridges, DeFi and privacy projects.',
    request => getL2BeatProjects(request.query), {
      querystring: object({
        archived: boolean('true: only archived projects; false: only current ones.'),
        layer: { type: 'string', enum: ['layer2', 'layer3'] },
        type: { type: 'string', maxLength: 40, description: 'Optimistic Rollup, ZK Rollup, Validium, Optimium, Plasma or Other.' }
      })
    });
  get('/l2beat/projects/:project', 'One L2BEAT project: stage, the five risks with their reasoning, badges, host chain, gas tokens and value secured.',
    request => getL2BeatProject(request.params.project), { params: projectParams, missing: noProject });
  get('/l2beat/projects/:project/contracts', 'The contracts of an L2BEAT project.',
    request => getL2BeatContracts(request.params.project), { params: projectParams, missing: noProject });
  get('/l2beat/projects/:project/tokens', 'The tokens that make up the value an L2BEAT project secures, largest first: amount, price, value, how each was bridged.',
    request => getL2BeatTokens(request.params.project), { params: projectParams, missing: noProject });
  get('/l2beat/projects/:project/tvs', 'Value secured by one project over time, by source (native, canonical, external) and asset type.',
    request => getL2BeatTvs({ project: request.params.project, ...request.query }),
    { params: projectParams, querystring: object(tvsQuery), missing: noProject });
  get('/l2beat/projects/:project/activity', 'Transactions and user operations of one project per day.',
    request => getL2BeatActivity({ project: request.params.project, ...request.query }),
    { params: projectParams, querystring: object(activityQuery), missing: 'L2BEAT has no activity for this project' });

  get('/l2beat/tvs', 'Value secured by all active layer 2s and layer 3s together over time, by source and asset type.',
    request => getL2BeatTvs(request.query), {
      querystring: object({ ...tvsQuery, category: { type: 'string', enum: TVS_CATEGORIES } })
    });
  get('/l2beat/activity', 'Transactions and user operations of all active layer 2s and layer 3s together per day.',
    request => getL2BeatActivity(request.query), { querystring: object(activityQuery) });
  get('/l2beat/tokens/:tokenId', 'Amount and value of one token on one project over time. The ids are the tokenId values /l2beat/projects/:project/tokens lists.',
    request => getL2BeatTokenHistory(request.params.tokenId, request.query), {
      params: object({ tokenId: { type: 'string', minLength: 3, maxLength: 80, pattern: '^[^/?#\\s]+$', errorMessage: 'Invalid token id' } }, ['tokenId']),
      querystring: object({ range: tvsQuery.range }),
      missing: 'L2BEAT has no such token'
    });

  get('/l2beat/interop/protocols', 'Transfers between chains over the last 24 hours per bridging protocol: volume, count, average time, and the chains served.',
    () => getL2BeatInteropProtocols());
  get('/l2beat/interop/chains', 'Transfers between chains over the last 24 hours per chain: volume, count, inflows, outflows, average time, and the protocols used.',
    () => getL2BeatInteropChains());
  get('/l2beat/interop/chains/:chain', 'Transfers of the last 24 hours in and out of one chain.',
    request => getL2BeatInteropChain(request.params.chain),
    { params: object({ chain: project }, ['chain']), missing: 'L2BEAT does not measure transfers for this chain' });

  get('/l2beat/defi', 'DeFi protocols L2BEAT assessed, each with its risks and metrics. The set of risks depends on the category.',
    () => getL2BeatDefi());
  get('/l2beat/defi/:project', 'One DeFi protocol L2BEAT assessed.',
    request => getL2BeatDefiProject(request.params.project), { params: projectParams, missing: 'L2BEAT has not assessed this protocol' });

  get('/l2beat/crops', 'CROPS reviews: how a protocol does on censorship resistance, open source, privacy and security, with the reasoning and the onchain attestation of the reviewed set.',
    () => getL2BeatCrops());
  get('/l2beat/crops/:project', 'The CROPS review of one protocol. 404 means not reviewed.',
    request => getL2BeatCropsProject(request.params.project), { params: projectParams, missing: 'L2BEAT has not reviewed this protocol' });
  get('/l2beat/crops/address/:chainId/:address', 'The reviewed protocols a contract, proxy implementation or permission holder belongs to. 404 means not reviewed.',
    request => getL2BeatCropsAddress(request.params.chainId, request.params.address), {
      params: object({
        chainId: { type: 'string', pattern: '^\\d{1,15}$', errorMessage: 'Invalid chain ID' },
        address: { type: 'string', pattern: '^0x[0-9a-fA-F]{40}$', errorMessage: 'Invalid address' }
      }, ['chainId', 'address']),
      missing: 'L2BEAT has not reviewed this address'
    });
}
