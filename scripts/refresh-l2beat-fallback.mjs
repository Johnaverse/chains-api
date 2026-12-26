// Regenerate data/l2beat-fallback.json from the live L2BEAT API.
// Usage: node scripts/refresh-l2beat-fallback.mjs
import { writeFile } from 'node:fs/promises';
import { normalizeL2BeatResponse } from '../src/sources/l2beat.js';
import { DATA_SOURCE_L2BEAT_API } from '../config.js';

const response = await fetch(DATA_SOURCE_L2BEAT_API, { signal: AbortSignal.timeout(60000) });
if (!response.ok) throw new Error(`L2BEAT fetch failed: ${response.status}`);
const projects = normalizeL2BeatResponse(await response.json());
if (projects.length === 0) throw new Error('L2BEAT yielded 0 projects; refusing to overwrite the fallback');
// The API promises no order: sorted, so that a refresh shows only what changed.
projects.sort((a, b) => (a.slug < b.slug ? -1 : 1));
const payload = {
  schemaVersion: 2,
  fetchedAt: new Date().toISOString(),
  note: 'Static L2BEAT snapshot used when the live API is unreachable. Active layer 2s and layer 3s. Regenerate with scripts/refresh-l2beat-fallback.mjs.',
  source: DATA_SOURCE_L2BEAT_API,
  projects
};
await writeFile(new URL('../data/l2beat-fallback.json', import.meta.url), JSON.stringify(payload, null, 2) + '\n');
process.stdout.write(`wrote ${projects.length} projects\n`);
