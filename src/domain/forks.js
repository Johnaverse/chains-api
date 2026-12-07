import { mentionsTestNetwork, isTestNetworkWord, isKindWord } from './networkWords.js';
import { isGenericForkWord } from './forkWords.js';
import { canonicalForkId } from './forkNames.js';

/**
 * Forks as first-class entities, assembled from the events that mention them.
 *
 * A fork is not an event. It is a thing many events talk about: the network announces it, then
 * each provider posts its own maintenance window to be ready for it, then someone reports what
 * broke afterwards. Grouping those under one identity is the whole point — measured on the live
 * feed, 134 upgrade events collapsed to 123 groups under the existing per-provider key, i.e.
 * essentially no cross-provider joining at all.
 *
 * Why the join is by fork IDENTITY and not by chain plus time: that was checked against the
 * feed and it does not work. Of the 7 cases where two providers announced work on the same
 * chain in the same week, NONE were the same upgrade — Chainstack's "Internal platform upgrades
 * / London" touches dozens of chains and coincides with everything. Proximity grouping would
 * have merged unrelated work and looked convincing doing it. The fork name does join correctly:
 * "Protocol 28" links three events across QuickNode and Stellar's own status page.
 *
 * Two things make this harder than a group-by:
 *
 *   TIMING IS OFTEN A HEIGHT, NOT A TIME. The observed Aleo fork activates "at block height
 *   18,813,000, predicted to occur around August 18". The height is the fact; the date is the
 *   provider's guess. So an activation carries its EVIDENCE, and a time derived from a height
 *   is never presented as though someone announced it.
 *
 *   SCHEDULES MOVE. Forks slip, get re-dated, and are occasionally called off. Each of those
 *   arrives as another event about the same fork, so the group resolves to the best current
 *   answer rather than the first one seen.
 */

/**
 * How well the activation time is known, strongest first. Mirrors the ACTIVATION_EVIDENCE idea
 * already used for maintenance windows: a consumer must be able to tell "the network said 03:00"
 * from "we multiplied a block gap by an average".
 */
export const FORK_ACTIVATION_EVIDENCE = ['stated', 'observed', 'estimated'];

// Ceiling on explorer round trips for one buildForks call, and on candidate chains per fork.
// The client paces requests process-wide, so these bound worst-case latency for the caller and
// protect the shared rate budget rather than being about correctness.
const DEFAULT_MAX_TIP_LOOKUPS = 8;
const MAX_TIP_CHAINS_PER_FORK = 2;

/** Where a fork sits relative to now. */
export const FORK_PHASE = Object.freeze({
  UPCOMING: 'upcoming',
  PAST: 'past',
  CANCELLED: 'cancelled',
  // Marked as a fork, but nothing yet says when. Deliberately distinct from `upcoming`: the
  // calendar shows only forks whose timing is known, and conflating the two would put undated
  // forks on a date.
  UNSCHEDULED: 'unscheduled'
});

/**
 * The `enrichment.fork` object every feed service emits, validated into the one shape this
 * module groups. Shared by the fork feeds and the live-incident feed so get_forks and
 * get_chain_upgrades read the same event the same way.
 */
export function slimFork(fork) {
  if (!fork || typeof fork !== 'object') return null;
  const { name, network, activationAt, activationBlock, state, chainIds } = fork;
  // The chains chains-client-feed's model chose for a release's fork (memberChainIds); only
  // when it chose some.
  const chosen = Array.isArray(chainIds) ? [...new Set(chainIds.filter(Number.isSafeInteger))] : [];
  return {
    ...(chosen.length ? { chainIds: chosen } : {}),
    name: typeof name === 'string' && name.trim() ? name.trim() : null,
    network: typeof network === 'string' && network.trim() ? network.trim() : null,
    // ISO only: V8's Date.parse reads prose too — "Oct 6" parses as a date in 2001.
    activationAt: typeof activationAt === 'string' && /^\d{4}-\d{2}-\d{2}/.test(activationAt) && Number.isFinite(Date.parse(activationAt)) ? activationAt : null,
    activationBlock: Number.isSafeInteger(activationBlock) ? activationBlock : null,
    state: typeof state === 'string' ? state : null
  };
}

/**
 * Every fork object one feed item carries. chains-news sends `enrichment.forks` (same entry
 * shape) when one post names two or more activations; that array INCLUDES the primary entry
 * `enrichment.fork` also holds, and may come with `fork: null`. So: `forks` when present, else
 * `[fork]` — never both, which would count the primary twice. Each entry is its own mention.
 */
export function forksOf(enrichment) {
  if (!enrichment || typeof enrichment !== 'object') return [];
  const raw = Array.isArray(enrichment.forks) && enrichment.forks.length ? enrichment.forks : [enrichment.fork];
  const seen = new Set();
  const out = [];
  for (const f of raw) {
    const slim = slimFork(f);
    if (!slim) continue;
    const id = JSON.stringify(slim);
    if (seen.has(id)) continue;
    seen.add(id);
    out.push(slim);
  }
  return out;
}

/**
 * Classes that by themselves mark a fork. Everything else (`planned_software_update`,
 * `urgent_software_fix`, ...) can still carry `enrichment.fork` — a provider window that
 * PREPARES for a fork is classed as the provider's software update and carries the fork so it
 * groups with the network's announcement — but on its own it is evidence of an upgrade, not
 * of a fork. `hard_fork` is the previous taxonomy's name, still present in archived events.
 */
export const FORK_CLASSES = new Set(['planned_hard_fork', 'hard_fork']);

/** What a fork entry is: a consensus fork / network upgrade, or an ordinary software update. */
export const FORK_KIND = Object.freeze({ FORK: 'fork', UPGRADE: 'upgrade' });

// "v29.0.1", "1.58", "testnet-v4.9.1": a release number, not a codename.
const VERSION_NAME = /\bv?\d+\.\d+/i;

/**
 * Whether a group of mentions is a fork, or an ordinary software update that happened to be
 * marked. Measured on the live feed, 7 of 9 "forks" were client releases and RPC patches
 * (Nanoreth, a v29.0.1 patch named "Protocol 29", a Celestia server setup, a Sui testnet
 * client bump), so the class is the first test — but not the only one, because the Stellar
 * "Protocol 28" activation reaches the feed mostly as provider windows classed as software
 * updates. The rule, in order:
 *
 *   1. any member classed as a hard fork                                       -> fork
 *   2. no member has a class at all (older payloads; nothing to judge on)      -> fork
 *   3. an activation HEIGHT (software updates do not activate at a block)      -> fork
 *   4. a real name (not generic, not a version number) AND a stated activation -> fork
 *   5. otherwise                                                               -> upgrade
 */
export function forkKind(members, activation) {
  const classes = members.map(m => m.event?.enrichment?.class).filter(c => typeof c === 'string' && c);
  if (classes.some(c => FORK_CLASSES.has(c))) return FORK_KIND.FORK;
  if (!classes.length) return FORK_KIND.FORK;
  if (members.some(m => Number.isSafeInteger(m.fork.activationBlock) && m.fork.activationBlock > 0)) return FORK_KIND.FORK;
  const named = members.some(m => forkIdentity(m.fork.name) && !VERSION_NAME.test(m.fork.name));
  if (named && activation?.evidence === 'stated') return FORK_KIND.FORK;
  return FORK_KIND.UPGRADE;
}

/** A date with no time of day ("2026-09-16"): the day is known, the instant is not. */
export function isDateOnly(activationAt) {
  return typeof activationAt === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(activationAt.trim());
}

// How far before its own announcement a stated activation may lie and still be believed.
// The classifier fills in a year the text did not give: Solana's Alpenglow, announced in 2026,
// came back as 2024-10-21. A notice describing an activation months in its own past is
// almost always that, not news.
const MAX_STATED_BEFORE_ANNOUNCEMENT_MS = 30 * 24 * 60 * 60 * 1000;

/**
 * The fork as one mention states it, minus a stated time that cannot be right: more than
 * MAX_STATED_BEFORE_ANNOUNCEMENT_MS before the mention was published. A `completed` fork is
 * exempt — a retrospective legitimately dates an activation long past. The height, name and
 * state survive; only the implausible time is dropped (the mention becomes undated rather
 * than acquiring a guessed year).
 */
