import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

// Pure helpers of the dashboard, run from public/app.js itself.
const app = readFileSync(new URL('../../../public/app.js', import.meta.url), 'utf8');
const piece = (from) => app.slice(app.indexOf(from), app.indexOf('\n}\n', app.indexOf(from)) + 3);
const context = vm.createContext({ dayKey: ms => new Date(ms).toISOString().slice(0, 10) });
vm.runInContext([
  app.slice(app.indexOf('const NAMED_ENTITIES'), app.indexOf('function plainText')),
  ...['function plainText', 'function decodeEntity', 'function isMdTableRule', 'function dayBuckets'].map(piece),
  'Object.assign(this, { plainText, isMdTableRule, dayBuckets });'
].join('\n'), context);

describe('plainText', () => {
  it('drops tags and decodes entities', () => {
    expect(context.plainText('<p>Fees &amp; blobs</p><p>&#65;&#x42; <b>up</b></p>')).toBe('Fees & blobs AB up');
    expect(context.plainText('1 < 2')).toBe('1 < 2');
  });
  it('is quick on a long run of "<"', () => {
    const began = performance.now();
    context.plainText('<'.repeat(200_000));
    expect(performance.now() - began).toBeLessThan(1000);
  });
});

describe('isMdTableRule', () => {
  it('knows the line under a table header', () => {
    for (const line of ['|---|---|', '--- | :--:', ' | :-- | --: | ', '|--|']) expect(context.isMdTableRule(line), line).toBe(true);
    for (const line of ['', '|', '||', '| a | b |', '|---||---|', '|-|-|', '--- text']) expect(context.isMdTableRule(line), line).toBe(false);
  });
});

describe('dayBuckets', () => {
  it('has one entry per day from the first to the last, the empty ones too', () => {
    const at = iso => ({ whenMs: Date.parse(iso) });
    const { days } = context.dayBuckets([at('2026-03-01T10:00:00Z'), at('2026-02-27T23:59:00Z'), at('2026-03-01T00:00:00Z')]);
    expect(days.map(d => `${d.key} ${d.count}`)).toEqual(['2026-02-27 1', '2026-02-28 0', '2026-03-01 2']);
  });
});
