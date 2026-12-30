import { describe, it, expect } from 'vitest';
import { byCodeUnit, stripTags, trimEndOf } from '../../../src/util/text.js';

const quick = (run) => { const began = performance.now(); run(); expect(performance.now() - began).toBeLessThan(1000); };

describe('trimEndOf', () => {
  it('drops the given characters at the end only', () => {
    expect(trimEndOf('https://example.org//', '/')).toBe('https://example.org');
    expect(trimEndOf('/a/b', '/')).toBe('/a/b');
    expect(trimEndOf('Base Mainnet:,.', ':,.;')).toBe('Base Mainnet');
    expect(trimEndOf('///', '/')).toBe('');
    expect(trimEndOf('', '/')).toBe('');
  });
  it('is quick on a long run that is not at the end', () => {
    quick(() => trimEndOf(`${'/'.repeat(200_000)}x`, '/'));
  });
});

describe('stripTags', () => {
  it('replaces each tag by a space and leaves an unclosed one', () => {
    expect(stripTags('<p>a<br>b</p>')).toBe(' a b ');
    expect(stripTags('<scr<a>ipt>x')).toBe(' ipt>x');
    expect(stripTags('a < b')).toBe('a < b');
  });
  it('is quick on a long run of "<"', () => {
    quick(() => stripTags('<'.repeat(200_000)));
  });
});

describe('byCodeUnit', () => {
  it('gives the order sort() has without a compare function', () => {
    const words = ['b', 'B', 'a', 'é', 'Z', '10', '9', 'ß', '😀', '\uffff', 'a'];
    expect([...words].sort(byCodeUnit)).toEqual([...words].sort());
  });
});
