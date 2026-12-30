import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

// Where the dashboard's data-quality counts come from, run from public/app.js itself. The
// dashboard is published as soon as `main` moves and the API follows with its image, so the
// page must work against the API before and after /metrics left the public address.
const app = readFileSync(new URL('../../../public/app.js', import.meta.url), 'utf8');
const slice = (from, to) => app.slice(app.indexOf(from), app.indexOf(to));
const code = slice('async function loadDiagnostics()', 'async function apiText(')
  + slice('function parseValidationMetrics(text)', 'function renderAppbarMeta()');

const METRICS = [
  '# TYPE chains_api_validation_errors gauge',
  'chains_api_validation_errors{rule="rule1"} 3',
  'chains_api_validation_errors{rule="rule12"} 4'
].join('\n');

/** Run loadDiagnostics against an API that answers `routes` and 404s everything else. */
async function load(routes) {
  const calls = [];
  const answer = async (path) => {
    calls.push(path);
    if (!(path in routes)) throw new Error(`${path} → 404`);
    return routes[path];
  };
  const context = vm.createContext({
    state: {},
    activeView: 'networks',
    api: answer,
    apiText: answer,
    renderAppbarMeta: () => {}
  });
  vm.runInContext(`${code}; this.run = loadDiagnostics;`, context);
  await context.run();
  return { state: context.state, calls };
}

describe('the dashboard\'s data-quality counts', () => {
  it('reads /validate/summary and nothing more', async () => {
    const summary = { totalErrors: 7, bySeverity: { error: 6, notice: 1 }, summary: { rule1: 3, rule12: 4 } };
    const { state, calls } = await load({ '/health': { status: 'ok' }, '/validate/summary': summary });
    expect(state.validate).toEqual(summary);
    expect(state.health).toEqual({ status: 'ok' });
    expect(calls.sort()).toEqual(['/health', '/validate/summary']);
  });

  it('falls back to the /metrics gauges of an API released before that route', async () => {
    const { state, calls } = await load({ '/health': { status: 'ok' }, '/metrics': METRICS, '/validate': { totalErrors: 99 } });
    expect(state.validate).toEqual({ totalErrors: 7, summary: { rule1: 3, rule12: 4 }, source: 'metrics' });
    expect(calls).not.toContain('/validate');
  });

  it('falls back to /validate last, and shows nothing when all three fail', async () => {
    const full = { totalErrors: 2, summary: { rule1: 2 }, allErrors: [] };
    expect((await load({ '/validate': full })).state.validate).toEqual(full);

    const { state, calls } = await load({});
    expect(state.validate).toBeUndefined();
    expect(calls).toEqual(expect.arrayContaining(['/health', '/validate/summary', '/metrics', '/validate']));
  });

  it('does not take an answer without counts for the summary', async () => {
    const { state } = await load({ '/validate/summary': { error: 'Data not loaded' }, '/metrics': METRICS });
    expect(state.validate.source).toBe('metrics');
  });
});

describe('the bulk load', () => {
  it('never asks the API for /export', () => {
    expect(app).not.toMatch(/['"`]\/export['"`]/);
  });
});
