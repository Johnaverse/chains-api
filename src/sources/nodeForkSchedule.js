import { jsonRpcCall } from '../../rpcUtil.js';
import { NODE_FORK_SCHEDULE_REFRESH_MS, NODE_FORK_SCHEDULE_RETRY_MS, NODE_FORK_SCHEDULE_MAX_URLS, NODE_FORK_SCHEDULE_MAX_AHEAD_MS, NODE_FORK_SCHEDULE_MIN_TIME, RPC_CHECK_TIMEOUT_MS } from '../../config.js';

/**
 * Each chain's fork schedule as its own nodes are configured with it: `eth_config` (EIP-7910),
 * asked of an RPC the chain refresher found working.
 *
 * Announcements are written by people and read by a model; a node's config is what activates.
 * BSC Chapel's Jenner was scheduled for 2026-10-29 02:30 UTC — fork id 0xe660a57e, every node
 * ready — while no feed had placed it on the chain. The node answers `current`, `next` and
 * `last`, each with its activation time and fork id (EIP-2124), but no fork name: a schedule
 * names its fork only by joining a named one at the same instant (src/domain/forks.js).
 *
 * Many public RPCs refuse the method (gateways, rate-limited demo keys), so up to
 * NODE_FORK_SCHEDULE_MAX_URLS working endpoints are tried, and a chain where none answers waits
 * NODE_FORK_SCHEDULE_RETRY_MS. An answer for another chain id is a misconfigured or
 * misattributed endpoint, never this chain's schedule.
 *
 * Arbitrum chains (Nitro) answer `eth_config` with every fork at genesis: an ArbOS upgrade is
 * not in the chain config but scheduled on chain, by the chain owner, in ArbOS state. Their
 * answer lists the ArbOS precompiles, and ArbOwnerPublic.getScheduledUpgrade() returns the
 * version and the time it activates; ArbSys.arbOSVersion() the version running. Nitro releases
 * without `eth_config` are asked at the protocol's fixed precompile addresses, an answer taken
 * only from an endpoint whose eth_chainId is this chain's.
 */


// chainId -> { checkedAt, url, current, next, last } or { checkedAt, unsupported: true }
let schedules = new Map();
let inFlight = new Set();
let version = 0;

export function _setNodeForkScheduleForTests(chainId, entry) {
  schedules.set(chainId, entry);
  version += 1;
}

export function _resetNodeForkSchedulesForTests() {
  schedules = new Map();
  inFlight = new Set();
  version = 0;
}

/** One `current` / `next` / `last` entry, or null when the node has none or it is not this chain's. */
function forkOf(entry, chainId) {
  if (!entry || typeof entry !== 'object') return null;
  const time = Number(entry.activationTime);
  const id = typeof entry.chainId === 'string' ? Number.parseInt(entry.chainId, 16) : Number(entry.chainId);
  // A time a Date cannot hold (past ±8.64e15 ms) would throw in toISOString on every /forks read.
  if (!Number.isSafeInteger(time) || time < 0 || time * 1000 > 8.64e15 || id !== chainId) return null;
  return { activationTime: time, forkId: typeof entry.forkId === 'string' ? entry.forkId.toLowerCase() : null };
}

/** The schedule in an `eth_config` result, or null when it is not one for this chain. */
export function parseEthConfig(result, chainId) {
  if (!result || typeof result !== 'object') return null;
  const current = forkOf(result.current, chainId);
  if (!current) return null;
  return { current, next: forkOf(result.next, chainId), last: forkOf(result.last, chainId) };
}

// Fixed by the Nitro protocol, for nodes that predate eth_config: ArbOwnerPublic and ArbSys.
const ARB_OWNER_PUBLIC = '0x000000000000000000000000000000000000006b';
const ARB_SYS = '0x0000000000000000000000000000000000000064';
// getScheduledUpgrade() returns (uint64 arbosVersion, uint64 scheduledForTimestamp).
const GET_SCHEDULED_UPGRADE = '0x81ef944c';
// arbOSVersion() returns 55 + the ArbOS version (Nitro started at 56 = ArbOS 1).
const ARBOS_VERSION = '0x051038f2';
const ARBOS_VERSION_OFFSET = 55;

