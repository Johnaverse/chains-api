import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../../../rpcUtil.js', () => ({ jsonRpcCall: vi.fn() }));

import { jsonRpcCall } from '../../../rpcUtil.js';
import {
  parseEthConfig, parseArbos, arbosPrecompiles, refreshNodeForkSchedule, nodeForkMentions, nodeForkScheduleVersion, nodeForkPairs, isScheduleTime, _resetNodeForkSchedulesForTests
} from '../../../src/sources/nodeForkSchedule.js';

// BSC Chapel's answer on 2026-10-27: Pasteur active, Jenner (0xe660a57e) scheduled.
const chapel = {
  current: { activationTime: 1784601000, chainId: '0x61', forkId: '0x5203E674' },
  next: { activationTime: 1793241000, chainId: '0x61', forkId: '0xe660a57e' },
  last: { activationTime: 1793241000, chainId: '0x61', forkId: '0xe660a57e' }
};
const NOW = Date.parse('2026-10-27T12:00:00Z');

beforeEach(() => {
  _resetNodeForkSchedulesForTests();
  jsonRpcCall.mockReset();
});

describe('node fork schedule (eth_config)', () => {
  it('reads current, next and last, and only for the chain asked', () => {
    expect(parseEthConfig(chapel, 97)).toEqual({
      current: { activationTime: 1784601000, forkId: '0x5203e674' },
      next: { activationTime: 1793241000, forkId: '0xe660a57e' },
      last: { activationTime: 1793241000, forkId: '0xe660a57e' }
    });
    // An endpoint listed for 56 that answers for 97 is not 56's schedule.
    expect(parseEthConfig(chapel, 56)).toBeNull();
    expect(parseEthConfig({ current: null }, 97)).toBeNull();
    expect(parseEthConfig({ ...chapel, next: null, last: null }, 97).next).toBeNull();
    // A safe integer no Date can hold is not a time.
    expect(parseEthConfig({ ...chapel, next: { ...chapel.next, activationTime: 8640000000001 } }, 97).next).toBeNull();
  });

  it('tries working endpoints until one answers, then waits for the refresh interval', async () => {
    jsonRpcCall.mockRejectedValueOnce(new Error('method not found')).mockResolvedValueOnce(chapel);
    const entry = await refreshNodeForkSchedule(97, ['https://a', 'https://b'], { now: NOW });
    expect(entry).toMatchObject({ url: 'https://b', next: { forkId: '0xe660a57e' } });
    expect(jsonRpcCall).toHaveBeenCalledWith('https://a', 'eth_config', expect.any(Object));
    const version = nodeForkScheduleVersion();
    await refreshNodeForkSchedule(97, ['https://b'], { now: NOW + 60_000 });
    expect(jsonRpcCall).toHaveBeenCalledTimes(2);
    expect(nodeForkScheduleVersion()).toBe(version);
  });

  it('marks a chain none of whose endpoints answer, and keeps a schedule read before', async () => {
    jsonRpcCall.mockRejectedValue(new Error('method not found'));
    expect(await refreshNodeForkSchedule(1, ['https://a'], { now: NOW })).toMatchObject({ unsupported: true });
    jsonRpcCall.mockReset().mockResolvedValueOnce(chapel);
    await refreshNodeForkSchedule(97, ['https://b'], { now: NOW });
    jsonRpcCall.mockReset().mockRejectedValue(new Error('down'));
    const later = await refreshNodeForkSchedule(97, ['https://b'], { now: NOW + 7 * 3600_000 });
    expect(later).toMatchObject({ next: { forkId: '0xe660a57e' } });
    expect(later.unsupported).toBeUndefined();
  });

  it('serves each distinct fork as a dated mention on its chain', async () => {
    jsonRpcCall.mockResolvedValueOnce(chapel);
    await refreshNodeForkSchedule(97, ['https://b'], { now: NOW });
    const mentions = nodeForkMentions({ now: NOW, nameOf: () => 'BNB Smart Chain Testnet' });
    // next and last are one fork.
    expect(mentions.map((m) => [m.enrichment.fork.activationAt, m.enrichment.fork.state, m.enrichment.fork.forkId])).toEqual([
      ['2026-07-21T02:30:00.000Z', 'completed', '0x5203e674'],
      ['2026-10-29T02:30:00.000Z', 'scheduled', '0xe660a57e']
    ]);
    expect(mentions[1]).toMatchObject({ feed: 'node', chains: [{ chainId: 97 }], id: 'node:97:0xe660a57e:1793241000', enrichment: { class: 'planned_hard_fork', fork: { name: null } } });
    expect(mentions[1].title).toContain('BNB Smart Chain Testnet');
  });

  it('leaves out a fork parked far ahead: a placeholder, not a schedule', async () => {
    // LUKSO's nodes report next at 2050-01-01.
    jsonRpcCall.mockResolvedValueOnce({ ...chapel, next: { ...chapel.next, activationTime: 2524608000 }, last: { ...chapel.last, activationTime: 2524608000 } });
    await refreshNodeForkSchedule(97, ['https://b'], { now: NOW });
    expect(nodeForkMentions({ now: NOW }).map((m) => m.enrichment.fork.activationAt)).toEqual(['2026-07-21T02:30:00.000Z']);
    // Nor through the client code's schedule for the current fork: the placeholder is left out,
    // a height-only entry kept.
    const sourceOf = () => ({ name: 'Pasteur', repo: 'o/r', askedAt: NOW, forks: [
      { name: 'Pasteur', activationTime: 1784601000, activationBlock: null },
      { name: 'Parked', activationTime: 2524608000, activationBlock: null },
      { name: 'Lorentz', activationTime: null, activationBlock: 48000000 }
    ] });
    const source = nodeForkMentions({ now: NOW, sourceOf }).filter((m) => m.feed === 'source');
    expect(source.map((m) => m.enrichment.fork.name)).toEqual(['Pasteur', 'Lorentz']);
  });

  it('leaves out a fork set from genesis at a tiny timestamp: not a dated event', async () => {
    // Ozone Chain's nodes report the current fork active since 1970-01-04 (timestamp 305340).
    jsonRpcCall.mockResolvedValueOnce({ ...chapel, current: { ...chapel.current, activationTime: 305340 } });
    await refreshNodeForkSchedule(97, ['https://b'], { now: NOW });
    expect(nodeForkMentions({ now: NOW }).map((m) => m.enrichment.fork.activationAt)).toEqual(['2026-10-29T02:30:00.000Z']);
    expect(nodeForkPairs().map((p) => p.time)).not.toContain(305340);
    // The same in the client code's schedule.
    const sourceOf = () => ({ name: 'Jenner', repo: 'o/r', askedAt: NOW, forks: [
      { name: 'FromGenesis', activationTime: 305340, activationBlock: null },
      { name: 'Jenner', activationTime: 1793241000, activationBlock: null }
    ] });
    const source = nodeForkMentions({ now: NOW, sourceOf }).filter((m) => m.feed === 'source');
    expect(source.map((m) => m.enrichment.fork.name)).toEqual(['Jenner']);
  });

  it('takes as a schedule only a time after the EVM began and within the horizon', () => {
    expect(isScheduleTime(0, NOW)).toBe(false);
    expect(isScheduleTime(305340, NOW)).toBe(false);
    expect(isScheduleTime(1438269973, NOW)).toBe(true);
    expect(isScheduleTime(1793241000, NOW)).toBe(true);
    expect(isScheduleTime(2524608000, NOW)).toBe(false);
  });
});