export function plausibleFork(fork, announcedMs) {
  if (!fork?.activationAt || fork.state === 'completed' || !Number.isFinite(announcedMs)) return fork;
  const at = Date.parse(fork.activationAt);
  if (!Number.isFinite(at) || at >= announcedMs - MAX_STATED_BEFORE_ANNOUNCEMENT_MS) return fork;
  return { ...fork, activationAt: null, implausibleActivationAt: fork.activationAt };
}

/**
 * The grouping identity of a fork.
 *
 * Prefers the codename because that is what actually travels between providers. Falls back to
 * chain + activation height, which is what the Aleo case gives — marked as a fork, never named,
 * but pinned to height 18,813,000, and any other provider describing that upgrade will cite the
 * same height.
 *
 * @returns {string|null} null when the event carries no fork identity at all
 */
export function forkKey(fork, scope) {
  const group = forkGroup(fork, scope);
  return group ? group.key : null;
}

/** forkKey, with the parts kept apart so groups can be compared across scopes. */
function forkGroup(fork, scope) {
  if (!fork || !scope) return null;
  const name = forkIdentity(fork.name);
  if (name) return { key: `name:${name}@${scope}`, kind: 'name', ident: name };
  if (Number.isSafeInteger(fork.activationBlock) && fork.activationBlock > 0) {
    return { key: `block:${scope}:${fork.activationBlock}`, kind: 'block', ident: String(fork.activationBlock) };
  }
  // Marked, unnamed, no height — but a stated instant. Alchemy's "Ethereum Sepolia Hard Fork
  // Upgrade" gives only "October 6, 2026 at 13:53:36 UTC", and dropping it left the Sepolia
  // fork out entirely. Notices a few hours apart are clustered afterwards (clusterUnnamed),
  // because each provider states its own window start, not the activation second.
  const at = Date.parse(fork.activationAt ?? '');
  if (Number.isFinite(at)) {
    const iso = new Date(at).toISOString();
    return { key: `at:${scope}:${iso}`, kind: 'at', ident: iso };
  }
  return null;
}

/**
 * The fork's name as a grouping identity: normalized, and without the generic words sources
 * append — the EF says "Glamsterdam", CoinDesk "the Glamsterdam upgrade", a provider
 * "Glamsterdam hard fork". Digits are kept ("Protocol 28" ≠ "Protocol 29").
 */
export function forkIdentity(name) {
  const cleaned = normalizeForkName(name);
  if (!cleaned) return null;
  const words = cleaned.split(' ');
  // A name made only of generic words — "Network Upgrade", "Hard Fork", "Mandatory Release" —
  // identifies nothing: two unrelated notices on one network would merge under it. Such a
  // fork is treated as unnamed and grouped by height or time instead. Which words are generic
  // is learned, not listed (genericInName).
  if (words.every(genericInName)) return null;
  // Generic words around the name go; the one before a number stays, as its label ("the
  // Protocol 28 upgrade" is "Protocol 28" — ≠ "Protocol 29", and not "28").
  let end = words.length;
  while (genericInName(words[end - 1])) end--;
  let start = 0;
  while (genericInName(words[start]) && words.slice(start + 1, end).some(w => !/^\d+$/.test(w))) start++;
  return words.slice(start, end).join(' ');
}

// Generic in a fork's name: a word the feeds drop from fork names, or one the registry uses only
// to say what kind of network a name is ("Protocol", "Network") — neither says which fork.
function genericInName(w) {
  return isGenericForkWord(w) || (isKindWord(w) && !isTestNetworkWord(w));
}

/**
 * The networks one event is about, as grouping scopes.
 *
 * A fork is scoped to a NETWORK, not to a codename, because the same upgrade reaches each
 * network on its own schedule. Live proof: Stellar's Protocol 28 activates on Testnet on Aug 27
 * and on Mainnet on Sep 16, while QuickNode runs one infrastructure window on Aug 20 covering
 * both. Keying on the codename alone collapsed all three into a single fork with a single date —
 * which would have been wrong for at least one network, and silently.
 *
 * `affectedChains` is the best source available: the classifier is explicitly instructed to keep
 * the qualifier the text uses ("Stellar Mainnet", not "Stellar"), and it works for non-EVM
 * networks that have no chainId at all — which is 171 of the live events, and every Stellar one.
 * chainId is the fallback where the name was not extracted.
 */
export function forkScopes(event) {
  return scopesOf(event).scopes;
}

function scopesOf(event) {
  const named = [...new Set((event?.enrichment?.affectedChains ?? [])
    .map(name => scopeName(name))
    .filter(Boolean))];
  // The network that forks, when the source said — which is not always what the post is ABOUT:
  // Arbitrum's "Update L1-Pricing Parameters for Ethereum Glamsterdam" is about Arbitrum One,
  // but the fork is Ethereum's, and scoping it by the post's chains invented an Arbitrum fork.
  // It narrows the affected networks rather than replacing them: QuickNode's "Stellar - Mainnet
  // & Testnet" window names Stellar Mainnet as the network and still belongs to the testnet
  // activation too, so the same network's test networks named alongside it are kept.
  const forkNetwork = scopeName(event?.enrichment?.fork?.network);
  if (forkNetwork) {
    const family = named.filter(n => sameNetworkFamily(n, forkNetwork));
    return { scopes: family.includes(forkNetwork) ? family : [forkNetwork], forkNetwork, named };
  }
  if (named.length) return { scopes: named, forkNetwork: null, named };
  // The chains chains-client-feed's model chose for the fork, when the item names no network:
  // ahead of the chains it declares, which for a client release are its repository's (geth's
  // mainnet release is chain 1's, never Sepolia's too), and never left unscoped, which would
  // fold it into the one same-named fork on another network.
  const chosen = (event?.enrichment?.fork?.chainIds ?? []).filter(id => Number.isFinite(id));
  if (chosen.length) return { scopes: [...new Set(chosen.map(id => `chain:${id}`))], forkNetwork: null, named };
  const chainIds = (event?.chains ?? []).map(c => c.chainId).filter(id => Number.isFinite(id));
  if (chainIds.length) return { scopes: [...new Set(chainIds.map(id => `chain:${id}`))], forkNetwork: null, named };
  // No network identity at all. Still groupable by codename, which is better than discarding
  // the fork — it just cannot be split per network.
  return { scopes: ['unscoped'], forkNetwork: null, named };
}

/**
 * The scopes under which a registry chain name can be found. The registry writes test networks
 * both bare ("Sepolia") and qualified ("Base Sepolia Testnet"), sources write "Ethereum Sepolia"
 * and "Base Sepolia", so a name is indexed with a trailing "testnet" dropped as well, and a
 * qualified scope is also looked up by its test-network tail alone.
 */
export function registryScopes(name) {
  const scope = scopeName(name);
  if (!scope) return [];
  const bare = scope.replace(/ testnet$/, '');
  return [...new Set([scope, bare])];
}

export function scopeLookups(scope) {
  if (typeof scope !== 'string' || !scope) return [];
  const words = scope.split(' ');
  const tail = words.slice(1).join(' ');
  if (words.length < 2 || !mentionsTestNetwork(tail)) return [scope];
  // The whole name without its "testnet" before the tail: "Morph Hoodi Testnet" is the
  // registry's "Morph Hoodi" (2910), not Ethereum's Hoodi. Only while it still names a test
  // network — "Ethereum Testnet" never becomes "ethereum".
  // A bare test word alone is not it: "Hoodi Testnet" from Morph is no more Ethereum's "hoodi".
  const bare = scope.replace(/ testnet$/, '');
  const keep = bare !== scope && bare.includes(' ') && mentionsTestNetwork(bare);
  return [...new Set([scope, ...(keep ? [bare] : []), tail])];
}

/**
 * "stellar" and "stellar testnet" are one network family; "ethereum" and "ethereum classic" are
 * not, which is why the extension must be a test-network qualifier and not any longer name.
 */
function sameNetworkFamily(a, b) {
  if (a === b) return true;
  const [base, longer] = a.length < b.length ? [a, b] : [b, a];
  return longer.startsWith(`${base} `) && mentionsTestNetwork(longer.slice(base.length));
}

/**
 * A network name as a scope. "Mainnet" is dropped because sources disagree on writing it — the
 * EF says "Ethereum", a provider "Ethereum Mainnet" — and an unqualified name means mainnet;
 * every other qualifier stays, since Sepolia and mainnet activate on different dates.
 */