const ADDRESS = /^0x[0-9a-f]{40}$/i;

/** The ArbOS precompiles an `eth_config` answer lists, or null for a chain that is not Arbitrum. */
export function arbosPrecompiles(result) {
  const listed = result?.current?.precompiles;
  if (!listed || typeof listed !== 'object' || !ADDRESS.test(listed.ArbOwnerPublic ?? '')) return null;
  return { owner: listed.ArbOwnerPublic.toLowerCase(), sys: ADDRESS.test(listed.ArbSys ?? '') ? listed.ArbSys.toLowerCase() : ARB_SYS };
}

/** Decodes the uint256 words of an eth_call result, or null when it is not `count` of them. */
function words(hex, count) {
  if (typeof hex !== 'string' || !/^0x[0-9a-f]*$/i.test(hex) || hex.length < 2 + 64 * count) return null;
  return Array.from({ length: count }, (_, i) => Number(BigInt(`0x${hex.slice(2 + 64 * i, 66 + 64 * i)}`)));
}

/** The ArbOS state an endpoint reports: the version running and the upgrade scheduled, if any. */
export function parseArbos(scheduled, running) {
  const upgrade = words(scheduled, 2);
  if (!upgrade) return null;
  const [version, time] = upgrade;
  const current = words(running, 1)?.[0];
  return {
    version: Number.isSafeInteger(current) && current > ARBOS_VERSION_OFFSET ? current - ARBOS_VERSION_OFFSET : null,
    // (0, 0) when nothing is scheduled; a time a Date cannot hold is not one.
    upgrade: version > 0 && Number.isSafeInteger(time) && time > 0 && time * 1000 <= 8.64e15 ? { version, activationTime: time } : null
  };
}

async function readArbos(url, { owner, sys }) {
  const call = (to, data) => jsonRpcCall(url, 'eth_call', { params: [{ to, data }, 'latest'], timeoutMs: RPC_CHECK_TIMEOUT_MS });
  const scheduled = await call(owner, GET_SCHEDULED_UPGRADE);
  if (!words(scheduled, 2)) return null;
  return parseArbos(scheduled, await call(sys, ARBOS_VERSION).catch(() => null));
}

// Upgrades kept per chain: its ArbOS history as the node schedule saw it.
const ARBOS_HISTORY = 10;

/**
 * The ArbOS upgrades to keep, each `{ version, activationTime, since }`. Nitro stops returning
 * an upgrade once the chain runs its version, so every upgrade read is kept as the chain's
 * history; one still ahead of the running version is dropped only when a read with the running
 * version known no longer returns it (unscheduled, or replaced by a new time).
 */
function mergeArbos(known, read, now) {
  if (!read) return known ?? null;
  // The running version never goes back: a lower one is an endpoint behind the chain's tip,
  // whose view says nothing about what was scheduled or run since.
  if (read.version != null && known?.version != null && read.version < known.version) return known;
  const running = read.version ?? known?.version ?? null;
  const upgrades = (known?.upgrades ?? []).filter((u) => {
    if (read.upgrade && u.version === read.upgrade.version && u.activationTime === read.upgrade.activationTime) return true;
    // Not yet run and not what the node now schedules: gone, when the read says what runs. One
    // a read has seen run stays.
    return read.version == null || u.completedAt != null || u.version <= read.version;
  });
  if (read.upgrade && !upgrades.some((u) => u.version === read.upgrade.version && u.activationTime === read.upgrade.activationTime)) {
    upgrades.push({ ...read.upgrade, since: now });
  }
  // When a read first showed the chain running the version: the time of the completed claim.
  const done = upgrades.map((u) => (u.completedAt == null && read.version != null && read.version >= u.version ? { ...u, completedAt: now } : u));
  done.sort((x, y) => x.activationTime - y.activationTime);
  return { version: running, upgrades: done.slice(-ARBOS_HISTORY) };
}

