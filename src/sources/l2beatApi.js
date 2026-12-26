import {
  L2BEAT_API_ENABLED, L2BEAT_API_URL, L2BEAT_API_TIMEOUT_MS, L2BEAT_API_MAX_PER_MINUTE, L2BEAT_API_CACHE_MAX_BYTES
} from '../../config.js';
import { getFeed } from './feedHttp.js';
import { l2beatChainId, l2beatProjectUrl } from './l2beat.js';
import { logger } from '../util/logger.js';

/**
 * Everything L2BEAT's public API answers (api.ethbeat.org; L2BEAT is now named ETHBEAT), beyond the
 * project list src/sources/l2beat.js attaches to chains. No key. Served at /l2beat/* and by the
 * get_l2beat_data MCP tool.
 *
 * Their records are passed on as they are, so a field they add shows up here without a change; only
 * the outer shape is checked. Each answer is read when somebody asks for it and kept in memory:
 * fresh for the resource's `ttlMs`, then still served while a new copy is read behind it, up to
 * STALE_FACTOR times that; older than that it is served only when the new read fails. There is no
 * checked-in snapshot: these are moving figures, and an old copy would mislead.
 */

export const ATTRIBUTION = Object.freeze({
  source: 'L2BEAT',
  name: 'ETHBEAT (formerly L2BEAT)',
  url: 'https://ethbeat.org',
  text: 'Data: L2BEAT (ethbeat.org)'
});

export const TVS_RANGES = Object.freeze(['7d', '30d', '90d', '180d', '1y', 'max']);
export const ACTIVITY_RANGES = Object.freeze(['30d', '90d', '180d', '1y', 'max']);
export const TVS_CATEGORIES = Object.freeze(['layer2s', 'scaling']);

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const STALE_FACTOR = 8;
const NOT_FOUND_TTL_MS = 10 * MINUTE;
// After a failed read, the same address is not asked again for this long.
const RETRY_AFTER_FAILURE_MS = 30 * 1000;

const isList = body => Array.isArray(body);
// name -> how long an answer is fresh, and the shape that says it is the answer we know.
const RESOURCES = Object.freeze({
  projects: { ttlMs: 15 * MINUTE, ok: body => isList(body) && body.length > 0 },
  contracts: { ttlMs: 6 * HOUR, ok: isList },
  tokens: { ttlMs: 15 * MINUTE, ok: isList },
  tvs: { ttlMs: 15 * MINUTE, ok: isList },
  activity: { ttlMs: HOUR, ok: isList },
  interop: { ttlMs: 15 * MINUTE, ok: isList },
  defi: { ttlMs: 15 * MINUTE, ok: isList },
  crops: { ttlMs: HOUR, ok: body => isList(body?.projects) },
  cropsAddress: { ttlMs: 6 * HOUR, ok: body => isList(body?.matches) }
});

/** A read that could not be answered. `statusCode` is the one our own route should answer with. */
export class L2BeatApiError extends Error {
  constructor(message, statusCode) {
    super(message);
    this.name = 'L2BeatApiError';
    this.statusCode = statusCode;
  }
}

// ─── cache and request budget ───────────────────────────────────────────────

const state = {
  // path -> { resource, body, bytes, fetchedAt, notFound, failedAt, error }; oldest use first
  entries: new Map(),
  bytes: 0,
  inFlight: new Map(),
  // Times of the requests sent in the last minute, and until when their API asked us to wait.
  sentAt: [],
  waitUntil: 0,
  lastError: null
};

function store(path, entry) {
  drop(path);
  state.entries.set(path, entry);
  state.bytes += entry.bytes;
  for (const [key] of state.entries) {
    if (state.bytes <= L2BEAT_API_CACHE_MAX_BYTES || key === path) break;
    drop(key);
  }
}

function drop(path) {
  const old = state.entries.get(path);
  if (!old) return;
  state.bytes -= old.bytes;
  state.entries.delete(path);
}

function takeRequest() {
  const now = Date.now();
  if (now < state.waitUntil) throw new L2BeatApiError('L2BEAT asked us to slow down; try again in a minute', 503);
  while (state.sentAt.length && now - state.sentAt[0] >= MINUTE) state.sentAt.shift();
  if (state.sentAt.length >= L2BEAT_API_MAX_PER_MINUTE) {
    throw new L2BeatApiError('Too many L2BEAT reads right now; try again in a minute', 503);
  }
  state.sentAt.push(now);
}

