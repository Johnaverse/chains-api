// Regenerate data/superchain-registry-fallback.json from the live superchain-registry chain list.
// Usage: node scripts/refresh-superchain-registry-fallback.mjs
import { writeFile } from 'node:fs/promises';
import { normalizeChainList } from '../src/sources/superchainRegistry.js';
import { DATA_SOURCE_SUPERCHAIN_REGISTRY_CHAINLIST } from '../config.js';

const response = await fetch(DATA_SOURCE_SUPERCHAIN_REGISTRY_CHAINLIST, { signal: AbortSignal.timeout(60000) });
if (!response.ok) throw new Error(`superchain-registry fetch failed: ${response.status}`);
const chains = normalizeChainList(await response.json());
if (chains.length === 0) throw new Error('superchain-registry yielded 0 chains; refusing to overwrite the fallback');
const payload = { fetchedAt: new Date().toISOString(), source: DATA_SOURCE_SUPERCHAIN_REGISTRY_CHAINLIST, chains };
await writeFile(new URL('../data/superchain-registry-fallback.json', import.meta.url), JSON.stringify(payload, null, 2) + '\n');
process.stdout.write(`wrote ${chains.length} chains\n`);
