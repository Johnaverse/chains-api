import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

// How the dashboard words L2BEAT's figures, run from public/l2beat.js itself.
const code = readFileSync(new URL('../../../public/l2beat.js', import.meta.url), 'utf8');
const context = vm.createContext({
  fmtUsd: v => `$${v}`,
  Viz: { fmtPct: (v, dp) => `${v.toFixed(dp)}%` }
});
vm.runInContext(`${code}; this.api = { l2bChange, l2bSeconds, l2bTransferTime, l2bMetric, l2bWarning };`, context);
const { l2bChange, l2bSeconds, l2bTransferTime, l2bMetric, l2bWarning } = context.api;

describe('L2BEAT figures', () => {
  it('a change carries its sign; an unknown one is left out', () => {
    expect([0.0312, -0.0199, 0.254, 0, null].map(l2bChange)).toEqual(['+3.1%', '-2.0%', '+25%', '0.0%', null]);
  });

  it('transfer times in the unit a reader would use', () => {
    expect([13, 282, 8516, 1072138, null].map(l2bSeconds)).toEqual(['13 s', '5 min', '2.4 h', '12.4 days', '—']);
    expect(l2bTransferTime({ type: 'single', duration: 282 })).toBe('5 min');
    expect(l2bTransferTime({ type: 'split', splits: [{ label: 'Deposit', duration: null }, { label: 'Withdrawal', duration: 25 }] })).toBe('Deposit — / Withdrawal 25 s');
    expect([l2bTransferTime({ type: 'unknown' }), l2bTransferTime(undefined)]).toEqual(['—', '—']);
  });

  it('DeFi metrics by unit', () => {
    expect(l2bMetric({ unit: 'usd', value: 5 })).toBe('$5');
    expect(l2bMetric({ unit: 'fraction', value: 0.2169 })).toBe('21.69%');
    expect(l2bMetric({ unit: 'days', value: 40 })).toBe('40 days');
    expect(l2bMetric({ unit: 'eth', value: null })).toBe('—');
  });

  it('a bridge warning is text or an object with one', () => {
    expect([l2bWarning('careful'), l2bWarning({ value: 'careful' }), l2bWarning(undefined)]).toEqual(['careful', 'careful', null]);
  });
});