function noteRateLimit(res) {
  const seconds = Number(res.headers?.get?.('retry-after'));
  state.waitUntil = Date.now() + (seconds > 0 ? Math.min(seconds * 1000, 5 * MINUTE) : MINUTE);
}

async function fetchEntry(resource, path) {
  takeRequest();
  let res;
  let text;
  try {
    res = await getFeed(`${L2BEAT_API_URL.replace(/\/+$/, '')}${path}`, L2BEAT_API_TIMEOUT_MS);
    if (res.ok) text = await res.text();
  } catch (err) {
    throw new L2BeatApiError(`L2BEAT could not be read: ${err?.name === 'TimeoutError' ? 'timeout' : err?.message ?? err}`, 502);
  }
  if (res.status === 404) return { resource, body: null, bytes: 0, fetchedAt: Date.now(), notFound: true };
  if (res.status === 429) {
    noteRateLimit(res);
    throw new L2BeatApiError('L2BEAT asked us to slow down; try again in a minute', 503);
  }
  if (!res.ok) throw new L2BeatApiError(`L2BEAT answered HTTP ${res.status}`, 502);
  let body;
  try { body = JSON.parse(text); } catch { throw new L2BeatApiError('L2BEAT answered something that is not JSON', 502); }
  if (!RESOURCES[resource].ok(body)) throw new L2BeatApiError('L2BEAT answered an unknown shape (their API changed?)', 502);
  return { resource, body, bytes: text.length, fetchedAt: Date.now(), notFound: false };
}

function refresh(resource, path) {
  const running = state.inFlight.get(path);
  if (running) return running;
  const promise = fetchEntry(resource, path)
    .then(entry => { store(path, entry); return entry; })
    .catch(err => {
      const old = state.entries.get(path);
      if (old) Object.assign(old, { failedAt: Date.now(), error: err.message });
      state.lastError = { path, message: err.message, at: new Date().toISOString() };
      logger.warn({ path, err: err.message }, 'L2BEAT API read failed');
      throw err;
    })
    .finally(() => state.inFlight.delete(path));
  state.inFlight.set(path, promise);
  return promise;
}

/** The entry for a path, or null when L2BEAT has no such record. Throws L2BeatApiError. */
async function read(resource, path) {
  if (!L2BEAT_API_ENABLED) throw new L2BeatApiError('L2BEAT data is disabled (L2BEAT_API_ENABLED=false)', 404);
  const entry = state.entries.get(path);
  if (!entry) return known(await refresh(resource, path));
  // Used last, so dropped last.
  state.entries.delete(path);
  state.entries.set(path, entry);
  const age = Date.now() - entry.fetchedAt;
  const ttl = entry.notFound ? NOT_FOUND_TTL_MS : RESOURCES[resource].ttlMs;
  if (age <= ttl) return known(entry);
  const justFailed = entry.failedAt && Date.now() - entry.failedAt < RETRY_AFTER_FAILURE_MS;
  if (justFailed) return known(entry);
  if (age <= ttl * STALE_FACTOR) {
    refresh(resource, path).catch(() => {});
    return known(entry);
  }
  return refresh(resource, path).then(known, () => known(entry));
}

const known = entry => (entry.notFound ? null : entry);

/** A list that always exists: a 404 for it means their API moved, not that there is nothing. */
async function readList(resource, path) {
  const entry = await read(resource, path);
  if (!entry) throw new L2BeatApiError(`L2BEAT no longer answers ${path}`, 502);
  return entry;
}

function envelope(entry) {
  const stale = Date.now() - entry.fetchedAt > RESOURCES[entry.resource].ttlMs * STALE_FACTOR;
  return { attribution: ATTRIBUTION, dataSource: stale ? 'stale' : 'live', fetchedAt: new Date(entry.fetchedAt).toISOString() };
}

function query(params) {
  const q = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) if (value !== undefined && value !== null) q.set(key, String(value));
  const text = q.toString();
  return text ? `?${text}` : '';
}

// ─── projects ───────────────────────────────────────────────────────────────

const withChain = p => ({ ...p, chainId: l2beatChainId(p), url: l2beatProjectUrl(p) });