export function scopeName(name) {
  const cleaned = normalizeForkName(name);
  if (!cleaned) return null;
  return cleaned.replace(/ main ?net$/, '').trim() || cleaned;
}

/**
 * Fork names are written differently by every source ("Protocol 28", "protocol-28", "PROTOCOL
 * 28"), so the key is case- and punctuation-insensitive. Deliberately NOT stripping digits:
 * "Protocol 28" and "Protocol 29" are different forks.
 */
export function normalizeForkName(name) {
  if (typeof name !== 'string') return null;
  const cleaned = name.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  return cleaned || null;
}

/**
 * Resolve when a fork activates, and say how confidently.
 *
 * A stated time always wins. Otherwise a height can be turned into a time using the chain's own
 * tip and block rate — looked up for a height already reached, estimated for one still ahead.
 * The estimate is explicitly labelled because block rates drift: multiplying a two-million-block
 * gap by an average is an order-of-magnitude answer, not a schedule.
 *
 * @param {object} fork the enrichment's fork object
 * @param {object} [tip] {height, timestampMs, averageBlockSeconds} from a block explorer
 * @returns {{at: string|null, evidence: string|null, block: number|null}}
 */
export function resolveForkActivation(fork, tip = null) {
  const block = Number.isSafeInteger(fork?.activationBlock) && fork.activationBlock > 0 ? fork.activationBlock : null;

  const stated = typeof fork?.activationAt === 'string' ? Date.parse(fork.activationAt) : NaN;
  if (Number.isFinite(stated)) {
    // A date-only statement ("2026-09-16") names the day, not midnight UTC: `precision: 'day'`
    // keeps a consumer from counting down to 00:00:00 or calling it past at 00:01.
    return { at: new Date(stated).toISOString(), evidence: 'stated', block, precision: isDateOnly(fork.activationAt) ? 'day' : 'time' };
  }

  if (block === null || !tip || !Number.isFinite(tip.height) || !Number.isFinite(tip.timestampMs)) {
    return { at: null, evidence: null, block };
  }

  const rate = Number(tip.averageBlockSeconds);
  if (!Number.isFinite(rate) || rate <= 0) return { at: null, evidence: null, block };

  // Both directions use the same arithmetic; only the confidence differs. A height already
  // passed could be read exactly from the explorer, but deriving it from the tip keeps this
  // function pure — the caller supplies an exact timestamp as `stated` when it has one.
  const deltaSeconds = (block - tip.height) * rate;
  const at = new Date(tip.timestampMs + deltaSeconds * 1000).toISOString();
  return { at, evidence: block <= tip.height ? 'observed' : 'estimated', block, precision: 'time' };
}

/**
 * Where a fork stands right now.
 *
 * Cancellation cannot be inferred — a called-off fork looks exactly like one nobody mentioned
 * again, so it is only ever reported when a source said so. `completed` is past whether or
 * not anyone gave the date (dYdX v9.8.0 was reported done, never dated, and read as
 * unscheduled). A day-precision activation stays upcoming until that UTC day is over.
 */
const DAY_MS = 24 * 60 * 60 * 1000;

export function forkPhase({ activationAt, state, activationPrecision = null }, now = Date.now()) {
  if (state === 'cancelled') return FORK_PHASE.CANCELLED;
  if (state === 'completed') return FORK_PHASE.PAST;
  const t = Date.parse(activationAt ?? '');
  if (!Number.isFinite(t)) return FORK_PHASE.UNSCHEDULED;
  const end = activationPrecision === 'day' ? t + DAY_MS : t;
  return end > now ? FORK_PHASE.UPCOMING : FORK_PHASE.PAST;
}

/**
 * Undated forks that have, by the evidence, already happened.
 *
 * Forks on one network activate in order: one announced after another and already live means
 * the earlier one went first. An undated fork is past when a fork on the same network
 *   - is a consensus fork (not a software update or a provider's window) whose time was stated
 *     or observed, and is now behind us;
 *   - was first announced after this fork was — announced before it, it may simply come first
 *     (BSC's Lorentz before Maxwell);
 *   - went live after anything last mentioned this fork — one still being prepared keeps
 *     appearing in new client releases (Glamsterdam during 2026).
 * That makes Fusaka and Pectra on Ethereum past once Fulu has gone live, though no source ever
 * dated them here.
 *
 * A fork with a stated height is left alone: whether the chain has reached it needs its tip.
 * Inferred, never stated: the fork keeps no date, and `pastInferred` names the fork that went
 * live and when. Every other fork is returned unchanged.
 */
const PROVEN_EVIDENCE = new Set(['stated', 'observed']);
export function inferPastForks(forks, now = Date.now()) {
  const mentions = f => (f.events ?? []).map(e => Date.parse(e.publishedAt ?? '')).filter(Number.isFinite);
  const first = f => Math.min(Infinity, ...mentions(f));
  const last = f => Math.max(-Infinity, ...mentions(f));
  const networksOf = f => new Set([f.network, ...(f.networks ?? []), ...(f.networkAliases ?? [])].filter(Boolean));
  const live = forks
    .filter(f => f.phase === FORK_PHASE.PAST && f.kind !== FORK_KIND.UPGRADE
      && PROVEN_EVIDENCE.has(f.activationEvidence) && Date.parse(f.activationAt ?? '') <= now)
    .map(f => ({ f, at: Date.parse(f.activationAt), first: first(f), networks: networksOf(f), chains: new Set(f.chains ?? []) }));
  return forks.map(f => {
    if (f.phase !== FORK_PHASE.UNSCHEDULED || f.state === 'cancelled' || f.kind === FORK_KIND.UPGRADE) return f;
    if (f.activationBlock != null || !(f.chains ?? []).length) return f;
    const lastSeen = last(f);
    const firstSeen = first(f);
    if (!Number.isFinite(lastSeen)) return f;
    const nets = networksOf(f);
    const after = live
      .filter(y => y.f !== f && y.at > lastSeen && y.first > firstSeen
        && f.chains.some(c => y.chains.has(c)) && [...nets].some(n => y.networks.has(n)))
      .sort((a, b) => a.at - b.at)[0];
    if (!after) return f;
    return {
      ...f,
      phase: FORK_PHASE.PAST,
      pastInferred: { after: after.f.name ?? null, afterKey: after.f.key, at: after.f.activationAt }
    };
  });
}

/**
 * Pick the best activation across every event that mentions one fork.
 *
 * Strength first: a provider posts "coming soon" before the exact time, and a later vaguer note
 * must not overwrite a precise one. Then who said it — the network's own announcement over a
 * provider's window over a secondary outlet repeating a date — and recency within one rank.
 *
 * Rank alone would freeze a fork on its first official date, though: when a fork slips and the
 * network page is never edited, every newer provider window says the new day. So a NEWER claim
 * from a non-secondary source that moves the date by more than RESCHEDULE_MIN_MS is a
 * reschedule, and only claims made from then on are considered. The threshold is what keeps a
 * provider's window start (hours before the activation) from passing for one.
 */
const RESCHEDULE_MIN_MS = 24 * 60 * 60 * 1000;
const SECONDARY_RANK = 2;

export function bestActivation(candidates = []) {
  const usable = candidates.filter(c => c?.at && c.evidence);
  if (!usable.length) return null;
  const strength = Math.min(...usable.map(c => FORK_ACTIVATION_EVIDENCE.indexOf(c.evidence)));
  let pool = usable.filter(c => FORK_ACTIVATION_EVIDENCE.indexOf(c.evidence) === strength);
  const pick = (list) => [...list].sort((a, b) =>
    ((a.rank ?? 0) - (b.rank ?? 0)) || ((b.observedAt ?? 0) - (a.observedAt ?? 0)))[0];
  let best = pick(pool);
  for (;;) {
    const moved = pool.filter(c => (c.rank ?? 0) < SECONDARY_RANK
      && (c.observedAt ?? 0) > (best.observedAt ?? 0)
      && Math.abs(Date.parse(c.at) - Date.parse(best.at)) > RESCHEDULE_MIN_MS);
    if (!moved.length) return sharpen(best, pool);
    const since = Math.min(...moved.map(c => c.observedAt ?? 0));
    pool = pool.filter(c => (c.observedAt ?? 0) >= since);
    best = pick(pool);
  }
}