describe('ArbOS scheduled upgrade (Arbitrum chains)', () => {
  const word = (n) => BigInt(n).toString(16).padStart(64, '0');
  const scheduled = (version, time) => `0x${word(version)}${word(time)}`;
  const running = (version) => `0x${word(version + 55)}`;
  // Arbitrum One's eth_config: every fork at genesis, the ArbOS precompiles listed.
  const nitro = { current: { activationTime: 0, chainId: '0xa4b1', forkId: '0x92f58d00', precompiles: {
    ArbOwnerPublic: '0x000000000000000000000000000000000000006b', ArbSys: '0x0000000000000000000000000000000000000064'
  } }, next: null, last: null };
  const AT = 1796040000; // 2026-11-30T12:00:00Z
  const rpc = (answers) => jsonRpcCall.mockImplementation(async (url, method, { params } = {}) => {
    const key = method === 'eth_call' ? `${method}:${params[0].to}:${params[0].data}` : method;
    if (!(key in answers)) throw new Error(`unexpected ${key}`);
    const a = answers[key];
    if (a instanceof Error) throw a;
    return a;
  });
  const OWNER = 'eth_call:0x000000000000000000000000000000000000006b:0x81ef944c';
  const SYS = 'eth_call:0x0000000000000000000000000000000000000064:0x051038f2';

  it('reads the version scheduled and the version running', () => {
    expect(parseArbos(scheduled(61, AT), running(51))).toEqual({ version: 51, upgrade: { version: 61, activationTime: AT } });
    expect(parseArbos(scheduled(0, 0), running(61))).toEqual({ version: 61, upgrade: null });
    // A chain that is not Arbitrum has no code at the precompile.
    expect(parseArbos('0x', null)).toBeNull();
    expect(arbosPrecompiles(nitro)).toEqual({ owner: '0x000000000000000000000000000000000000006b', sys: '0x0000000000000000000000000000000000000064' });
    expect(arbosPrecompiles({ current: { activationTime: 0, precompiles: { ECREC: '0x01' } } })).toBeNull();
  });

  it('asks the precompile eth_config lists, and serves the upgrade as a named fork', async () => {
    rpc({ eth_config: nitro, [OWNER]: scheduled(61, AT), [SYS]: running(51) });
    await refreshNodeForkSchedule(42161, ['https://a'], { now: NOW });
    const [m] = nodeForkMentions({ now: NOW, nameOf: () => 'Arbitrum One' });
    expect(m).toMatchObject({
      id: `node:42161:arbos-61:${AT}`, feed: 'node', chains: [{ chainId: 42161 }], publishedAt: new Date(NOW).toISOString(),
      enrichment: { class: 'planned_hard_fork', fork: { name: 'ArbOS 61', activationAt: '2026-11-30T12:00:00.000Z', state: 'scheduled' } }
    });
    expect(m.title).toContain('Arbitrum One: ArbOS 61 scheduled for');
  });

  it('keeps an upgrade once the chain runs it, when the node stops returning it', async () => {
    rpc({ eth_config: nitro, [OWNER]: scheduled(61, AT), [SYS]: running(51) });
    await refreshNodeForkSchedule(42161, ['https://a'], { now: NOW });
    const later = Date.parse('2026-12-01T12:00:00Z');
    rpc({ eth_config: nitro, [OWNER]: scheduled(0, 0), [SYS]: running(61) });
    await refreshNodeForkSchedule(42161, ['https://a'], { now: later });
    const [m] = nodeForkMentions({ now: later });
    expect(m.enrichment.fork).toMatchObject({ name: 'ArbOS 61', state: 'completed' });
    // Announced when first read, not at the later read.
    expect(m.publishedAt).toBe(new Date(NOW).toISOString());
    // Claimed completed when a read first showed the version running, so it outranks a
    // feed's scheduled claim made in between.
    expect(m.enrichment.observedAt).toBe(new Date(later).toISOString());
    rpc({ eth_config: nitro, [OWNER]: scheduled(0, 0), [SYS]: running(61) });
    await refreshNodeForkSchedule(42161, ['https://a'], { now: later + 7 * 3600_000 });
    expect(nodeForkMentions({ now: later + 7 * 3600_000 })[0].enrichment.observedAt).toBe(new Date(later).toISOString());
  });

  it('drops an upgrade the owner unscheduled before it ran', async () => {
    rpc({ eth_config: nitro, [OWNER]: scheduled(61, AT), [SYS]: running(51) });
    await refreshNodeForkSchedule(42161, ['https://a'], { now: NOW });
    rpc({ eth_config: nitro, [OWNER]: scheduled(0, 0), [SYS]: running(51) });
    await refreshNodeForkSchedule(42161, ['https://a'], { now: NOW + 7 * 3600_000 });
    expect(nodeForkMentions({ now: NOW + 7 * 3600_000 })).toEqual([]);
  });

  it('keeps a known upgrade when the running version cannot be read', async () => {
    rpc({ eth_config: nitro, [OWNER]: scheduled(61, AT), [SYS]: running(51) });
    await refreshNodeForkSchedule(42161, ['https://a'], { now: NOW });
    rpc({ eth_config: nitro, [OWNER]: scheduled(0, 0), [SYS]: new Error('rate limited') });
    await refreshNodeForkSchedule(42161, ['https://a'], { now: NOW + 7 * 3600_000 });
    expect(nodeForkMentions({ now: NOW + 7 * 3600_000 }).map((m) => m.enrichment.fork.name)).toEqual(['ArbOS 61']);
  });

  it('keeps a completed upgrade in the history when the next one is scheduled', async () => {
    const t1 = Date.parse('2026-12-01T12:00:00Z');
    const t2 = Date.parse('2026-12-02T12:00:00Z');
    const NEXT = AT + 30 * 86400;
    rpc({ eth_config: nitro, [OWNER]: scheduled(61, AT), [SYS]: running(51) });
    await refreshNodeForkSchedule(42161, ['https://a'], { now: NOW });
    rpc({ eth_config: nitro, [OWNER]: scheduled(0, 0), [SYS]: running(61) });
    await refreshNodeForkSchedule(42161, ['https://a'], { now: t1 });
    rpc({ eth_config: nitro, [OWNER]: scheduled(62, NEXT), [SYS]: running(61) });
    await refreshNodeForkSchedule(42161, ['https://a'], { now: t2 });
    expect(nodeForkMentions({ now: t2 }).map((m) => [m.enrichment.fork.name, m.enrichment.fork.state])).toEqual([
      ['ArbOS 61', 'completed'], ['ArbOS 62', 'scheduled']
    ]);
  });

  it('ignores an endpoint behind the tip that still runs an older version', async () => {
    rpc({ eth_config: nitro, [OWNER]: scheduled(61, AT), [SYS]: running(51) });
    await refreshNodeForkSchedule(42161, ['https://a'], { now: NOW });
    const later = Date.parse('2026-12-01T12:00:00Z');
    rpc({ eth_config: nitro, [OWNER]: scheduled(0, 0), [SYS]: running(61) });
    await refreshNodeForkSchedule(42161, ['https://a'], { now: later });
    rpc({ eth_config: nitro, [OWNER]: scheduled(0, 0), [SYS]: running(51) });
    const lagging = await refreshNodeForkSchedule(42161, ['https://b'], { now: later + 7 * 3600_000 });
    expect(lagging.arbos).toMatchObject({ version: 61, upgrades: [{ version: 61, completedAt: later }] });
    expect(nodeForkMentions({ now: later + 7 * 3600_000 })[0].enrichment.fork.state).toBe('completed');
  });

  it('asks a node without eth_config at the fixed precompiles, for its own chain only', async () => {
    rpc({ eth_config: new Error('method not found'), [OWNER]: scheduled(51, AT), [SYS]: running(40), eth_chainId: '0xa4b1' });
    expect(await refreshNodeForkSchedule(42161, ['https://a'], { now: NOW })).toMatchObject({ arbos: { version: 40, upgrades: [{ version: 51, activationTime: AT }] } });
    expect(nodeForkMentions({ now: NOW }).map((m) => m.enrichment.fork.name)).toEqual(['ArbOS 51']);
    // The same answer from an endpoint serving another chain is not this chain's.
    expect(await refreshNodeForkSchedule(42170, ['https://a'], { now: NOW })).toMatchObject({ unsupported: true });
  });

  it('does not ask a chain that is not Arbitrum for ArbOS', async () => {
    jsonRpcCall.mockResolvedValueOnce(chapel);
    await refreshNodeForkSchedule(97, ['https://b'], { now: NOW });
    expect(jsonRpcCall).toHaveBeenCalledTimes(1);
  });
});
