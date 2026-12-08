import { searchChains, getChainDetail, getAllChains, filterChainsByFamily, filterChainsBySource, filterChainsByPqc } from '../../store/queries.js';
import { SOURCE_STATUSES } from '../../sources/networkResearch.js';
import { PQC_STATUSES } from '../../sources/pqcResearch.js';
import { getPricesForChains, getPriceForChain } from '../../../priceService.js';
import { MAX_SEARCH_QUERY_LENGTH, RATE_LIMIT_WINDOW_MS, SEARCH_RATE_LIMIT_MAX } from '../../../config.js';
import { parseIntParam } from '../util/parseIntParam.js';
import { sendError } from '../util/sendError.js';
import { getChainProfile } from '../../services/chainProfile.js';
import { chainDetailSchema, chainErrorSchema } from '../schemas/chainDetail.js';

const VALID_TAGS = ['Testnet', 'L2', 'Beacon', 'ZK', 'Validium', 'Optimium'];

export async function chainsRoutes(fastify) {
  fastify.get('/chains', {
    schema: {
      querystring: {
        type: 'object',
        properties: {
          tag: {
            type: 'string',
            enum: VALID_TAGS,
            errorMessage: { enum: `Invalid tag. Allowed: ${VALID_TAGS.join(', ')}` }
          },
          family: { type: 'string', minLength: 1, maxLength: 100 },
          source: {
            type: 'string',
            enum: SOURCE_STATUSES,
            errorMessage: { enum: `Invalid source. Allowed: ${SOURCE_STATUSES.join(', ')}` }
          },
          pqc: {
            type: 'string',
            enum: PQC_STATUSES,
            errorMessage: { enum: `Invalid pqc. Allowed: ${PQC_STATUSES.join(', ')}` }
          }
        },
        additionalProperties: false
      }
    }
  }, async (request) => {
    const { tag, family, source, pqc } = request.query;
    let chains = getAllChains();
    if (tag) {
      chains = chains.filter(chain => chain.tags?.includes(tag));
    }
    chains = filterChainsByFamily(chains, family);
    chains = filterChainsBySource(chains, source);
    chains = filterChainsByPqc(chains, pqc);
    const chainIds = chains.map(c => c.chainId);
    const priceMap = await getPricesForChains(chainIds);
    const enriched = chains.map(chain => ({
      ...chain,
      price: priceMap.get(chain.chainId) ?? null
    }));
    return { count: enriched.length, chains: enriched };
  });

  fastify.get('/chains/:id', {
    schema: {
      description: 'Get chain metadata, optional static research, and native-asset price by chain ID.',
      response: { 200: chainDetailSchema, 400: chainErrorSchema, 404: chainErrorSchema },
      params: {
        type: 'object',
        properties: {
          id: {
            type: 'string',
            pattern: '^-?\\d+$',
            errorMessage: 'Invalid chain ID'
          }
        },
        required: ['id']
      }
    }
  }, async (request, reply) => {
    const chainId = parseIntParam(request.params.id);
    const chain = getChainDetail(chainId);
    if (!chain) return sendError(reply, 404, 'Chain not found');
    const price = await getPriceForChain(chainId);
    return { ...chain, price };
  });

  fastify.get('/chains/:id/profile', {
    schema: {
      description: 'Everything a chain profile page shows, in one response: the chain record with price, its relation graph (depth 2), RPC endpoints and their probe results, node clients, client software, hardforks, software updates and maintenance, its status page and its validation findings. A part whose source fails is null and named in `unavailable`. Cached for 30 seconds per chain.',
      params: {
        type: 'object',
        properties: {
          id: {
            type: 'string',
            pattern: '^-?\\d+$',
            errorMessage: 'Invalid chain ID'
          }
        },
        required: ['id']
      }
    }
  }, async (request, reply) => {
    const profile = await getChainProfile(parseIntParam(request.params.id));
    if (!profile) return sendError(reply, 404, 'Chain not found');
    reply.header('cache-control', 'public, max-age=30');
    return profile;
  });

  fastify.get('/search', {
    config: {
      rateLimit: { max: SEARCH_RATE_LIMIT_MAX, timeWindow: RATE_LIMIT_WINDOW_MS }
    },
    schema: {
      querystring: {
        type: 'object',
        properties: {
          q: {
            type: 'string',
            minLength: 1,
            maxLength: MAX_SEARCH_QUERY_LENGTH,
            errorMessage: {
              minLength: 'Query parameter "q" is required',
              maxLength: `Query too long. Max length: ${MAX_SEARCH_QUERY_LENGTH}`
            }
          }
        },
        required: ['q'],
        additionalProperties: false,
        errorMessage: {
          required: { q: 'Query parameter "q" is required' }
        }
      }
    }
  }, async (request) => {
    const { q } = request.query;
    const results = searchChains(q);
    return { query: q, count: results.length, results };
  });
}