/**
 * A day-only winner gives way to a precise claim on that same UTC day: "2026-09-16" from the
 * network and "2026-09-16T17:00Z" from a provider are one statement at two resolutions.
 */
function sharpen(best, pool) {
  if (best.precision !== 'day') return best;
  const day = best.at.slice(0, 10);
  const precise = pool.filter(c => c.precision !== 'day' && c.at.slice(0, 10) === day
    && (c.rank ?? 0) < SECONDARY_RANK);
  if (!precise.length) return best;
  return [...precise].sort((a, b) => ((a.rank ?? 0) - (b.rank ?? 0)) || ((b.observedAt ?? 0) - (a.observedAt ?? 0)))[0];
}

/**
 * The strongest lifecycle statement made about a fork.
 *
 * `cancelled` outranks every statement made before it, and every later one that names no day or
 * only a day already known by then: a late echo of the called-off schedule must not resurrect
 * it. A later statement naming a new day is a reschedule — Glamsterdam on Hoodi was called off
 * for 26 October, then set for 15 December by the EF blog, the network's status page and every
 * client team, and stayed "cancelled" while it was eight days out. Otherwise the most recent
 * statement wins.
 *
 * Days are UTC days of the instant, and every dated statement counts toward which days were
 * known, with a state or without one. From the first statement naming a new day, the newest
 * explicit state wins (`scheduled` when none states one). `activationAt`, the activation the
 * fork is listed with, must itself be one of those new days: a reschedule whose date was not
 * taken (bestActivation keeps a primary source's date over secondary news) does not lift the
 * cancellation, or a fork would read "scheduled" on the date that was called off.
 */
export function bestState(statements = [], { activationAt } = {}) {
  const all = statements.filter(Boolean);
  const at = s => s.observedAt ?? 0;
  const newest = list => [...list].filter(s => s.state).sort((a, b) => at(b) - at(a))[0]?.state ?? null;
  const cancels = all.filter(s => s.state === 'cancelled');
  if (!cancels.length) return newest(all);
  const cancelledAt = Math.max(...cancels.map(at));
  const known = new Set(all.filter(s => at(s) <= cancelledAt).map(s => utcDay(s.activationAt)).filter(Boolean));
  const fresh = all.filter(s => at(s) > cancelledAt && s.state !== 'cancelled' && utcDay(s.activationAt) && !known.has(utcDay(s.activationAt)));
  if (!fresh.length) return 'cancelled';
  if (activationAt !== undefined && !fresh.some(s => utcDay(s.activationAt) === utcDay(activationAt))) return 'cancelled';
  const from = Math.min(...fresh.map(at));
  return newest(all.filter(s => at(s) >= from)) ?? 'scheduled';
}

/** The UTC day of an instant, whatever offset it was written with. */
function utcDay(value) {
  if (typeof value !== 'string') return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? new Date(ms).toISOString().slice(0, 10) : null;
}

/**
 * Lower is stronger: the network's own status page, a forum (where client teams and the
 * network post), and a primary outlet (the project's own blog) rank alike; a provider's window
 * is a provider's reading; secondary news is a report of someone else's announcement.
 */
export function sourceRank(event) {
  // A post from ANOTHER network about this fork is indirect, however official its own forum
  // or blog: Arbitrum's governance thread on Ethereum's Glamsterdam is Arbitrum's reading of
  // Ethereum's schedule, and must not tie Ethereum's own announcement or outrank a provider.
  const { forkNetwork, named } = scopesOf(event);
  if (forkNetwork && named.length && !named.some(n => sameNetworkFamily(n, forkNetwork))) return SECONDARY_RANK;
  const feed = event?.feed ?? 'status';
  if (feed === 'news') return event.weight === 'primary' ? 0 : SECONDARY_RANK;
  if (feed === 'status') return event.statusPage?.kind === 'rpc-provider' ? 1 : 0;
  // forum, and release: a client team's own release notes are the network's schedule.
  return 0;
}

/** An RPC provider's maintenance window (its status page), as opposed to the network's own. */
export function isProviderWindow(event) {
  return (event?.feed ?? 'status') === 'status' && event?.statusPage?.kind === 'rpc-provider';
}

// How far apart two unnamed notices of one activation may be. Providers state their own window
// start, typically an hour or a few before the activation second.
const UNNAMED_MATCH_MS = 6 * 60 * 60 * 1000;

/**
 * A member's activation height and stated instant, parsed once. The pairwise clustering below
 * used to re-parse every member's time on every comparison — about a second of CPU at 1,500
 * unnamed mentions.
 */
function memberAnchor(member) {
  if (!member.anchor) {
    const block = member.fork.activationBlock;
    member.anchor = {
      block: Number.isSafeInteger(block) && block > 0 ? block : null,
      time: Date.parse(member.fork.activationAt ?? '')
    };
  }
  return member.anchor;
}

function anchorsOf(members) {
  const blocks = new Set();
  const times = [];
  for (const m of members) {
    const { block, time } = memberAnchor(m);
    if (block !== null) blocks.add(block);
    if (Number.isFinite(time)) times.push(time);
  }
  return { blocks, times };
}

/** 0 = same height or same second, 1 = times within UNNAMED_MATCH_MS, null = unrelated. */
function anchorDistance(a, b) {
  for (const x of a.blocks) if (b.blocks.has(x)) return 0;
  let near = false;
  for (const x of a.times) {
    for (const y of b.times) {
      if (x === y) return 0;
      if (Math.abs(x - y) <= UNNAMED_MATCH_MS) near = true;
    }
  }
  return near ? 1 : null;
}

function mergeInto(groups, target, source) {
  target.members.push(...source.members);
  groups.delete(source.key);
  // A guess at the network yields to firmer placement, whichever merge joined them: a name
  // over a repository's pick, and a pick by a network the release named over one by kind with
  // none named. An unscoped Tempo "T13" mention guessed onto mainnet, folded into the T13 the
  // same release names for Moderato, must not list Moderato's activation under mainnet too.
  const firmest = Math.max(...target.members.filter(m => m.chainIds.length).map(placementStrength));
  for (const m of target.members) if (m.placedByRepository && placementStrength(m) < firmest) m.chainIds = [];
}

/** 2 placed by a name, 1 by its repository and a named network, 0 by its repository alone. */
function placementStrength(m) {
  if (!m.placedByRepository) return 2;
  return m.scope === 'unscoped' ? 0 : 1;
}

/** Groups indexed by `kind:ident`, the part of the key that is the same across scopes. */
function byIdentity(groups) {
  const index = new Map();
  for (const g of groups.values()) {
    const id = `${g.kind}:${g.ident}`;
    if (!index.has(id)) index.set(id, []);
    index.get(id).push(g);
  }
  return index;
}

/**
 * A mention scoped only by chainId (`chain:1`: no network name was extracted) is the same fork
 * as the name-scoped group whose chains include that id — otherwise Glamsterdam is listed once
 * as "ethereum" and once with no network. Merged only into a single unambiguous candidate.
 */
function mergeChainScopes(groups, chainIdsFor) {
  const index = byIdentity(groups);
  for (const group of [...groups.values()]) {
    if (!group.scope.startsWith('chain:')) continue;
    const chainId = Number(group.scope.slice('chain:'.length));
    const targets = (index.get(`${group.kind}:${group.ident}`) ?? []).filter(g => g !== group && groups.has(g.key)
      && g.scope !== 'unscoped' && !g.scope.startsWith('chain:')
      && (g.members.some(m => m.chainIds.includes(chainId)) || (chainIdsFor?.(g.scope) ?? []).includes(chainId)));
    if (targets.length === 1) mergeInto(groups, targets[0], group);
  }
}

/**
 * Two spellings of one network are one fork: Lagoon was listed under "op sepolia" and again
 * under "op sepolia testnet", and under "soneium minato" and "soneium testnet minato", each pair
 * the same chain and the same activation second. Name-scoped groups of one fork identity whose
 * networks resolve to the same single chain merge into the one with the most mentions. A name
 * resolving to several chains, or to none, says nothing about which spelling it is.
 */