/**
 * Every project L2BEAT tracks: layer 2s and 3s, bridges, DeFi and privacy projects, archived ones.
 * `chainId` is the registry's, which our curated map can correct.
 */
export async function getL2BeatProjects({ archived, layer, type } = {}) {
  const entry = await readList('projects', '/projects');
  const projects = entry.body
    .filter(p => archived === undefined || Boolean(p.isArchived) === archived)
    .filter(p => !layer || p.layer === layer)
    .filter(p => !type || String(p.type ?? '').toLowerCase() === type.toLowerCase())
    .map(withChain);
  return { ...envelope(entry), count: projects.length, projects };
}

/** One project by L2BEAT id, page slug or EVM chain ID; null when they track none. */
async function findProject(ref) {
  const entry = await readList('projects', '/projects');
  const wanted = String(ref).toLowerCase();
  const list = entry.body;
  const found = /^\d+$/.test(wanted)
    ? list.filter(p => l2beatChainId(p) === Number(wanted)).sort((a, b) => Number(Boolean(a.isArchived)) - Number(Boolean(b.isArchived)))[0]
    : list.find(p => p.id === wanted) ?? list.find(p => p.slug === wanted);
  return found ? { entry, project: withChain(found) } : null;
}

export async function getL2BeatProject(ref) {
  const found = await findProject(ref);
  return found ? { ...envelope(found.entry), project: found.project } : null;
}

const head = p => ({ id: p.id, name: p.name, chainId: p.chainId, url: p.url });

// A record kept per project: the project is looked up first, so only ids they list are ever asked for.
async function projectRecord(ref, resource, pathOf, build) {
  const found = await findProject(ref);
  if (!found) return null;
  const entry = await read(resource, pathOf(encodeURIComponent(found.project.id)));
  return entry ? { ...envelope(entry), project: head(found.project), ...build(entry.body) } : null;
}

export function getL2BeatContracts(ref) {
  return projectRecord(ref, 'contracts', id => `/project/${id}/contracts`, contracts => ({ count: contracts.length, contracts }));
}

/** The tokens that make up a project's value secured, largest first. */
export function getL2BeatTokens(ref) {
  return projectRecord(ref, 'tokens', id => `/project/${id}/tokens`, tokens => ({
    count: tokens.length,
    tokens: [...tokens].sort((a, b) => (b.valueUsd ?? 0) - (a.valueUsd ?? 0))
  }));
}

// ─── history ────────────────────────────────────────────────────────────────

const flags = ({ excludeAssociatedTokens, excludeRwaRestrictedTokens }) => ({
  // Their defaults are left to them: only what the caller set is sent.
  excludeAssociatedTokens, excludeRwaRestrictedTokens
});

/** Value secured over time: one project, or every active layer 2 and layer 3 together. */
export async function getL2BeatTvs({ project, range = '30d', category, ...options } = {}) {
  const build = points => ({ range, count: points.length, points });
  if (project != null) {
    return projectRecord(project, 'tvs', id => `/tvs/${id}${query({ range, ...flags(options) })}`, build);
  }
  const entry = await readList('tvs', `/tvs${query({ category, range, ...flags(options) })}`);
  return { ...envelope(entry), ...build(entry.body) };
}

/** Transactions and user operations per day: one project, or all of them together. */
export async function getL2BeatActivity({ project, range = '30d' } = {}) {
  const build = points => ({ range, count: points.length, points });
  if (project != null) return projectRecord(project, 'activity', id => `/activity/${id}${query({ range })}`, build);
  const entry = await readList('activity', `/activity${query({ range })}`);
  return { ...envelope(entry), ...build(entry.body) };
}

/** Amount and value of one token over time; the ids are the `tokenId`s getL2BeatTokens lists. */
export async function getL2BeatTokenHistory(tokenId, { range = '30d' } = {}) {
  const entry = await read('tvs', `/tvs/token/${encodeURIComponent(tokenId)}${query({ range })}`);
  return entry ? { ...envelope(entry), tokenId, range, count: entry.body.length, points: entry.body } : null;
}

// ─── interop ────────────────────────────────────────────────────────────────

// Interop chains that are not projects of theirs with a chain ID, checked against our registry.
// Hyperliquid, Solana and Lighter have none.
const INTEROP_CHAIN_IDS = Object.freeze({ polygonpos: 137, plasma: 9745, tron: 728126428, arc: 5042 });