/**
 * Re-read one chain's schedule when it is due. `urls`: endpoints the refresher just found
 * serving blocks. Fire-and-forget from the refresher; never throws.
 */
export async function refreshNodeForkSchedule(chainId, urls, { now = Date.now() } = {}) {
  const known = schedules.get(chainId);
  const wait = known?.unsupported ? NODE_FORK_SCHEDULE_RETRY_MS : NODE_FORK_SCHEDULE_REFRESH_MS;
  if ((known && now - known.checkedAt < wait) || inFlight.has(chainId) || !urls?.length) return known ?? null;
  inFlight.add(chainId);
  try {
    const tried = urls.slice(0, NODE_FORK_SCHEDULE_MAX_URLS);
    for (const url of tried) {
      let result;
      let schedule = null;
      try {
        result = await jsonRpcCall(url, 'eth_config', { timeoutMs: RPC_CHECK_TIMEOUT_MS });
        schedule = parseEthConfig(result, chainId);
      } catch {
        continue;
      }
      if (!schedule) continue;
      const precompiles = arbosPrecompiles(result);
      const arbos = precompiles ? mergeArbos(known?.arbos, await readArbos(url, precompiles).catch(() => null), now) : null;
      return store(chainId, known, { url, ...schedule, arbos }, now);
    }
    // No eth_config: a Nitro release older than it still answers at the fixed precompiles.
    for (const url of tried) {
      const read = await readArbos(url, { owner: ARB_OWNER_PUBLIC, sys: ARB_SYS }).catch(() => null);
      if (!read) continue;
      const id = await jsonRpcCall(url, 'eth_chainId', { timeoutMs: RPC_CHECK_TIMEOUT_MS }).catch(() => null);
      if (typeof id !== 'string' || Number.parseInt(id, 16) !== chainId) continue;
      return store(chainId, known, { url, current: null, next: null, last: null, arbos: mergeArbos(known?.arbos, read, now) }, now);
    }
    // None answered: keep a schedule read before (an endpoint may have gone), retry later.
    schedules.set(chainId, known && !known.unsupported ? { ...known, checkedAt: now } : { checkedAt: now, unsupported: true });
    return schedules.get(chainId);
  } finally {
    inFlight.delete(chainId);
  }
}

function store(chainId, known, read, now) {
  const { url, current, next, last, arbos } = read;
  const changed = JSON.stringify([known?.current, known?.next, known?.last, known?.arbos?.version, known?.arbos?.upgrades])
    !== JSON.stringify([current, next, last, arbos?.version, arbos?.upgrades]);
  // Since when this exact next fork has been seen: when the schedule became known.
  const nextSince = known?.next?.forkId && known.next.forkId === next?.forkId ? known.nextSince : now;
  const entry = { checkedAt: now, url, current, next, last, nextSince, ...(arbos ? { arbos } : {}) };
  schedules.set(chainId, entry);
  if (changed) version += 1;
  return entry;
}

/** Changes whenever a schedule changes: part of the fork memo key. */
export function nodeForkScheduleVersion() {
  return version;
}

/**
 * Whether a fork time (unix seconds) is a real schedule: after the EVM's start, so not a fork
 * configured from genesis at a tiny timestamp ("active since 1970-01-04"), and not parked far
 * ahead as a placeholder (2030-01-01, 2050-01-01) by a client that has not scheduled it.
 */
export function isScheduleTime(seconds, now = Date.now()) {
  return seconds >= NODE_FORK_SCHEDULE_MIN_TIME && seconds * 1000 - now <= NODE_FORK_SCHEDULE_MAX_AHEAD_MS;
}