function mergeSameChainNames(groups, chainIdsFor) {
  if (!chainIdsFor) return;
  const byChain = new Map();
  for (const group of [...groups.values()]) {
    // Named forks only: an unnamed notice keeps its own spelling, the one clusterUnnamed finds
    // its named fork under.
    if (group.kind !== 'name' || group.scope === 'unscoped' || group.scope.startsWith('chain:')) continue;
    const ids = chainIdsFor(group.scope) ?? [];
    if (ids.length !== 1) continue;
    // A mention placed on other chains says the spelling meant another network: "Hoodi" from a
    // release placed on Morph Hoodi (2910) is not Ethereum Hoodi, whatever the name resolves to.
    if (group.members.some(m => !m.placedByRepository && m.chainIds.length && !m.chainIds.includes(ids[0]))) continue;
    const id = `${group.kind}:${group.ident}:${ids[0]}`;
    if (!byChain.has(id)) byChain.set(id, []);
    byChain.get(id).push({ group, chainId: ids[0] });
  }
  for (const same of byChain.values()) {
    if (same.length < 2) continue;
    const [target, ...rest] = [...same].sort((a, b) => (b.group.members.length - a.group.members.length) || a.group.key.localeCompare(b.group.key));
    for (const entry of rest) if (sameSchedule(target, entry)) mergeInto(groups, target.group, entry.group);
  }
}

/**
 * Whether two spellings of one chain may merge without moving any chain's date. Either every
 * placement either names is that chain alone, or the activation each resolves to on its own —
 * by the same rules the entry's date is chosen with — is the one the merge resolves to (Lagoon
 * on OP Sepolia: the same second under both spellings, though OP's releases place it on three
 * testnets). Equal date histories are not enough: one spelling moving 10 → 15 December and the
 * other 15 → 10 would put the newest on chains that never announced it, and a "Hoodi" release
 * placed on Morph Hoodi too must not take Ethereum Hoodi's date.
 */
function sameSchedule(a, b) {
  const onlyThere = e => e.group.members.every(m => m.placedByRepository || !m.chainIds.length || (m.chainIds.length === 1 && m.chainIds[0] === e.chainId));
  if (onlyThere(a) && onlyThere(b)) return true;
  // Provider windows are left out, as buildForks leaves them out of the entry's date.
  const effective = all => {
    const members = all.filter(m => !isProviderWindow(m.event));
    const best = bestActivation(members.map(m => ({ ...resolveForkActivation(m.fork, null), rank: sourceRank(m.event), observedAt: m.observedAt })));
    return best ? `${best.at}|${best.block ?? ''}` : null;
  };
  const merged = effective([...a.group.members, ...b.group.members]);
  return merged !== null && effective(a.group.members) === merged && effective(b.group.members) === merged;
}

/**
 * A named mention with no network identity at all (`unscoped`) is the same fork as the one
 * group carrying that name under a network — "Glamsterdam" from an outlet that named no chain
 * otherwise stood as its own entry beside Ethereum's. Two or more candidates stay apart: the
 * name alone cannot say which network's activation it meant.
 */
function mergeUnscoped(groups) {
  const index = byIdentity(groups);
  for (const group of [...groups.values()]) {
    if (group.scope !== 'unscoped' || group.kind !== 'name') continue;
    const targets = (index.get(`name:${group.ident}`) ?? []).filter(g => g !== group && groups.has(g.key) && g.scope !== 'unscoped');
    if (targets.length === 1) mergeInto(groups, targets[0], group);
  }
}

/**
 * Unnamed groups (keyed by height or by instant) on one network that describe the same
 * activation become one: they share a height, or their times are within UNNAMED_MATCH_MS of
 * the cluster's ANCHOR — the earliest time it was seeded with. Anchoring rather than chaining:
 * single linkage strung notices 5h apart into one 30h "fork", while here every member is within
 * six hours of the same instant. Heights still join at any distance, since a shared height is
 * the activation itself. Each cluster then folds into the NAMED group on that network with the
 * same activation: Alchemy never names the Sepolia fork, the EF post names it Glamsterdam. A
 * fold needs one candidate — the exact match if there is one, else the only one in range; two
 * named forks stay apart.
 */
function clusterUnnamed(groups) {
  const earliest = (a) => (a.times.length ? Math.min(...a.times) : Infinity);
  // A node's schedule is one activation per fork id and second: never clustered by proximity,
  // or a chain's active fork and its successor hours later became one completed entity. They
  // are matched to named forks on their own (foldChainScopedIntoNamed).
  const unnamed = [...groups.values()]
    .filter(g => g.kind !== 'name' && !isNodeGroup(g))
    .map(g => ({ g, a: anchorsOf(g.members) }))
    .sort((x, y) => earliest(x.a) - earliest(y.a));

  const clustersByScope = new Map();
  for (const { g, a } of unnamed) {
    if (!clustersByScope.has(g.scope)) clustersByScope.set(g.scope, []);
    const clusters = clustersByScope.get(g.scope);
    const home = clusters.find(c => anchorDistance(c.anchor, a) !== null);
    if (home) {
      mergeInto(groups, home.g, g);
      for (const b of a.blocks) home.anchor.blocks.add(b);
      if (!home.anchor.times.length && a.times.length) home.anchor.times = [earliest(a)];
    } else {
      clusters.push({ g, anchor: { blocks: new Set(a.blocks), times: a.times.length ? [earliest(a)] : [] } });
    }
  }

  // Named anchors are taken once, before any fold: a fold must not depend on which unnamed
  // cluster happened to fold first.
  const namedByScope = new Map();
  // A group is found under every network spelling it absorbed (mergeSameChainNames), not only
  // the one it kept: an unnamed notice under "op sepolia" belongs to the Lagoon listed under
  // "op sepolia testnet".
  for (const g of groups.values()) {
    if (g.kind !== 'name') continue;
    const anchors = anchorsOf(g.members);
    const spellings = new Set([g.scope, ...g.members.map(m => m.scope).filter(s => s && s !== 'unscoped' && !s.startsWith('chain:'))]);
    for (const scope of spellings) {
      if (!namedByScope.has(scope)) namedByScope.set(scope, []);
      namedByScope.get(scope).push({ g, a: anchors });
    }
  }
  for (const [scope, clusters] of clustersByScope) {
    const named = namedByScope.get(scope) ?? [];
    if (!named.length) continue;
    for (const { g } of clusters) {
      const anchors = anchorsOf(g.members);
      const near = named.map(x => ({ g: x.g, d: anchorDistance(anchors, x.a) })).filter(x => x.d !== null);
      const exact = near.filter(x => x.d === 0);
      const targets = exact.length ? exact : near;
      if (targets.length === 1) mergeInto(groups, targets[0].g, g);
    }
  }
}

/**
 * Named groups on the same chains that activate at the same height or the same second are one
 * activation under several names or network spellings. Live: Hoodi's upgrade on 2026-10-26
 * 17:42:48 stood as five entries (Glamsterdam, Gloas and Amsterdam, each under "ethereum hoodi"
 * and "hoodi"), BSC Chapel's Jenner as two. A date-only claim never joins: two forks a network
 * schedules for the same day are not thereby one. Runs last, so `scopes` from collapseIdentical
 * are combined. The group with the most events keeps its name; the rest become aliases.
 */
function mergeSameActivation(groups) {
  const candidates = [];
  for (const g of groups.values()) {
    if (g.kind !== 'name') continue;
    const chains = [...new Set(g.members.flatMap(m => m.chainIds))].sort((a, b) => a - b);
    if (!chains.length) continue;
    const blocks = new Set();
    const times = new Set();
    for (const m of g.members) {
      const { block, time } = memberAnchor(m);
      if (block !== null) blocks.add(block);
      if (Number.isFinite(time) && !isDateOnly(m.fork.activationAt)) times.add(time);
    }
    if (blocks.size || times.size) candidates.push({ g, chains: chains.join(','), blocks, times });
  }
  // Largest first, so the best-attested group absorbs the others and keeps its name.
  candidates.sort((a, b) => b.g.members.length - a.g.members.length);
  const shares = (x, y) => [...x].some(v => y.has(v));
  for (const target of candidates) {
    if (!groups.has(target.g.key)) continue;
    for (const other of candidates) {
      if (other === target || !groups.has(other.g.key) || other.chains !== target.chains) continue;
      if (!shares(other.blocks, target.blocks) && !shares(other.times, target.times)) continue;
      target.g.scopes = [...new Set([...(target.g.scopes ?? [target.g.scope]), ...(other.g.scopes ?? [other.g.scope])])];
      mergeInto(groups, target.g, other.g);
    }
  }
}