async function interopChainIds() {
  // Only a label: the transfers are answered without it when the project list cannot be read.
  const entry = await readList('projects', '/projects').catch(() => null);
  const ids = new Map(Object.entries(INTEROP_CHAIN_IDS));
  for (const p of entry?.body ?? []) {
    const chainId = l2beatChainId(p);
    if (chainId != null) ids.set(p.id, chainId);
  }
  return ids;
}

/** Transfers of the last 24 hours per bridging protocol, each with the chains it served. */
export async function getL2BeatInteropProtocols() {
  const [entry, ids] = await Promise.all([readList('interop', '/interop/protocols'), interopChainIds()]);
  const protocols = entry.body.map(p => ({
    ...p, chainsBreakdown: (p.chainsBreakdown ?? []).map(c => ({ ...c, chainId: ids.get(c.id) ?? null }))
  }));
  return { ...envelope(entry), count: protocols.length, protocols };
}

/** Transfers of the last 24 hours per chain, in and out, each with the protocols used. */
export async function getL2BeatInteropChains() {
  const [entry, ids] = await Promise.all([readList('interop', '/interop/chains'), interopChainIds()]);
  const chains = entry.body.map(c => ({ ...c, chainId: ids.get(c.id) ?? null }));
  return { ...envelope(entry), count: chains.length, chains };
}

/** One interop chain by their id or EVM chain ID; null when they do not measure it. */
export async function getL2BeatInteropChain(ref) {
  const { chains, count: _count, ...rest } = await getL2BeatInteropChains();
  const wanted = String(ref).toLowerCase();
  const chain = chains.find(c => (/^\d+$/.test(wanted) ? c.chainId === Number(wanted) : c.id === wanted));
  return chain ? { ...rest, chain } : null;
}

// ─── DeFi and CROPS reviews ─────────────────────────────────────────────────

const byIdOrSlug = (list, ref) => {
  const wanted = String(ref).toLowerCase();
  return list.find(p => p.id === wanted) ?? list.find(p => p.slug === wanted) ?? null;
};

export async function getL2BeatDefi() {
  const entry = await readList('defi', '/defi/projects');
  return { ...envelope(entry), count: entry.body.length, projects: entry.body };
}

export async function getL2BeatDefiProject(ref) {
  const { projects, count: _count, ...rest } = await getL2BeatDefi();
  const project = byIdOrSlug(projects, ref);
  return project ? { ...rest, project } : null;
}

/** CROPS reviews: censorship resistance, open source, privacy and security of a protocol. */
export async function getL2BeatCrops() {
  const entry = await readList('crops', '/crops/projects.json');
  return { ...envelope(entry), count: entry.body.projects.length, ...entry.body };
}

/** One reviewed protocol; null means L2BEAT has not reviewed it, which says nothing about it. */
export async function getL2BeatCropsProject(ref) {
  const { projects, count: _count, ...rest } = await getL2BeatCrops();
  const project = byIdOrSlug(projects, ref);
  return project ? { ...rest, project } : null;
}

/** The reviewed protocols a contract, implementation or permission holder belongs to. */
export async function getL2BeatCropsAddress(chainId, address) {
  const entry = await read('cropsAddress', `/crops/address/${Number(chainId)}/${String(address).toLowerCase()}.json`);
  return entry ? { ...envelope(entry), ...entry.body } : null;
}

// ─── status and test hooks ──────────────────────────────────────────────────

export function getL2BeatApiStatus() {
  const now = Date.now();
  return {
    attribution: ATTRIBUTION,
    enabled: L2BEAT_API_ENABLED,
    apiUrl: L2BEAT_API_URL,
    cached: { answers: state.entries.size, bytes: state.bytes, maxBytes: L2BEAT_API_CACHE_MAX_BYTES },
    requestsLastMinute: state.sentAt.filter(t => now - t < MINUTE).length,
    maxRequestsPerMinute: L2BEAT_API_MAX_PER_MINUTE,
    waitingUntil: state.waitUntil > now ? new Date(state.waitUntil).toISOString() : null,
    lastError: state.lastError
  };
}

export function _resetL2BeatApiForTests() {
  Object.assign(state, { entries: new Map(), bytes: 0, inFlight: new Map(), sentAt: [], waitUntil: 0, lastError: null });
}
