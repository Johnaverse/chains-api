import { mkdir, readFile, readdir, rename, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import {
  DATA_CACHE_ENABLED, L2BEAT_API_URL, L2BEAT_COLLECT_DIR, L2BEAT_COLLECT_ENABLED,
  L2BEAT_COLLECT_INTERVAL_MS, L2BEAT_COLLECT_TIMEOUT_MS
} from '../../config.js';
import { getFeed } from './feedHttp.js';
import { l2beatChainId, l2beatProjectUrl } from './l2beat.js';
import { logger } from '../util/logger.js';
import { trimEndOf } from '../util/text.js';

/**
 * Our own copy of what L2BEAT's public API (api.ethbeat.org; L2BEAT is now named ETHBEAT) holds
 * beyond the project record src/sources/l2beat.js attaches to chains: value secured and activity
 * over time, tokens, contracts, transfers between chains, and the DeFi and CROPS reviews.
 *
 * Nothing here is read when a visitor asks. A collector started with the server reads one dataset
 * at a time on its own schedule, with a pause between requests, and keeps the result in memory in
 * our own format (and on disk, so a restart does not start over). The readers below only look at
 * that copy: a request to this service never causes a request to L2BEAT, and what a visitor asks
 * for does not change what is collected or when.
 *
 * A dataset not collected yet is "pending" (503 on the routes). A failed read keeps the last
 * copy and is tried again later; it never degrades /health.
 */

export const ATTRIBUTION = Object.freeze({
  source: 'L2BEAT',
  name: 'ETHBEAT (formerly L2BEAT)',
  url: 'https://ethbeat.org',
  text: 'Data: L2BEAT (ethbeat.org)'
});

export const HISTORY_RANGES = Object.freeze(['30d', '90d', '1y', 'max']);
const RANGE_DAYS = { '30d': 30, '90d': 90, '1y': 365 };

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const DAY_SECONDS = 86400;
// A history is read in full the first time and once a week (figures of past days get corrected);
// in between only the last 30 days are read and merged in.
const FULL_HISTORY_EVERY_MS = 7 * DAY;
const FORMAT = 1;
// A wait L2BEAT asks for is kept in full; this only guards against a header that makes no sense.
const MAX_WAIT_MS = DAY;

/** A read that cannot be answered from the copy. `statusCode` is what a route should answer with. */
export class L2BeatDataUnavailable extends Error {
  constructor(message, statusCode) {
    super(message);
    this.name = 'L2BeatDataUnavailable';
    this.statusCode = statusCode;
  }
}

// ─── their records -> ours ──────────────────────────────────────────────────

const text = value => (typeof value === 'string' && value ? value : null);
const number = value => (Number.isFinite(value) ? value : null);
const cents = value => (Number.isFinite(value) ? Math.round(value * 100) / 100 : null);
const iso = seconds => (Number.isFinite(seconds) ? new Date(seconds * 1000).toISOString() : null);
const array = value => (Array.isArray(value) ? value : []);

function listOf(body) {
  if (!Array.isArray(body)) throw new Error('unknown shape (their API changed?)');
  return body;
}

/** The newest `timestamp` of a list of their records, as a date. */
const asOf = records => iso(records.reduce((max, r) => (Number.isFinite(r?.timestamp) && r.timestamp > max ? r.timestamp : max), 0) || null);

export function normalizeProjects(body) {
  const projects = listOf(body).filter(p => text(p?.id)).map(p => ({
    id: p.id,
    slug: text(p.slug),
    name: text(p.name) ?? p.id,
    chainId: l2beatChainId(p),
    url: l2beatProjectUrl(p),
    layer: text(p.layer),
    type: text(p.type),
    stage: text(p.stage),
    hostChain: text(p.hostChain),
    isArchived: Boolean(p.isArchived),
    isUnderReview: Boolean(p.isUnderReview),
    valueSecuredUsd: cents(p.tvs?.breakdown?.total),
    change7d: number(p.tvs?.change7d)
  }));
  if (!projects.length) throw new Error('no projects (their API changed?)');
  return { projects };
}

const TVS_COLUMNS = Object.freeze(['totalUsd', 'native', 'canonical', 'external', 'stablecoins', 'eth', 'btc', 'other', 'publicRwa', 'restrictedRwa', 'ethPriceUsd']);
const ACTIVITY_COLUMNS = Object.freeze(['transactions', 'userOperations']);

const tvsRow = p => [
  p.timestamp, cents(p.totalTvs),
  cents(p.bySource?.native), cents(p.bySource?.canonical), cents(p.bySource?.external),
  cents(p.byCategory?.stablecoins), cents(p.byCategory?.eth), cents(p.byCategory?.btc), cents(p.byCategory?.other),
  cents(p.byCategory?.publicRwa), cents(p.byCategory?.restrictedRwa), cents(p.ethPrice)
];
const activityRow = p => [p.timestamp, number(p.txCount), number(p.uopsCount)];

function seriesRows(body, toRow, valueKey) {
  const points = listOf(body);
  const rows = points.filter(p => Number.isFinite(p?.timestamp) && Number.isFinite(p[valueKey])).map(p => toRow(p));
  if (points.length && !rows.length) throw new Error('unknown shape (their API changed?)');
  return rows.sort((a, b) => a[0] - b[0]);
}

/**
 * One point per day (midnight UTC) plus the newest point, whatever resolution they answered in.
 * `old` is the series kept so far (`{ timestamps, columns }`), or null to start over.
 */
export function mergeSeries(old, rows, width) {
  if (!rows.length) return old ?? null;
  const byTime = new Map();
  if (old) {
    old.timestamps.forEach((t, i) => {
      // The newest point of the last read was "now" then; it is not a day's figure.
      if (t % DAY_SECONDS === 0) byTime.set(t, [t, ...old.columns.map(column => column[i])]);
    });
  }
  const newest = rows.at(-1)[0];
  for (const row of rows) if (row[0] % DAY_SECONDS === 0 || row[0] === newest) byTime.set(row[0], row);
  const merged = [...byTime.values()].sort((a, b) => a[0] - b[0]);
  return {
    timestamps: merged.map(row => row[0]),
    columns: Array.from({ length: width }, (_, i) => merged.map(row => row[i + 1]))
  };
}

export function normalizeTokens(body) {
  const records = listOf(body).filter(t => text(t?.tokenId));
  const tokens = records.map(t => {
    const warning = t.bridgedUsing?.warning;
    return {
      id: t.tokenId,
      symbol: text(t.symbol),
      name: text(t.name),
      source: text(t.source),
      category: text(t.category),
      valueUsd: cents(t.valueUsd),
      amount: number(t.amount),
      priceUsd: number(t.priceUsd),
      isGasToken: Boolean(t.isGasToken),
      isAssociated: Boolean(t.isAssociated),
      bridges: array(t.bridgedUsing?.bridges).map(b => text(b?.name)).filter(Boolean),
      warning: text(warning) ?? text(warning?.value),
      addresses: array(t.addresses).filter(a => text(a?.address)).map(a => ({ address: a.address, chain: text(a.chain) }))
    };
  }).sort((a, b) => (b.valueUsd ?? 0) - (a.valueUsd ?? 0));
  return { asOf: asOf(records), tokens };
}

export function normalizeContracts(body) {
  return {
    contracts: listOf(body).filter(c => text(c?.contractAddress)).map(c => ({ name: text(c.name), address: c.contractAddress, chain: text(c.chain) }))
  };
}

export function normalizeInteropChains(body) {
  const records = listOf(body).filter(c => text(c?.id));
  return {
    periodEnd: asOf(records),
    chains: records.map(c => ({
      id: c.id,
      name: text(c.name) ?? c.id,
      volumeUsd: cents(c.totalVolume),
      transfers: number(c.totalTransferCount),
      inflowsUsd: cents(c.inflowsUsd),
      outflowsUsd: cents(c.outflowsUsd),
      avgTransferSeconds: number(c.avgTransferTimeSeconds),
      bridges: array(c.protocolsBreakdown).filter(p => text(p?.id)).map(p => ({
        id: p.id, name: text(p.name) ?? p.id, volumeUsd: cents(p.volume), transfers: number(p.transferCount)
      }))
    }))
  };
}

export function normalizeInteropBridges(body) {
  const records = listOf(body).filter(p => text(p?.id));
  return {
    periodEnd: asOf(records),
    bridges: records.map(p => ({
      id: p.id,
      name: text(p.name) ?? p.id,
      group: text(p.subgroupId),
      volumeUsd: cents(p.totalVolume),
      transfers: number(p.totalTransferCount),
      // One figure, or one per direction where the two differ (a rollup's bridge); null when unknown.
      avgTransferSeconds: number(p.avgTransferTime?.duration),
      avgTransferSecondsByDirection: Array.isArray(p.avgTransferTime?.splits)
        ? p.avgTransferTime.splits.map(s => ({ direction: text(s?.label), seconds: number(s?.duration) }))
        : null,
      chains: array(p.chainsBreakdown).filter(c => text(c?.id)).map(c => ({
        id: c.id, name: text(c.name) ?? c.id, volumeUsd: cents(c.volume), transfers: number(c.transferCount),
        avgTransferSeconds: number(c.avgTransferTimeSeconds)
      }))
    }))
  };
}

export function normalizeDefi(body) {
  return {
    projects: listOf(body).filter(p => text(p?.id)).map(p => ({
      id: p.id,
      slug: text(p.slug),
      name: text(p.name) ?? p.id,
      category: text(p.category),
      isUnderReview: Boolean(p.isUnderReview),
      tokens: array(p.tokens).map(t => ({ symbol: text(t?.symbol), name: text(t?.name), address: text(t?.address), chain: text(t?.chain) })),
      risks: array(p.risks).map(r => ({
        key: text(r?.key), name: text(r?.name), value: text(r?.value), detail: text(r?.secondLine),
        sentiment: text(r?.sentiment), description: text(r?.description)
      })),
      metrics: array(p.metrics).map(m => ({
        key: text(m?.key), name: text(m?.name), unit: text(m?.unit), value: number(m?.value),
        at: iso(m?.timestamp), isEstimated: Boolean(m?.isEstimated)
      }))
    }))
  };
}

const CROPS_AREAS = Object.freeze(['censorshipResistance', 'openSource', 'privacy', 'security']);
const texts = value => array(value).map(text).filter(Boolean);

export function normalizeCrops(body) {
  if (!Array.isArray(body?.projects)) throw new Error('unknown shape (their API changed?)');
  return {
    reviewedAt: iso(body.generatedAt),
    commit: text(body.commit),
    // Where the reviewed set is attested onchain; kept as they publish it.
    attestations: body.attestations ?? null,
    projects: body.projects.filter(p => text(p?.id)).map(p => ({
      id: p.id,
      slug: text(p.slug),
      name: text(p.name) ?? p.id,
      url: text(p.href),
      inGarden: Boolean(p.inGarden),
      attestation: p.attestation ?? null,
      review: Object.fromEntries(CROPS_AREAS.filter(area => p.crops?.[area]).map(area => {
        const c = p.crops[area];
        return [area, {
          sentiment: text(c.sentiment),
          status: text(c.status),
          found: texts(c.points),
          missing: texts(c.missing),
          alsoConsidered: texts(c.additionalConsiderations),
          notReviewed: texts(c.notReviewed),
          license: c.license ? { name: text(c.license.name), spdxId: text(c.license.spdxId), url: text(c.license.url) } : null
        }];
      }))
    }))
  };
}

// ─── what is collected, and how often ───────────────────────────────────────

const whole = (key, every, path, normalize, optional = false) => ({
  key, every, optional, plan: () => ({ path, read: body => ({ data: normalize(body) }) })
});

function history(key, every, base, toRow, valueKey, width, optional = false) {
  return {
    key, every, optional,
    plan(slot) {
      const full = !slot?.data || !slot.fullAt || Date.now() - slot.fullAt >= FULL_HISTORY_EVERY_MS;
      return {
        path: `${base}?range=${full ? 'max' : '30d'}`,
        read: body => ({
          data: mergeSeries(full ? null : slot.data, seriesRows(body, toRow, valueKey), width),
          fullAt: full ? Date.now() : slot.fullAt
        })
      };
    }
  };
}

const GLOBAL_JOBS = Object.freeze([
  whole('projects', 6 * HOUR, '/projects', normalizeProjects),
  history('total:value', HOUR, '/tvs', tvsRow, 'totalTvs', TVS_COLUMNS.length),
  history('total:activity', HOUR, '/activity', activityRow, 'txCount', ACTIVITY_COLUMNS.length),
  whole('interop:chains', HOUR, '/interop/chains', normalizeInteropChains),
  whole('interop:bridges', HOUR, '/interop/protocols', normalizeInteropBridges),
  whole('reviews:defi', 12 * HOUR, '/defi/projects', normalizeDefi),
  whole('reviews:crops', 12 * HOUR, '/crops/projects.json', normalizeCrops)
]);

// Their ids go into a request path and a file name: only plain ones are ever used.
const SAFE_ID = /^[A-Za-z0-9._-]{1,64}$/;
/** History, tokens and contracts are collected for the layer 2s and 3s they list as current. */
const isCollected = p => !p.isArchived && (p.layer === 'layer2' || p.layer === 'layer3') && SAFE_ID.test(p.id);

function projectJobs(p) {
  const id = encodeURIComponent(p.id);
  return [
    history(`value:${p.id}`, 6 * HOUR, `/tvs/${id}`, tvsRow, 'totalTvs', TVS_COLUMNS.length, true),
    history(`activity:${p.id}`, 6 * HOUR, `/activity/${id}`, activityRow, 'txCount', ACTIVITY_COLUMNS.length, true),
    whole(`tokens:${p.id}`, 12 * HOUR, `/project/${id}/tokens`, normalizeTokens, true),
    whole(`contracts:${p.id}`, DAY, `/project/${id}/contracts`, normalizeContracts, true)
  ];
}

// ─── state ──────────────────────────────────────────────────────────────────

const state = {
  // key -> { at (ms of the last good read), data, fullAt?, none? }
  slots: new Map(),
  // key -> { at, failures }: the last try, while the copy above stays as it is
  attempts: new Map(),
  jobs: null,
  jobsFor: undefined,
  on: false,
  frozen: false,
  timer: null,
  running: false,
  loading: null,
  waitUntil: 0,
  requests: 0,
  startedAt: null,
  lastCollectedAt: null,
  lastError: null,
  saveFailed: false,
  saving: null,
  // undefined: the configured directory; tests set their own, or null for none
  dir: undefined
};

/** Every dataset in the order it is collected: the shared ones, then project by project, largest first. */
function jobs() {
  const slot = state.slots.get('projects');
  if (state.jobs && state.jobsFor === slot) return state.jobs;
  const projects = (slot?.data?.projects ?? []).filter(isCollected)
    .sort((a, b) => (b.valueSecuredUsd ?? -1) - (a.valueSecuredUsd ?? -1));
  state.jobs = [...GLOBAL_JOBS, ...projects.flatMap(projectJobs)];
  state.jobsFor = slot;
  return state.jobs;
}

function isDue(job, now) {
  const attempt = state.attempts.get(job.key);
  // After a failure: 30 s, 1 min, 2 min … up to an hour, so one broken dataset does not hold up the rest.
  if (attempt?.failures && now - attempt.at < Math.min(30 * 1000 * 2 ** (attempt.failures - 1), HOUR)) return false;
  const slot = state.slots.get(job.key);
  return !slot || now - slot.at >= job.every;
}

// ─── the copy on disk ───────────────────────────────────────────────────────

function saveDir() {
  if (state.dir !== undefined) return state.dir;
  return DATA_CACHE_ENABLED && L2BEAT_COLLECT_DIR ? resolve(L2BEAT_COLLECT_DIR) : null;
}
const fileOf = key => `${key.replace(/[^A-Za-z0-9._-]/g, '_')}.json`;

async function save(key, slot) {
  const dir = saveDir();
  if (!dir) return;
  const file = join(dir, fileOf(key));
  const tmp = `${file}.tmp-${process.pid}`;
  try {
    await mkdir(dir, { recursive: true });
    await writeFile(tmp, JSON.stringify({ format: FORMAT, key, slot }), 'utf8');
    await rename(tmp, file);
  } catch (err) {
    // A read-only disk fails every time: say it once.
    if (!state.saveFailed) logger.warn({ dir, err: err.message }, 'L2BEAT copy could not be written to disk; it is kept in memory only');
    state.saveFailed = true;
  }
}

async function loadSaved() {
  const dir = saveDir();
  if (!dir) return;
  let names;
  try { names = await readdir(dir); } catch { return; }
  let loaded = 0;
  for (const name of names) {
    if (!name.endsWith('.json')) continue;
    try {
      const saved = JSON.parse(await readFile(join(dir, name), 'utf8'));
      const ok = saved?.format === FORMAT && typeof saved.key === 'string' && Number.isFinite(saved.slot?.at) && saved.slot.at <= Date.now();
      if (!ok || state.slots.has(saved.key)) continue;
      state.slots.set(saved.key, saved.slot);
      loaded++;
    } catch { /* a broken file is collected again */ }
  }
  if (loaded) logger.info({ dir, datasets: loaded }, 'L2BEAT copy loaded from disk');
}

// ─── the collector ──────────────────────────────────────────────────────────

/**
 * How long a 429 asks us to wait: `Retry-After` in seconds or as an HTTP date, in full.
 * A minute when it does not say, or names a time that has passed.
 */
export function retryAfterMs(value, now = Date.now()) {
  const stated = String(value ?? '').trim();
  const ms = /^\d+$/.test(stated) ? Number(stated) * 1000 : Date.parse(stated) - now;
  return Number.isFinite(ms) && ms > MINUTE ? Math.min(ms, MAX_WAIT_MS) : MINUTE;
}

async function fetchDataset(path) {
  const res = await getFeed(`${trimEndOf(L2BEAT_API_URL, '/')}${path}`, L2BEAT_COLLECT_TIMEOUT_MS);
  if (res.status === 404) return { missing: true };
  if (res.status === 429) {
    const err = new Error('L2BEAT asked us to slow down');
    err.waitMs = retryAfterMs(res.headers?.get?.('retry-after'));
    throw err;
  }
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return { body: await res.json() };
}

/**
 * Read the next dataset that is due, if any. One at a time; never throws.
 * Resolves to the key read (or tried), or null when nothing was due.
 */
export async function collectNext() {
  const now = Date.now();
  if (state.running || now < state.waitUntil) return null;
  const job = jobs().find(j => isDue(j, now));
  if (!job) return null;
  state.running = true;
  const attempt = state.attempts.get(job.key) ?? { at: 0, failures: 0 };
  attempt.at = now;
  state.attempts.set(job.key, attempt);
  try {
    const plan = job.plan(state.slots.get(job.key));
    state.requests++;
    const got = await fetchDataset(plan.path);
    if (got.missing && !job.optional) throw new Error('HTTP 404');
    // They have nothing under this address: remembered, so it is not asked again until due.
    const slot = got.missing ? { at: Date.now(), none: true, data: null } : { at: Date.now(), ...plan.read(got.body) };
    if (!got.missing && slot.data == null) Object.assign(slot, { none: true });
    state.slots.set(job.key, slot);
    attempt.failures = 0;
    state.lastCollectedAt = slot.at;
    // One write after the other: two of the same dataset never cross, and the last one stands.
    state.saving = (state.saving ?? Promise.resolve()).then(() => save(job.key, slot));
  } catch (err) {
    const message = err?.name === 'TimeoutError' ? 'timeout' : String(err?.message ?? err).slice(0, 200);
    if (err?.waitMs) state.waitUntil = Date.now() + err.waitMs;
    else attempt.failures++;
    state.lastError = { dataset: job.key, message, at: new Date().toISOString() };
    logger.warn({ dataset: job.key, err: message }, 'L2BEAT collection failed; keeping the last copy');
  } finally {
    state.running = false;
  }
  return job.key;
}

function schedule(delay) {
  state.timer = setTimeout(async () => {
    await collectNext();
    if (state.on) schedule(L2BEAT_COLLECT_INTERVAL_MS);
  }, delay);
  state.timer.unref?.();
}

/** Start collecting (once). The copy on disk is loaded first, so only what is due is read. */
export function startL2BeatCollector() {
  if (!L2BEAT_COLLECT_ENABLED || state.on || state.frozen) return;
  state.on = true;
  state.startedAt = Date.now();
  state.loading ??= loadSaved();
  state.loading.finally(() => { if (state.on) schedule(0); });
}

export function stopL2BeatCollector() {
  state.on = false;
  if (state.timer) clearTimeout(state.timer);
  state.timer = null;
}

// ─── readers: the copy only ─────────────────────────────────────────────────

const pending = () => (L2BEAT_COLLECT_ENABLED
  ? new L2BeatDataUnavailable('This L2BEAT data has not been collected yet. Try again in a few minutes.', 503)
  : new L2BeatDataUnavailable('L2BEAT data is not collected here (L2BEAT_COLLECT_ENABLED=false).', 404));

/** The slot, or a throw while it is not collected yet. */
function slotOf(key) {
  const slot = state.slots.get(key);
  if (!slot) throw pending();
  return slot;
}

const collectedAt = slot => new Date(slot.at).toISOString();
const envelope = slot => ({ attribution: ATTRIBUTION, collectedAt: collectedAt(slot) });
const brief = p => ({ id: p.id, name: p.name, chainId: p.chainId, url: p.url });

/**
 * The chain ID a reference names: digits with no leading zero that are exact as a number.
 * Anything else ("042161", a number too large to hold) is no chain ID, and is looked up as an id.
 */
function asChainId(ref) {
  const stated = String(ref);
  return /^[1-9]\d{0,15}$/.test(stated) && Number.isSafeInteger(Number(stated)) ? Number(stated) : null;
}

/** A project by L2BEAT id, page slug or EVM chain ID (a current project before an archived one). */
function findProject(ref) {
  const { projects } = slotOf('projects').data;
  const wanted = String(ref).toLowerCase();
  const chainId = asChainId(wanted);
  if (chainId != null) {
    return projects.filter(p => p.chainId === chainId).sort((a, b) => Number(a.isArchived) - Number(b.isArchived))[0] ?? null;
  }
  return projects.find(p => p.id === wanted) ?? projects.find(p => p.slug === wanted) ?? null;
}

/**
 * Every project L2BEAT tracks: layer 2s and 3s, bridges, DeFi and privacy projects, archived ones.
 * `chainId` is the registry's, which our curated map can correct.
 */
export function getL2BeatProjects({ archived, layer, type } = {}) {
  const slot = slotOf('projects');
  const projects = slot.data.projects
    .filter(p => archived === undefined || p.isArchived === archived)
    .filter(p => !layer || p.layer === layer)
    .filter(p => !type || String(p.type ?? '').toLowerCase() === type.toLowerCase());
  return { ...envelope(slot), count: projects.length, projects };
}

function cut(series, range) {
  const days = RANGE_DAYS[range];
  const { timestamps, columns } = series;
  const from = days ? timestamps.findIndex(t => t >= timestamps.at(-1) - days * DAY_SECONDS) : 0;
  return { timestamps: timestamps.slice(from), columns: columns.map(column => column.slice(from)) };
}

function valueView(slot, range) {
  if (!slot?.data) return null;
  const { timestamps, columns: c } = cut(slot.data, range);
  return {
    collectedAt: collectedAt(slot),
    count: timestamps.length,
    timestamps,
    totalUsd: c[0],
    bySource: { native: c[1], canonical: c[2], external: c[3] },
    byAsset: { stablecoins: c[4], eth: c[5], btc: c[6], other: c[7], publicRwa: c[8], restrictedRwa: c[9] },
    ethPriceUsd: c[10]
  };
}

function activityView(slot, range) {
  if (!slot?.data) return null;
  const { timestamps, columns: c } = cut(slot.data, range);
  return { collectedAt: collectedAt(slot), count: timestamps.length, timestamps, transactions: c[0], userOperations: c[1] };
}

/**
 * Value secured and activity per day, as columns over `timestamps` (unix seconds, midnight UTC;
 * the last one is the newest reading). `ref` null: all current layer 2s and 3s together.
 * Null when L2BEAT has no history for the project; a block is null when it has none of that kind.
 */
export function getL2BeatHistory(ref, { range = '30d' } = {}) {
  let project = null;
  let keys = ['total:value', 'total:activity'];
  if (ref != null) {
    project = findProject(ref);
    if (!project || !isCollected(project)) return null;
    keys = [`value:${project.id}`, `activity:${project.id}`];
  }
  const [value, activity] = keys.map(key => state.slots.get(key));
  // A null block says "L2BEAT has none", so nothing is answered before both have been read once.
  if (!value || !activity) throw pending();
  if (!value.data && !activity.data) return null;
  return {
    attribution: ATTRIBUTION,
    ...(project ? { project: brief(project) } : {}),
    range,
    valueSecured: valueView(value, range),
    activity: activityView(activity, range)
  };
}

// A dataset kept per project; null when L2BEAT has none for it.
function projectDataset(ref, kind) {
  const project = findProject(ref);
  if (!project || !isCollected(project)) return null;
  const slot = slotOf(`${kind}:${project.id}`);
  return slot.data ? { ...envelope(slot), project: brief(project), ...slot.data } : null;
}

/** The tokens that make up a project's value secured, largest first. */
export function getL2BeatTokens(ref) {
  const out = projectDataset(ref, 'tokens');
  return out && { ...out, count: out.tokens.length };
}

export function getL2BeatContracts(ref) {
  const out = projectDataset(ref, 'contracts');
  return out && { ...out, count: out.contracts.length };
}

// Interop chains that are not projects of theirs with a chain ID, checked against our registry.
// Hyperliquid, Solana and Lighter have none.
const INTEROP_CHAIN_IDS = Object.freeze({ polygonpos: 137, plasma: 9745, tron: 728126428, arc: 5042 });

function interopChainId() {
  // Only a label: the transfers are served without it while the project list is not there.
  const ids = new Map(Object.entries(INTEROP_CHAIN_IDS));
  for (const p of state.slots.get('projects')?.data?.projects ?? []) {
    if (p.chainId != null && !p.isArchived) ids.set(p.id, p.chainId);
  }
  return id => ids.get(id) ?? null;
}

/** Transfers of the last 24 hours per chain, in and out, each with the bridges used. */
export function getL2BeatInteropChains() {
  const slot = slotOf('interop:chains');
  const chainId = interopChainId();
  const chains = slot.data.chains.map(c => ({ ...c, chainId: chainId(c.id) }));
  return { ...envelope(slot), period: '24h', periodEnd: slot.data.periodEnd, count: chains.length, chains };
}

/** One chain by their id or EVM chain ID; null when they do not measure it. */
export function getL2BeatInteropChain(ref) {
  const { chains, count: _count, ...rest } = getL2BeatInteropChains();
  const wanted = String(ref).toLowerCase();
  const chainId = asChainId(wanted);
  const chain = chains.find(c => (chainId != null ? c.chainId === chainId : c.id === wanted));
  return chain ? { ...rest, chain } : null;
}

/** Transfers of the last 24 hours per bridge, each with the chains it served. */
export function getL2BeatInteropBridges() {
  const slot = slotOf('interop:bridges');
  const chainId = interopChainId();
  const bridges = slot.data.bridges.map(b => ({ ...b, chains: b.chains.map(c => ({ ...c, chainId: chainId(c.id) })) }));
  return { ...envelope(slot), period: '24h', periodEnd: slot.data.periodEnd, count: bridges.length, bridges };
}

function review(key, ref) {
  const slot = slotOf(key);
  const { projects, ...about } = slot.data;
  if (ref == null) return { ...envelope(slot), ...about, count: projects.length, projects };
  const wanted = String(ref).toLowerCase();
  const project = projects.find(p => p.id === wanted) ?? projects.find(p => p.slug === wanted);
  return project ? { ...envelope(slot), ...about, project } : null;
}

/** DeFi protocols L2BEAT assessed: risks and metrics. With `ref`: one of them, or null. */
export const getL2BeatDefiReviews = ref => review('reviews:defi', ref);

/**
 * CROPS reviews: censorship resistance, open source, privacy and security of a protocol.
 * With `ref`: one of them; null means not reviewed, which says nothing about the protocol.
 */
export const getL2BeatCropsReviews = ref => review('reviews:crops', ref);

// ─── status and test hooks ──────────────────────────────────────────────────

export function getL2BeatDataStatus() {
  const now = Date.now();
  const all = jobs();
  const collected = all.filter(job => state.slots.has(job.key));
  const oldest = collected.reduce((min, job) => Math.min(min, state.slots.get(job.key).at), Infinity);
  return {
    attribution: ATTRIBUTION,
    enabled: L2BEAT_COLLECT_ENABLED,
    collecting: state.on,
    startedAt: state.startedAt ? new Date(state.startedAt).toISOString() : null,
    intervalMs: L2BEAT_COLLECT_INTERVAL_MS,
    datasets: { total: all.length, collected: collected.length, due: all.filter(job => isDue(job, now)).length },
    projects: (state.slots.get('projects')?.data?.projects ?? []).filter(isCollected).length,
    requestsSent: state.requests,
    lastCollectedAt: state.lastCollectedAt ? new Date(state.lastCollectedAt).toISOString() : null,
    oldestCopyAt: Number.isFinite(oldest) ? new Date(oldest).toISOString() : null,
    waitingUntil: state.waitUntil > now ? new Date(state.waitUntil).toISOString() : null,
    lastError: state.lastError,
    savedToDisk: Boolean(saveDir()) && !state.saveFailed
  };
}

function reset() {
  stopL2BeatCollector();
  Object.assign(state, {
    slots: new Map(), attempts: new Map(), jobs: null, jobsFor: undefined, running: false, loading: null,
    waitUntil: 0, requests: 0, startedAt: null, lastCollectedAt: null, lastError: null, saveFailed: false, saving: null
  });
}

/**
 * Test hook: replace the copy with `datasets` (key -> our normalized data, or null for "none")
 * and keep the collector from starting, so no test reaches the network through it.
 */
export function _setL2BeatDataForTests(datasets = {}, { at = Date.now() } = {}) {
  _resetL2BeatDataForTests();
  for (const [key, data] of Object.entries(datasets)) state.slots.set(key, data == null ? { at, none: true, data: null } : { at, fullAt: at, data });
}

/**
 * Test hook: an empty copy and a collector that runs only when `collectNext()` is called.
 * Nothing is written to disk unless a directory is given.
 */
export function _resetL2BeatDataForTests({ dir = null } = {}) {
  reset();
  state.frozen = true;
  state.loading = Promise.resolve();
  state.dir = dir;
}

/** Test hooks: read the copy on disk, and wait until every write to it has finished. */
export const _loadSavedForTests = () => loadSaved();
export const _savedForTests = () => state.saving;

/** Test hook: the kept slot of a dataset. */
export const _slotForTests = key => state.slots.get(key);