/**
 * An unnamed fork known only by its chain — a node's eth_config schedule, which gives a time
 * and a fork id but no name — is the named fork placed on that chain at the same height or
 * second: BSC Chapel's nodes scheduling 0xe660a57e for 2026-10-29 02:30:00 UTC is Jenner, which
 * bnb-chain/bsc's release names for that instant. Scopes differ ("chain:97" against "bsc chapel
 * testnet"), so the same-scope fold above never met them. The exact match first, else the only
 * named fork on the chain within UNNAMED_MATCH_MS (Chiliz Spicy's nodes at 15:00 against a post
 * saying 16:00 — the node's time then wins as the newest claim); never two candidates, and a
 * day-only date never decides it. With none, it stays a fork of its own: dated, on its chain,
 * unnamed.
 */
// Any node evidence makes a group node-backed: a provider notice already joined to a node
// activation is still that one activation.
function isNodeGroup(g) {
  return g.members.some(m => m.event?.feed === 'node');
}

function foldChainScopedIntoNamed(groups) {
  // A provider's maintenance window is the provider's schedule, not the network's activation.
  const exactAnchors = (members) => {
    const anchors = { blocks: new Set(), times: [] };
    for (const m of members) {
      if (isProviderWindow(m.event)) continue;
      const { block, time } = memberAnchor(m);
      if (block !== null) anchors.blocks.add(block);
      if (Number.isFinite(time) && !isDateOnly(m.fork.activationAt)) anchors.times.push(time);
    }
    return anchors;
  };
  // The activation a named fork resolves to now: a node report matching a superseded claim
  // (02:30, since moved to 03:30) must not move the fork back on its other chains. A day-only
  // winner is no instant to match ("2026-10-29" is not midnight).
  const winning = (g) => {
    const best = bestActivation(g.members.map(m => ({ ...resolveForkActivation(m.fork, null), rank: sourceRank(m.event), observedAt: m.observedAt })));
    return best?.at && best.precision !== 'day' ? Date.parse(best.at) : null;
  };
  const named = [...groups.values()].filter(g => g.kind === 'name').map(g => ({ g, a: exactAnchors(g.members), at: winning(g) }));
  // Unnamed groups known by a chain: scoped to it, or node-backed under a network name (a
  // provider notice naming BSC Chapel that already took chain 97's node report) — by the chain
  // the node members report, since clusterUnnamed leaves node-backed groups to this fold.
  const chainOf = (g) => {
    if (g.scope.startsWith('chain:')) return Number(g.scope.slice('chain:'.length));
    if (!isNodeGroup(g)) return null;
    const ids = new Set(g.members.filter(m => m.event?.feed === 'node').flatMap(m => m.chainIds));
    return ids.size === 1 ? [...ids][0] : null;
  };
  const pending = [...groups.values()].filter(g => g.kind !== 'name')
    .map(g => ({ g, chainId: chainOf(g), anchors: exactAnchors(g.members) }))
    .filter(p => p.chainId !== null);
  // A named fork is one activation per chain: once a node activation joined it there, another
  // (the chain's previous fork, hours earlier) does not.
  const taken = new Set();
  // Moving a fork's time is only for one placed on this chain alone: an announcement giving
  // chains 1 and 97 the same instant must not move chain 1's because chain 97's nodes differ.
  const onlyHere = (g, chainId) => g.members.every(m => m.chainIds.every(id => id === chainId));
  const candidatesOf = (p, exactPass) => named.filter(x => groups.has(x.g.key) && !taken.has(`${x.g.key}@${p.chainId}`)
    && x.g.members.some(m => m.chainIds.includes(p.chainId)))
    .map(x => ({ g: x.g, at: x.at, d: anchorDistance(p.anchors, x.a) }))
    // On a fork other chains share, only its current activation is matched: anything else
    // would move theirs too.
    .filter(x => (onlyHere(x.g, p.chainId) ? (exactPass ? x.d === 0 : x.d === 1)
      : exactPass && x.at !== null && p.anchors.times.includes(x.at)));
  // Exact matches first, so a near one never takes the fork an exact one names.
  for (const exactPass of [true, false]) {
    const live = pending.filter(p => groups.has(p.g.key));
    const claims = live.map(p => ({ p, targets: candidatesOf(p, exactPass) }));
    // Near, a fork two of a chain's node activations could both be (the active fork at 00:30
    // and its successor at 02:30, Jenner announced for 03:30) is neither's: proximity cannot say.
    const claimants = new Map();
    for (const { p, targets } of claims) {
      for (const t of targets) claimants.set(`${t.g.key}@${p.chainId}`, (claimants.get(`${t.g.key}@${p.chainId}`) ?? 0) + 1);
    }
    for (const { p, targets } of claims) {
      if (targets.length !== 1 || !groups.has(p.g.key)) continue;
      const slot = `${targets[0].g.key}@${p.chainId}`;
      if (taken.has(slot) || (!exactPass && claimants.get(slot) > 1)) continue;
      taken.add(slot);
      mergeInto(groups, targets[0].g, p.g);
    }
  }
}

/**
 * A fork whose network resolved to no chain ("Hoodi Testnet" — whose? Ethereum's, or a rollup's
 * own Hoodi testnet) that names the same fork, activating at the same exact instant or height,
 * as exactly ONE fork placed on chains, is that fork: the shared moment says which network it
 * meant, where guessing from the name would not. Left apart it stood as a second, still
 * "upcoming" entry after the placed one was cancelled. A day-only date never decides this, and
 * an instant two placed forks share decides nothing.
 */
function mergeUnplacedIntoPlaced(groups) {
  const anchorsOf = (g) => {
    const blocks = new Set();
    const times = new Set();
    for (const m of g.members) {
      const { block, time } = memberAnchor(m);
      if (block !== null) blocks.add(block);
      if (Number.isFinite(time) && !isDateOnly(m.fork.activationAt)) times.add(time);
    }
    return { blocks, times };
  };
  // A fork placed only by its client's repository is still a guess at the network: it folds
  // into the one a name placed at the same moment, as an unplaced one does — a rollup client's
  // "Hoodi Testnet" release of Ethereum's fork is Ethereum Hoodi's, not the rollup testnet's.
  const placedByName = (g) => g.members.some(m => m.chainIds.length && !m.placedByRepository);
  const placed = [];
  const unplaced = [];
  for (const g of groups.values()) {
    if (g.kind !== 'name') continue;
    (placedByName(g) ? placed : unplaced).push(g);
  }
  if (!unplaced.length || !placed.length) return;
  const names = (g) => new Set(g.members.map(m => forkIdentity(m.fork?.name)).filter(Boolean).map(canonicalForkId));
  const shares = (x, y) => [...x].some(v => y.has(v));
  for (const g of unplaced) {
    const own = anchorsOf(g);
    if (!own.blocks.size && !own.times.size) continue;
    const ids = names(g);
    const matches = placed.filter(p => groups.has(p.key) && shares(ids, names(p)) && (() => {
      const theirs = anchorsOf(p);
      return shares(own.blocks, theirs.blocks) || shares(own.times, theirs.times);
    })());
    if (matches.length !== 1) continue;
    const [target] = matches;
    target.scopes = [...new Set([...(target.scopes ?? [target.scope]), ...(g.scopes ?? [g.scope])])];
    mergeInto(groups, target, g);
  }
}

// Events with no URL still need a stable identity for de-duplication and collapsing.
const anonymousIds = new WeakMap();
let anonymousSeq = 0;
function eventIdentity(event) {
  if (typeof event?.url === 'string' && event.url) return `url:${event.url}`;
  if (event?.id != null) return `id:${event.id}`;
  if (!anonymousIds.has(event)) anonymousIds.set(event, `anon:${++anonymousSeq}`);
  return anonymousIds.get(event);
}

/**
 * One window naming several networks used to fan out into identical entries — Nanoreth ×3,
 * "Protocol 29" ×2 — each made of exactly the same events, which inflated byPhase without
 * adding a single independent claim. Groups of the same fork identity whose event sets are
 * identical are one entry listing every network. Groups with any event of their own (Stellar's
 * per-network status posts) stay apart, because then the dates genuinely can differ.
 */