/**
 * Fork mentions, in src/sources/forkFeeds.js's shape (feed `node`), one per distinct fork in
 * every schedule read: the last one activated and the scheduled ones. `nameOf(chainId)` names
 * the chain in the title.
 */
export function nodeForkMentions({ now = Date.now(), nameOf = () => null, sourceOf = () => null } = {}) {
  const mentions = [];
  for (const [chainId, s] of schedules) {
    if (s.unsupported) continue;
    const seen = new Set();
    // Where the chain's client code defines these forks (forkSource.js): the name the node does
    // not give, and the rest of the chain's schedule in that configuration — its fork history.
    const sources = [];
    for (const [which, fork] of [['current', s.current], ['next', s.next], ['last', s.last]]) {
      if (!fork || seen.has(fork.activationTime)) continue;
      // Configured from genesis (0, or a tiny timestamp), or parked far ahead: not an event.
      if (!isScheduleTime(fork.activationTime, now)) continue;
      seen.add(fork.activationTime);
      const at = new Date(fork.activationTime * 1000).toISOString();
      const done = fork.activationTime * 1000 <= now;
      const source = sourceOf(chainId, fork.activationTime);
      if (source) sources.push(source);
      const chain = nameOf(chainId) ?? `chain ${chainId}`;
      // A scheduled fork is announced when the node schedule first showed it; one already
      // active, when it was read.
      const announcedAt = new Date(which === 'current' || done ? s.checkedAt : (s.nextSince ?? s.checkedAt)).toISOString();
      mentions.push({
        // No URL to de-duplicate by: the chain, fork id and instant are the event.
        id: `node:${chainId}:${fork.forkId ?? 'unknown'}:${fork.activationTime}`,
        feed: 'node',
        title: `${chain}: ${done ? 'fork active since' : 'fork scheduled for'} ${at} (fork id ${fork.forkId ?? 'unknown'}, eth_config)`,
        url: null,
        publishedAt: announcedAt,
        updatedAt: new Date(s.checkedAt).toISOString(),
        status: null,
        chains: [{ chainId }],
        statusPage: { id: 'node:eth_config', name: 'Node fork schedule (eth_config)', kind: 'node' },
        weight: null,
        enrichment: {
          class: 'planned_hard_fork',
          createdAt: announcedAt,
          affectedChains: [],
          chains: [chainId],
          fork: {
            name: source?.name ?? null,
            network: null,
            activationAt: at,
            activationBlock: null,
            state: done ? 'completed' : 'scheduled',
            forkId: fork.forkId
          }
        }
      });
    }
    mentions.push(...sourceMentions(chainId, sources, { now, chain: nameOf(chainId) ?? `chain ${chainId}` }));
    for (const upgrade of s.arbos?.upgrades ?? []) {
      const arbos = arbosMention(chainId, s, upgrade, { now, chain: nameOf(chainId) ?? `chain ${chainId}` });
      if (arbos) mentions.push(arbos);
    }
  }
  return mentions;
}

/**
 * The ArbOS upgrade the chain scheduled on chain, named by its version: activated once the
 * chain runs that version, scheduled until then (a passed time with the old version still
 * running is a chain that has not yet made the block).
 */
