import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

// The dashboard's bulk load, run from public/app.js itself with the page around it replaced.
const app = readFileSync(new URL('../../../public/app.js', import.meta.url), 'utf8');
const code = app.slice(app.indexOf('const SUMMARY_LS_KEY'), app.indexOf('function applyBulk'));
const KEY = 'chains:summary:v2';

function page({ stored, fetch }) {
  const store = new Map(stored ? [[KEY, JSON.stringify({ savedAt: Date.now(), etag: '"old"', payload: stored })]] : []);
  const state = { chains: [] };
  const context = vm.createContext({
    state, fetch, AbortSignal, Date, API_BASE: '',
    console: { warn: vi.fn() },
    setTimeout: fn => fn(),
    localStorage: { getItem: k => store.get(k) ?? null, setItem: (k, v) => store.set(k, v), removeItem: k => store.delete(k) },
    hideLoadError: vi.fn(), showLoadError: vi.fn(),
    api: () => Promise.reject(new Error('down')),
    applyBulk: vi.fn(payload => {
      state.chains = payload.chains;
      if (payload.broken) throw new TypeError('cannot be shown');
    })
  });
  vm.runInContext(`${code}; this.loadBulk = loadBulk;`, context);
  return { context, state, saved: () => (store.has(KEY) ? JSON.parse(store.get(KEY)).payload : null) };
}
const answer = payload => vi.fn(async () => ({ ok: true, status: 200, headers: new Headers({ etag: '"new"' }), json: async () => payload }));
const good = { chains: [{ chainId: 1 }] };
const broken = { chains: [{ chainId: 2 }], broken: true };

describe('the dashboard\'s bulk load', () => {
  it('fetches afresh, without the old ETag, when the cached copy cannot be shown', async () => {
    const fetch = answer(good);
    const { context, state, saved } = page({ stored: broken, fetch });
    await context.loadBulk();
    expect(fetch.mock.calls[0][1].headers).not.toHaveProperty('if-none-match');
    expect(state.chains).toEqual(good.chains);
    expect(saved()).toEqual(good);
    expect(context.showLoadError).not.toHaveBeenCalled();
  });

  it('says so when the cached copy cannot be shown and nothing else answers', async () => {
    const { context, saved } = page({ stored: broken, fetch: vi.fn().mockRejectedValue(new Error('down')) });
    await context.loadBulk();
    expect(context.showLoadError).toHaveBeenCalled();
    expect(saved()).toBeNull();
  });

  it('does not cache an answer that cannot be shown', async () => {
    const { context, saved } = page({ stored: good, fetch: answer(broken) });
    await context.loadBulk();
    expect(saved()).toEqual(good);
  });

  it('puts the cached copy back when no new answer can be shown', async () => {
    const { context, state, saved } = page({ stored: good, fetch: answer(broken) });
    await context.loadBulk();
    expect(state.chains).toEqual(good.chains);
    expect(saved()).toEqual(good);
    expect(context.showLoadError).not.toHaveBeenCalled();
  });

  it('says so, and keeps nothing of it, when no answer can be shown', async () => {
    const { context, state, saved } = page({ fetch: answer(broken) });
    await context.loadBulk();
    expect(state.chains).toEqual([]);
    expect(context.showLoadError).toHaveBeenCalled();
    expect(saved()).toBeNull();
  });

  it('shows the cached copy when the retry after an unusable answer says 304', async () => {
    const fetch = vi.fn()
      .mockResolvedValueOnce({ ok: true, status: 200, headers: new Headers(), json: async () => broken })
      .mockResolvedValueOnce({ ok: false, status: 304 });
    const { context, state, saved } = page({ stored: good, fetch });
    await context.loadBulk();
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(state.chains).toEqual(good.chains);
    expect(saved()).toEqual(good);
    expect(context.showLoadError).not.toHaveBeenCalled();
  });

  it('keeps a good cached copy on 304', async () => {
    const fetch = vi.fn(async () => ({ ok: false, status: 304 }));
    const { context, state, saved } = page({ stored: good, fetch });
    await context.loadBulk();
    expect(fetch.mock.calls[0][1].headers['if-none-match']).toBe('"old"');
    expect(state.chains).toEqual(good.chains);
    expect(saved()).toEqual(good);
  });
});