function collapseIdentical(groups) {
  const bySignature = new Map();
  for (const g of [...groups.values()]) {
    // Each event's claim is part of the signature: one post giving Sepolia and Hoodi their own
    // dates under the same fork name shares every event, but its claims differ per network.
    const claims = [...new Set(g.members.map(m => [
      eventIdentity(m.event), m.fork?.activationAt ?? '', m.fork?.activationBlock ?? '', m.fork?.state ?? ''
    ].join('|')))].sort();
    const signature = `${g.kind}:${g.ident}|${claims.join('\n')}`;
    const prior = bySignature.get(signature);
    if (prior) {
      prior.scopes.push(g.scope);
      mergeInto(groups, prior, g);
    } else {
      g.scopes = [g.scope];
      bySignature.set(signature, g);
    }
  }
}

/**
 * The chains a mention attributes to one scope. When the source named the forking network,
 * the post's own chains are about the POSTER: an Arbitrum post on Ethereum's Glamsterdam
 * declares 42161, and attaching that to Ethereum's fork both converted its height with
 * Arbitrum's tip and listed it under `?chainId=42161`. Such a member takes the chains the
 * network name resolves to, and the post's chains only when the post is about that network.
 * With no forking network named, the post's chains are kept and the scope's own resolution is
 * added: a HyperEVM window that declares no chain is still a chain 999 fork.
 */
function memberChainIds({ event, fork, scope, forkNetwork, named, eventChainIds, chainIdsFor, chainNamesFor, repoChainIdsFor }) {
  const repo = releaseRepoOf(event);
  // The client feed's model chose this fork's chains from the networks its repository runs,
  // reasoning from the notes, the repository and the fork ("BSC Chapel testnet" from
  // bnb-chain/bsc is 97): the closest reading there is, ahead of matching names to the registry.
  const chosen = repo && Array.isArray(fork?.chainIds) ? fork.chainIds.filter(Number.isFinite) : [];
  if (chosen.length) return { chainIds: [...new Set(chosen)], fallback: false };
  const ids = namedChainIds({ scope, forkNetwork, named, eventChainIds, chainIdsFor, chainNamesFor });
  if (ids.length || !repo || scope.startsWith('chain:')) return { chainIds: ids, fallback: false };
  // Nothing the names say places it: a client release is still about the chains its repository
  // runs, and the network it names picks among those ("BSC Chapel Testnet" from bnb-chain/bsc).
  // A bare "Testnet" the network was dropped for (qualifyBareNetwork) still says which of the
  // client's chains: Creditcoin's "Testnet" release is 102031, not mainnet.
  const repoScope = scope === 'unscoped' ? (event?.enrichment?.fork?.qualifier ?? null) : scope;
  const byRepo = repoChainIdsFor?.(repo, repoScope) ?? [];
  if (byRepo.length || !forkNetwork) return { chainIds: byRepo, fallback: true };
  // Last, a test network the registry does not list is filed under the network it tests, when
  // the release's own repository is that network's ("Aleph Zero Testnet" from aleph-node is
  // chain 2039 "Aleph Zero"): a dated fork on no chain is missing from every history. Only then
  // — "one testnet" from some client is not Harmony's "one", nor a news post's "Ethereum
  // devnet" Ethereum mainnet.
  const tested = scope.split(' ').filter((w) => !isTestNetworkWord(w));
  const repoWords = new Set(nameWordsOf(repo.replace(/^[a-z]+:/, '')));
  if (!tested.length || tested.length === scope.split(' ').length || !tested.some((w) => repoWords.has(w))) return { chainIds: [], fallback: false };
  return { chainIds: chainIdsFor?.(tested.join(' ')) ?? [], fallback: true };
}

/** The repository a client-release event came from (`github:owner/repo`), else null. */
function releaseRepoOf(event) {
  const id = event?.statusPage?.id;
  return typeof id === 'string' && /^(github|gitlab):[^/]+\/./.test(id) ? id.toLowerCase() : null;
}

function namedChainIds({ scope, forkNetwork, named, eventChainIds, chainIdsFor, chainNamesFor }) {
  if (!forkNetwork) {
    const nameScope = scope !== 'unscoped' && !scope.startsWith('chain:');
    const resolved = nameScope ? (chainIdsFor?.(scope) ?? []) : [];
    return resolved.length ? [...new Set([...eventChainIds, ...resolved])] : eventChainIds;
  }
  const resolved = chainIdsFor?.(scope) ?? [];
  if (resolved.length) return resolved;
  // The post's chains carry no per-network split, so they are reused only when the post names
  // exactly this network: an article about "Ethereum" declaring chain 1 must not lend it to
  // the "Ethereum Sepolia" activation, which is not the mainnet date.
  const aboutNetwork = named.length > 0 && named.every(n => n === scope);
  if (!aboutNetwork) return [];
  // ...and only those whose own name carries the network's. A post's chains are everything it
  // mentioned: Decrypt on Solana's Alpenglow "since Ethereum's Merge" declares chain 1, and
  // with Solana in no EVM registry that put Solana's fork under Ethereum. QuickNode's Morph
  // "Hoodi Testnet" window declaring 2910 ("Morph Hoodi Testnet") still places.
  return chainNamesFor ? eventChainIds.filter(id => namesCarry(chainNamesFor(id), scope)) : eventChainIds;
}

export const nameWordsOf = (text) => String(text ?? '').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);

/** Whether one of a chain's names contains every word of the network scope. */
function namesCarry(names, scope) {
  const wanted = nameWordsOf(scope);
  return wanted.length > 0 && (names ?? []).some(name => {
    const have = new Set(nameWordsOf(name));
    return wanted.every(w => have.has(w));
  });
}

/**
 * When a mention was made, for "newest claim wins". The enrichment's own `createdAt` when the
 * feed sends it, else `publishedAt` — never `updatedAt`: QuickNode sets that to the window's
 * START, in the future, which made a weeks-old notice the "newest" claim and fired spurious
 * reschedules. Clamped to `now` so no source can claim to have spoken in the future.
 */
export function observedAtOf(event, now = Date.now()) {
  const created = Date.parse(event?.enrichment?.createdAt ?? '');
  const t = Number.isFinite(created) ? created : Date.parse(event?.publishedAt ?? '');
  return Number.isFinite(t) ? Math.min(t, now) : 0;
}

/** When the source announced it: publication first, enrichment time as the fallback. */
function announcedAtOf(event) {
  const published = Date.parse(event?.publishedAt ?? '');
  return Number.isFinite(published) ? published : Date.parse(event?.enrichment?.createdAt ?? '');
}

const PHASE_ORDER = { [FORK_PHASE.UPCOMING]: 0, [FORK_PHASE.UNSCHEDULED]: 1, [FORK_PHASE.CANCELLED]: 2, [FORK_PHASE.PAST]: 3 };

/** Upcoming soonest first, then unscheduled, then cancelled, then history most recent first. */
export function sortForks(forks) {
  return forks.sort((a, b) => {
    if (PHASE_ORDER[a.phase] !== PHASE_ORDER[b.phase]) return PHASE_ORDER[a.phase] - PHASE_ORDER[b.phase];
    const ta = Date.parse(a.activationAt ?? '') || 0;
    const tb = Date.parse(b.activationAt ?? '') || 0;
    return a.phase === FORK_PHASE.PAST ? tb - ta : ta - tb;
  });
}

/**
 * Assemble fork entities from enriched status events.
 *
 * Every event carrying a fork identity contributes what it knows; the fork resolves to the best
 * current answer. An event with no fork identity is simply not part of any fork — this never
 * guesses, because a wrong grouping is worse than none: it would attribute one network's
 * upgrade to another's window.
 *
 * @param {object[]} events enriched status events (each may carry `enrichment.fork`)
 * @param {object} [opts]
 * @param {(chainId:number)=>object|null} [opts.tipFor] chain tip lookup, for height-only forks
 * @param {(scope:string)=>number[]} [opts.chainIdsFor] the chainIds a network scope names
 * @param {(chainId:number)=>string[]} [opts.chainNamesFor] a chain's registry names, to vet the
 *   chains a post declares before they place a network the registry could not resolve
 * @param {(repo:string, scope:string|null)=>number[]} [opts.repoChainIdsFor] the chains a client
 *   release places a fork on when no name did: its repository's chains, picked by the network
 * @param {number} [opts.now]
 * @returns {Promise<object[]>} forks, soonest upcoming first, then unscheduled, then past. Each
 *   carries `kind` (fork | upgrade, see forkKind); filtering on it is the caller's choice.
 */
