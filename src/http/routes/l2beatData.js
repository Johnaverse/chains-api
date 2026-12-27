import {
  HISTORY_RANGES, L2BeatDataUnavailable,
  getL2BeatContracts, getL2BeatCropsReviews, getL2BeatDefiReviews, getL2BeatHistory, getL2BeatInteropBridges,
  getL2BeatInteropChain, getL2BeatInteropChains, getL2BeatProjects, getL2BeatTokens
} from '../../sources/l2beatData.js';
import { sendError } from '../util/sendError.js';

const object = (properties, required) => ({
  type: 'object', additionalProperties: false, properties, ...(required ? { required } : {})
});

const id = {
  type: 'string', pattern: '^[A-Za-z0-9._-]{1,64}$',
  description: 'EVM chain ID (42161), or the L2BEAT id (arbitrum) or page slug (op-mainnet) of a project.',
  errorMessage: 'Invalid id: give a chain ID, an L2BEAT id or a page slug'
};
const idParams = object({ id }, ['id']);
const range = {
  type: 'string', enum: HISTORY_RANGES, default: '30d',
  description: 'How far back. One point per day, plus the newest reading.'
};

/**
 * L2BEAT's data beyond the project record at /scaling, served from our own copy
 * (src/sources/l2beatData.js). The copy is filled by a collector on its own schedule: no request
 * here is passed on to L2BEAT. Every answer carries `attribution` and when its data was
 * collected. 503 with `retry-after` while a dataset has not been collected yet (the first
 * minutes after a start); 404 when L2BEAT has nothing for what was asked.
 */
export async function l2beatDataRoutes(fastify) {
  const answer = (read, missing) => async (request, reply) => {
    try {
      const out = read(request);
      return out ?? sendError(reply, 404, missing);
    } catch (err) {
      if (!(err instanceof L2BeatDataUnavailable)) throw err;
      if (err.statusCode === 503) reply.header('retry-after', '120');
      return sendError(reply, err.statusCode, err.message);
    }
  };
  const get = (path, description, read, { params, querystring, missing = 'L2BEAT has no such record' } = {}) =>
    fastify.get(path, {
      schema: { description, ...(params ? { params } : {}), querystring: querystring ?? object({}) }
    }, answer(read, missing));

  const noHistory = 'L2BEAT has no history for this project (it is collected for current layer 2s and layer 3s)';
  const noProject = 'L2BEAT has none for this project (collected for current layer 2s and layer 3s)';

  get('/scaling/projects', 'Every project L2BEAT (now named ETHBEAT) tracks, current and archived: layer 2s and 3s with type, stage and value secured, and the bridges, DeFi and privacy projects it lists. The full record of a network is on the chain itself (/scaling/:id).',
    request => getL2BeatProjects(request.query), {
      querystring: object({
        archived: { type: 'boolean', description: 'true: only archived projects; false: only current ones.' },
        layer: { type: 'string', enum: ['layer2', 'layer3'] },
        type: { type: 'string', maxLength: 40, description: 'Optimistic Rollup, ZK Rollup, Validium, Optimium, Plasma or Other.' }
      })
    });
  get('/scaling/history', 'Value secured (total, by source and by asset type) and transactions per day of all current layer 2s and layer 3s together, as columns over `timestamps`.',
    request => getL2BeatHistory(null, request.query), { querystring: object({ range }) });
  get('/scaling/:id/history', 'Value secured (total, by source and by asset type) and transactions per day of one network, as columns over `timestamps`.',
    request => getL2BeatHistory(request.params.id, request.query), { params: idParams, querystring: object({ range }), missing: noHistory });
  get('/scaling/:id/tokens', 'The tokens that make up the value a network secures, largest first: amount, price, value, how each got there.',
    request => getL2BeatTokens(request.params.id), { params: idParams, missing: noProject });
  get('/scaling/:id/contracts', 'The contracts of a network, as L2BEAT lists them.',
    request => getL2BeatContracts(request.params.id), { params: idParams, missing: noProject });

  get('/interop/chains', 'Transfers between chains over the last 24 hours per chain: volume, count, inflows, outflows, average time, and the bridges used.',
    () => getL2BeatInteropChains());
  get('/interop/chains/:id', 'Transfers of the last 24 hours in and out of one chain, by chain ID or L2BEAT id (solana).',
    request => getL2BeatInteropChain(request.params.id), { params: idParams, missing: 'L2BEAT does not measure transfers for this chain' });
  get('/interop/bridges', 'Transfers between chains over the last 24 hours per bridge: volume, count, average time, and the chains served.',
    () => getL2BeatInteropBridges());

  get('/reviews/defi', 'DeFi protocols L2BEAT assessed, each with its risks and metrics. The set of risks depends on the category.',
    () => getL2BeatDefiReviews());
  get('/reviews/defi/:id', 'One DeFi protocol L2BEAT assessed, by its id or slug.',
    request => getL2BeatDefiReviews(request.params.id), { params: idParams, missing: 'L2BEAT has not assessed this protocol' });
  get('/reviews/crops', 'CROPS reviews by L2BEAT: how a protocol does on censorship resistance, open source, privacy and security, with what was found and what is missing.',
    () => getL2BeatCropsReviews());
  get('/reviews/crops/:id', 'The CROPS review of one protocol. 404 means not reviewed, which says nothing about the protocol.',
    request => getL2BeatCropsReviews(request.params.id), { params: idParams, missing: 'L2BEAT has not reviewed this protocol' });
}
