import { getChainById } from '../../store/queries.js';
import { PQC_STATUSES, getPqcStatus, getPqcResearchInfo, getRecentPqcPosts, getPqcDiscussions, listPqcNetworks } from '../../sources/pqcResearch.js';
import { parseIntParam } from '../util/parseIntParam.js';
import { sendError } from '../util/sendError.js';
import { pqcBlock } from '../schemas/chainDetail.js';

const RESEARCHED = PQC_STATUSES.filter(s => s !== 'unknown');

const network = {
  type: 'object',
  additionalProperties: true,
  properties: { ...pqcBlock.properties, chainIds: { type: 'array', items: { type: 'integer' } } }
};

/**
 * /pqc — every network with post-quantum cryptography work (EVM or not), strongest first.
 * /pqc/discussions — every archived forum and news post about PQC, grouped by chain.
 * /pqc/:id — one chain's PQC block plus the recent forum and news posts about it.
 */
export async function pqcRoutes(fastify) {
  fastify.get('/pqc', {
    schema: {
      description: 'Post-quantum cryptography readiness of every researched network with post-quantum work (EVM chain ids where it has them), with its schemes and evidence. `status=not_supported` lists the reviewed networks found to have none.',
      querystring: {
        type: 'object',
        properties: {
          status: {
            type: 'string',
            enum: RESEARCHED,
            errorMessage: { enum: `Invalid status. Allowed: ${RESEARCHED.join(', ')}` }
          },
          scheme: { type: 'string', minLength: 1, maxLength: 40, description: 'A scheme name prefix (ML-DSA, Falcon-512, SLH-DSA, XMSS…) or a family (lattice, hash-based).' }
        },
        additionalProperties: false
      },
      response: {
        200: {
          type: 'object',
          properties: {
            updatedAt: { type: ['string', 'null'] },
            count: { type: 'integer' },
            byStatus: { type: 'object', additionalProperties: { type: 'integer' } },
            networks: { type: 'array', items: network }
          }
        }
      }
    }
  }, async (request) => {
    const networks = listPqcNetworks(request.query);
    // Counted over every reviewed network matching the scheme, not_supported included, whatever the status filter.
    const all = listPqcNetworks({ scheme: request.query.scheme, includeNotSupported: true });
    const byStatus = Object.fromEntries(RESEARCHED.map(s => [s, all.filter(n => n.status === s).length]));
    return { updatedAt: getPqcResearchInfo().updatedAt, count: networks.length, byStatus, networks };
  });

  fastify.get('/pqc/discussions', {
    schema: {
      description: 'Which chains discuss post-quantum cryptography: every forum and news post the feeds have archived about it, grouped by chain (with its reviewed status), busiest first.',
      querystring: {
        type: 'object',
        properties: {
          since: { type: 'string', format: 'date-time', description: 'Only posts published at or after this time.' },
          limit: { type: 'integer', minimum: 0, maximum: 50, default: 5, description: 'Posts listed per chain.' }
        },
        additionalProperties: false
      }
    }
  }, async (request) => getPqcDiscussions(request.query));

  fastify.get('/pqc/:id', {
    schema: {
      description: 'One chain\'s post-quantum cryptography readiness, plus its recent forum and news posts about post-quantum cryptography.',
      params: {
        type: 'object',
        properties: { id: { type: 'string', pattern: '^-?\\d+$', errorMessage: 'Invalid chain ID' } },
        required: ['id'],
        additionalProperties: false
      },
      querystring: { type: 'object', properties: {}, additionalProperties: false }
    }
  }, async (request, reply) => {
    const chainId = parseIntParam(request.params.id);
    const chain = getChainById(chainId);
    if (!chain) return sendError(reply, 404, 'Chain not found');
    return {
      chainId,
      name: chain.name,
      ...getPqcStatus(chainId),
      recentPosts: await getRecentPqcPosts(chainId)
    };
  });
}