export async function buildForks(events = [], { tipFor = null, chainIdsFor = null, chainNamesFor = null, repoChainIdsFor = null, now = Date.now(), maxTipLookups = DEFAULT_MAX_TIP_LOOKUPS } = {}) {
  let tipBudget = maxTipLookups;
  const groups = new Map();
  for (const event of events) {
    const raw = event?.enrichment?.fork;
    if (!raw) continue;
    const fork = plausibleFork(raw, announcedAtOf(event));
    const observedAt = observedAtOf(event, now);
    // Declared chains PLUS the ones the model named and the catalog resolved. Filtering on
    // declared chains alone under-reports: an OP Stack window naming nine networks declares
    // none of them, so `?chainId=` would answer "no forks" for a chain that is genuinely
    // affected. Same reasoning the incident feed already applies to its own chain filter.
    const eventChainIds = [...new Set([
      ...(event.chains ?? []).map(c => c.chainId),
      ...(event.enrichment?.chains ?? [])
    ])].filter(id => Number.isFinite(id));
    // One event may be about several networks ("Stellar - Mainnet & Testnet"), and each of those
    // is a separate activation with its own date. The event contributes to every one.
    const { scopes, forkNetwork, named } = scopesOf(event);
    for (const scope of scopes) {
      const group = forkGroup(fork, scope);
      if (!group) continue;
      const { chainIds, fallback } = memberChainIds({ event, fork: raw, scope, forkNetwork, named, eventChainIds, chainIdsFor, chainNamesFor, repoChainIdsFor });
      if (!groups.has(group.key)) groups.set(group.key, { ...group, scope, members: [] });
      groups.get(group.key).members.push({ event, fork, chainIds, scope, observedAt, ...(fallback ? { placedByRepository: true } : {}) });
    }
  }

  // Spellings first: with two spellings of one chain still apart, a chain-only mention (an
  // undated cancellation) had two candidates and stayed a separate entry.
  mergeSameChainNames(groups, chainIdsFor);
  mergeChainScopes(groups, chainIdsFor);
  mergeUnscoped(groups);
  clusterUnnamed(groups);
  collapseIdentical(groups);
  mergeSameActivation(groups);
  foldChainScopedIntoNamed(groups);
  mergeUnplacedIntoPlaced(groups);

  const forks = [];
  for (const { key, members: all, scopes } of groups.values()) {
    // An RPC provider's maintenance window is the provider's own schedule, not the network's:
    // it may help group reports (it names the fork), but the fork's time, state and kind come
    // from the network's own sources — client releases, its status page, forums, its blog
    // and news. A fork only providers mention is their maintenance, not a fork (it stays in
    // /upgrades, and the timeline shows it as the provider's software update).
    const members = all.filter(m => !isProviderWindow(m.event));
    if (!members.length) continue;
    // Which chain a window is about is a fact about the network, not the provider's schedule:
    // a provider's chains place the fork only when the network's own sources name none (a
    // rollup's release saying "Hoodi Testnet", the provider's window naming its chain).
    const own = [...new Set(members.flatMap(m => m.chainIds))];
    const chainIds = own.length ? own : [...new Set(all.flatMap(m => m.chainIds))];
    // A tip is only fetched when some member needs a height converted, so the common
    // stated-time fork costs no explorer call at all.
    const needsTip = members.some(m => m.fork.activationBlock && !m.fork.activationAt);
    let tip = null;
    if (needsTip && tipFor && tipBudget > 0) {
      // Bounded on purpose. Tip lookups are serialised by the explorer client's shared rate
      // limiter, so an unbounded loop over height-only forks could stall one request for
      // minutes AND drain the rate budget the halt check depends on. Past the budget a fork
      // keeps its height and stays unscheduled, which is the same honest answer as an
      // unreachable explorer.
      for (const chainId of chainIds.slice(0, MAX_TIP_CHAINS_PER_FORK)) {
        tipBudget -= 1;
        tip = await tipFor(chainId);
        if (tip) break;
      }
    }

    const candidates = members.map(m => ({
      ...resolveForkActivation(m.fork, tip),
      rank: sourceRank(m.event),
      observedAt: m.observedAt
    }));
    const activation = bestActivation(candidates);
    const state = bestState(members.map(m => ({ state: m.fork.state, activationAt: m.fork.activationAt, observedAt: m.observedAt })), { activationAt: activation?.at ?? null });
    const activationPrecision = activation?.precision ?? null;

    const named = members.map(m => m.fork.name).find(Boolean) ?? null;
    // Other names the same activation goes by (mergeSameActivation): Gloas and Amsterdam beside
    // Glamsterdam. Spelling variants of the name itself are not aliases.
    const aliases = [...new Map(members.map(m => m.fork.name).filter(Boolean)
      .filter(n => forkIdentity(n) !== forkIdentity(named)).map(n => [forkIdentity(n), n])).values()];
    const sources = [...new Set(all.map(m => m.event.statusPage?.id).filter(Boolean))];
    const feeds = [...new Set(all.map(m => m.event.feed ?? 'status'))];
    forks.push({
      key,
      name: named,
      ...(aliases.length ? { aliases } : {}),
      // Consensus fork / network upgrade, or an ordinary software update that carried a fork
      // marker. See forkKind for the rule.
      kind: forkKind(members, activation),
      // The network this activation belongs to. Two entries can share a codename and differ
      // here — that is the normal case, not a duplicate.
      network: members[0].scope,
      // Every network this entry covers: more than one only when the same events named them all
      // (collapseIdentical), so no network has evidence of its own.
      networks: [...new Set(scopes ?? [members[0].scope])],
      // Other spellings of those networks the entry absorbed (mergeSameChainNames,
      // mergeSameActivation): "op sepolia" beside "op sepolia testnet". inferPastForks matches
      // on them too, or a fork that went live under one spelling could not retire the other's.
      ...(() => {
        const listed = new Set(scopes ?? [members[0].scope]);
        const spellings = [...new Set(all.map(m => m.scope).filter(s => s && s !== 'unscoped' && !s.startsWith('chain:') && !listed.has(s)))];
        return spellings.length ? { networkAliases: spellings } : {};
      })(),
      chains: chainIds,
      activationAt: activation?.at ?? null,
      // How the time was arrived at. A consumer that will not show a guess as a schedule needs
      // this, and the calendar shows only forks whose timing is known at all.
      activationEvidence: activation?.evidence ?? null,
      // `day` when the winning claim named only a date: the day is known, not the instant.
      activationPrecision,
      activationBlock: candidates.map(c => c.block).find(b => b != null) ?? null,
      state,
      phase: forkPhase({ activationAt: activation?.at ?? null, state, activationPrecision }, now),
      // Which status pages reported it, providers' included — the point of the exercise. More
      // than one means the cross-provider join actually fired.
      sources,
      // Which KINDS of source: status pages, forums, news. A fork only news reported is a
      // claim to attribute, not a schedule the network published.
      feeds,
      // Every report, providers' windows included: they say when each provider upgrades.
      events: uniqueEvents(all)
    });
  }

  return sortForks(forks);
}

/**
 * The member events, one per URL (dYdX's upgrade arrived as 8 copies of one post), each
 * carrying the fork as THIS fork read it — with an implausible stated date already dropped —
 * oldest first. Where copies differ, the newest-observed one is kept.
 */
function uniqueEvents(members) {
  const byId = new Map();
  for (const m of members) {
    const id = eventIdentity(m.event);
    const prior = byId.get(id);
    if (prior && prior.observedAt >= m.observedAt) continue;
    byId.set(id, m);
  }
  return [...byId.values()]
    .map(m => (m.fork === m.event.enrichment?.fork ? m.event : { ...m.event, enrichment: { ...m.event.enrichment, fork: m.fork } }))
    .sort((a, b) => (Date.parse(a.publishedAt ?? '') || 0) - (Date.parse(b.publishedAt ?? '') || 0));
}