function arbosMention(chainId, s, upgrade, { now, chain }) {
  if (!isScheduleTime(upgrade.activationTime, now)) return null;
  const at = new Date(upgrade.activationTime * 1000).toISOString();
  const done = s.arbos.version != null && s.arbos.version >= upgrade.version;
  const name = `ArbOS ${upgrade.version}`;
  const announcedAt = new Date(upgrade.since ?? s.checkedAt).toISOString();
  // The claim's time for "newest wins" (observedAtOf): when the node last changed what it says
  // about this upgrade — first scheduled, then first seen run.
  const observedAt = new Date(done && upgrade.completedAt != null ? upgrade.completedAt : upgrade.since ?? s.checkedAt).toISOString();
  return {
    id: `node:${chainId}:arbos-${upgrade.version}:${upgrade.activationTime}`,
    feed: 'node',
    title: `${chain}: ${name} ${done ? 'active since' : 'scheduled for'} ${at} (ArbOwnerPublic.getScheduledUpgrade)`,
    url: null,
    publishedAt: announcedAt,
    updatedAt: new Date(s.checkedAt).toISOString(),
    status: null,
    chains: [{ chainId }],
    statusPage: { id: 'node:arbos', name: 'ArbOS scheduled upgrade (ArbOwnerPublic)', kind: 'node' },
    weight: null,
    enrichment: {
      class: 'planned_hard_fork',
      createdAt: announcedAt,
      observedAt,
      affectedChains: [],
      chains: [chainId],
      fork: { name, network: null, activationAt: at, activationBlock: null, state: done ? 'completed' : 'scheduled' }
    }
  };
}

/**
 * The chain's schedule as its client code states it, one dated (or height-only) mention per
 * fork, de-duplicated across the files the node's forks were found in. Feed `source`; placed on
 * the chain by `chainIds`, so a fork the feeds no longer hold (Tempo's T8–T10, Ethereum's BPO2)
 * is still in the chain's history.
 */
function sourceMentions(chainId, sources, { now, chain }) {
  const out = [];
  const seen = new Set();
  for (const source of sources) {
    for (const f of source.forks ?? []) {
      const key = `${f.name.toLowerCase()}|${f.activationTime ?? ''}|${f.activationBlock ?? ''}`;
      if (seen.has(key)) continue;
      seen.add(key);
      // A placeholder in the code (a fork parked at 2050-01-01, or set from genesis at a tiny
      // timestamp) is no more a schedule than in the node's answer; a height-only entry is kept
      // for the explorer to date.
      if (f.activationTime && !isScheduleTime(f.activationTime, now)) continue;
      const at = f.activationTime ? new Date(f.activationTime * 1000).toISOString() : null;
      // A height-only fork's state is unknown here: whether the chain reached the height is the
      // explorer's to say (resolveForkActivation), never assumed done.
      const state = at ? (Date.parse(at) <= now ? 'completed' : 'scheduled') : null;
      // Claimed when the feed read the code, not when the node was last asked.
      const readAt = new Date(source.readAt ?? source.askedAt ?? now).toISOString();
      out.push({
        id: `source:${chainId}:${source.repo ?? 'unknown'}:${key}`,
        feed: 'source',
        title: `${chain}: ${f.name} ${at ? `at ${at}` : `at block ${f.activationBlock}`} (${source.repo ?? 'client code'}${source.path ? ` ${source.path}` : ''})`,
        url: source.url ?? null,
        publishedAt: readAt,
        updatedAt: readAt,
        status: null,
        chains: [{ chainId }],
        statusPage: { id: `source:${source.repo ?? 'unknown'}`, name: source.repo ?? 'Client code', kind: 'source' },
        weight: null,
        enrichment: {
          class: 'planned_hard_fork',
          createdAt: readAt,
          affectedChains: [],
          chains: [chainId],
          fork: {
            name: f.name,
            network: null,
            activationAt: at,
            activationBlock: at ? null : f.activationBlock,
            state,
            chainIds: [chainId]
          }
        }
      });
    }
  }
  return out;
}

/** Every chain-and-time pair the schedules read so far report: what forkSource.js is asked. */
export function nodeForkPairs() {
  const pairs = [];
  for (const [chainId, s] of schedules) {
    if (s.unsupported) continue;
    for (const fork of [s.current, s.next, s.last]) {
      if (fork?.activationTime > 0 && isScheduleTime(fork.activationTime)) pairs.push({ chainId, time: fork.activationTime });
    }
  }
  return pairs;
}

/** Every schedule read, for /forks' `feeds` summary and the review of disagreements. */
export function getNodeForkSchedules() {
  return schedules;
}
