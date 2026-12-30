// Screen every live chain's website for post-quantum cryptography, for data/pqc-research.json.
// Usage: node scripts/pqc-screen.mjs [--api https://chains-api.johnaverse.cc] [--write]
//
// Each non-deprecated chain's website (its infoURL origin) is fetched once and searched for
// PQC_TERMS, and the API's /pqc/discussions (the forum and news archives' topic=pqc search) says
// which chains have posts about it. Chains a researched network already claims are skipped. The
// rest fall in three groups:
// - mentions: the site names a post-quantum term, or a forum or news post is tied to the chain —
//   printed as JSON for review (classify each and add it to `networks`, as `not_supported` when
//   the mention is not about the chain's own cryptography);
// - clean: the site loaded and names none, and no post is tied to it — with --write these become
//   `screened.chainIds` (status not_supported: no post-quantum work found);
// - unreachable or no website — left `unknown`.
// Pages are only searched as text, never executed.
import { readFile, writeFile } from 'node:fs/promises';
import { PQC_TERMS } from '../src/sources/pqcResearch.js';
import { stripTags } from '../src/util/text.js';

const args = process.argv.slice(2);
const api = args.includes('--api') ? args[args.indexOf('--api') + 1] : 'https://chains-api.johnaverse.cc';
const write = args.includes('--write');
const DATA = new URL('../data/pqc-research.json', import.meta.url);
const CONCURRENCY = 32;
const MAX_BYTES = 4_000_000;

const research = JSON.parse(await readFile(DATA, 'utf8'));
const claimed = new Set(research.networks.flatMap(n => n.chainIds ?? []));
const { chains } = await (await fetch(`${api}/chains`, { signal: AbortSignal.timeout(60000) })).json();
// Chains with forum or news posts about post-quantum cryptography. Refuses to go on without them:
// the basis written for clean chains says the archives were checked.
const discussions = await fetch(`${api}/pqc/discussions?limit=3`, { signal: AbortSignal.timeout(120000) });
if (!discussions.ok) throw new Error(`${api}/pqc/discussions answered ${discussions.status}`);
const discussed = await discussions.json();
if (!discussed.complete) throw new Error('a feed archive could not be read; rerun when both answer');
const posts = new Map(discussed.chains.map(c => [c.chainId, c.posts]));

const sites = new Map();
for (const c of chains) {
  if (c.status === 'deprecated' || claimed.has(c.chainId)) continue;
  let origin;
  try { origin = new URL(c.infoURL).origin; } catch { continue; }
  if (!/^https?:/.test(origin)) continue;
  if (!sites.has(origin)) sites.set(origin, []);
  sites.get(origin).push({ chainId: c.chainId, name: c.name });
}

const global = new RegExp(PQC_TERMS.source, 'gi');
async function screen(origin) {
  try {
    const res = await fetch(origin, { redirect: 'follow', signal: AbortSignal.timeout(20000), headers: { 'user-agent': 'Mozilla/5.0' } });
    if (!res.ok) return { reachable: false };
    const html = (await res.text()).slice(0, MAX_BYTES);
    // Not a sanitiser: the text is only searched, never rendered or executed.
    const text = stripTags(html.replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1[^>]*>/gi, ' ')).replace(/\s+/g, ' ');
    const snippets = [];
    for (const m of text.matchAll(global)) {
      snippets.push(text.slice(Math.max(0, m.index - 160), m.index + 160));
      if (snippets.length === 4) break;
    }
    return { reachable: true, snippets };
  } catch {
    return { reachable: false };
  }
}

const queue = [...sites.keys()];
const results = new Map();
await Promise.all(Array.from({ length: CONCURRENCY }, async () => {
  while (queue.length) {
    const origin = queue.shift();
    results.set(origin, await screen(origin));
  }
}));

const mentions = [];
const clean = [];
let unreachable = 0;
for (const [origin, r] of results) {
  const ids = sites.get(origin);
  const withPosts = ids.filter(c => posts.has(c.chainId));
  if (r.reachable && r.snippets.length) mentions.push({ site: origin, chains: ids, snippets: r.snippets });
  else if (withPosts.length) mentions.push({ site: origin, chains: ids, posts: withPosts.flatMap(c => posts.get(c.chainId)) });
  else if (!r.reachable) unreachable += ids.length;
  else clean.push(...ids.map(c => c.chainId));
}

process.stderr.write(`${sites.size} sites: ${clean.length} chains clean, ${mentions.length} sites with mentions, ${unreachable} chains unreachable\n`);
process.stdout.write(JSON.stringify(mentions, null, 1) + '\n');
if (write) {
  research.screened = {
    checkedAt: new Date().toISOString(),
    basis: 'No post-quantum work found: the chain\'s website names no post-quantum scheme or term, and no forum, news or client-release post ties one to it.',
    chainIds: clean.sort((a, b) => a - b)
  };
  await writeFile(DATA, JSON.stringify(research, null, 1) + '\n');
  process.stderr.write(`wrote ${clean.length} screened chain ids\n`);
}
