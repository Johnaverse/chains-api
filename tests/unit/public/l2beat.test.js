import { describe, it, expect, vi, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

// How the dashboard words L2BEAT's figures, run from public/l2beat.js itself.
const code = readFileSync(new URL('../../../public/l2beat.js', import.meta.url), 'utf8');
const asked = [];
const context = vm.createContext({
  // Enough of the page for the history panel: what it asks the API, and somewhere to draw nothing.
  profileFetch: path => { asked.push(path); return Promise.reject(new Error('not collected yet')); },
  clear: () => {},
  el: () => ({}),
  // Through the test's own clock, so waits can be stepped over.
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  fmtUsd: v => `$${v}`,
  Viz: { fmtPct: (v, dp) => `${v.toFixed(dp)}%` }
});
vm.runInContext(`${code}; this.api = { l2bChange, l2bSeconds, l2bTransferTime, l2bMetric, l2bAmount, l2bUntilShown, l2bHistoryPanel, L2B_RETRY_MS };`, context);
const { l2bChange, l2bSeconds, l2bTransferTime, l2bMetric, l2bAmount, l2bUntilShown, l2bHistoryPanel, L2B_RETRY_MS } = context.api;

describe('L2BEAT figures', () => {
  it('a change carries its sign; an unknown one is left out', () => {
    expect([0.0312, -0.0199, 0.254, 0, null].map(l2bChange)).toEqual(['+3.1%', '-2.0%', '+25%', '0.0%', null]);
  });

  it('transfer times in the unit a reader would use', () => {
    expect([13, 282, 8516, 1072138, null].map(l2bSeconds)).toEqual(['13 s', '5 min', '2.4 h', '12.4 days', '—']);
    expect(l2bTransferTime({ avgTransferSeconds: 282, avgTransferSecondsByDirection: null })).toBe('5 min');
    expect(l2bTransferTime({ avgTransferSeconds: null, avgTransferSecondsByDirection: [{ direction: 'Deposit', seconds: null }, { direction: 'Withdrawal', seconds: 25 }] })).toBe('Deposit — / Withdrawal 25 s');
    expect([l2bTransferTime({ avgTransferSeconds: null }), l2bTransferTime(undefined)]).toEqual(['—', '—']);
  });

  it('a token amount below one is not shown as nothing', () => {
    expect([0.25, 0.00000123, 12.345, 999.999, 7650.4, 1914246500, 0, null].map(l2bAmount))
      .toEqual(['0.25', '0.00000123', '12.35', '1,000', '7,650', '1,914,246,500', '0', '—']);
  });

  it('DeFi metrics by unit', () => {
    expect(l2bMetric({ unit: 'usd', value: 5 })).toBe('$5');
    expect(l2bMetric({ unit: 'fraction', value: 0.2169 })).toBe('21.69%');
    expect(l2bMetric({ unit: 'days', value: 40 })).toBe('40 days');
    expect(l2bMetric({ unit: 'eth', value: null })).toBe('—');
  });

});

describe('the period of a history', () => {
  it('stays the one the reader chose when the charts are read again', async () => {
    asked.length = 0;
    const host = { childElementCount: 0, setAttribute() {}, removeAttribute() {} };
    const load = l2bHistoryPanel({ path: '/scaling/history', card: {}, chips: { childElementCount: 0, children: [], appendChild() {} }, host });
    await load();
    await load('1y');
    // A refresh and a redraw name no period.
    await load(undefined, { keep: true });
    await load();
    expect(asked).toEqual(['/scaling/history?range=30d', '/scaling/history?range=1y', '/scaling/history?range=1y', '/scaling/history?range=1y']);
  });
});

describe('data the API has not collected yet', () => {
  afterEach(() => vi.useRealTimers());
  const total = () => L2B_RETRY_MS.reduce((sum, ms) => sum + ms, 0);

  it('is looked for again after each wait, until it is shown', async () => {
    vi.useFakeTimers();
    const look = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(false).mockResolvedValue(true);
    expect(await l2bUntilShown(look)).toBe(false);
    await vi.advanceTimersByTimeAsync(L2B_RETRY_MS[0] - 1);
    expect(look).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(look).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(L2B_RETRY_MS[1]);
    expect(look).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(10 * total());
    expect(look).toHaveBeenCalledTimes(3);
  });

  it('is given up after the last wait, and at once when the page has moved on', async () => {
    vi.useFakeTimers();
    const never = vi.fn().mockResolvedValue(false);
    await l2bUntilShown(never);
    await vi.advanceTimersByTimeAsync(10 * total());
    expect(never).toHaveBeenCalledTimes(L2B_RETRY_MS.length + 1);

    let open = true;
    const left = vi.fn().mockResolvedValue(false);
    await l2bUntilShown(left, () => open);
    open = false;
    await vi.advanceTimersByTimeAsync(10 * total());
    expect(left).toHaveBeenCalledTimes(1);
  });

  it('is not looked for again once shown', async () => {
    vi.useFakeTimers();
    const look = vi.fn().mockResolvedValue(true);
    expect(await l2bUntilShown(look)).toBe(true);
    await vi.advanceTimersByTimeAsync(10 * total());
    expect(look).toHaveBeenCalledTimes(1);
  });
});
