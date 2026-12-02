// Regenerate data/web3icons-fallback.json from the live web3icons network metadata.
// Usage: node scripts/refresh-web3icons-fallback.mjs
import { writeFile } from 'node:fs/promises';
import { normalizeWeb3Icons } from '../src/sources/web3icons.js';
import { DATA_SOURCE_WEB3ICONS_NETWORKS } from '../config.js';

const response = await fetch(DATA_SOURCE_WEB3ICONS_NETWORKS, { signal: AbortSignal.timeout(60000) });
if (!response.ok) throw new Error(`web3icons fetch failed: ${response.status}`);
const networks = normalizeWeb3Icons(await response.json());
if (networks.length === 0) throw new Error('web3icons yielded 0 networks; refusing to overwrite the fallback');
const payload = { fetchedAt: new Date().toISOString(), source: DATA_SOURCE_WEB3ICONS_NETWORKS, networks };
await writeFile(new URL('../data/web3icons-fallback.json', import.meta.url), JSON.stringify(payload, null, 2) + '\n');
process.stdout.write(`wrote ${networks.length} networks\n`);
