import { describe, it, expect, vi, afterEach } from 'vitest';
import { adminPortEnabled } from '../../src/http/adminApp.js';

const KEYS = ['ADMIN_PORT', 'ADMIN_HOST', 'ADMIN_TOKEN', 'PORT', 'MCP_PORT'];
const saved = Object.fromEntries(KEYS.map(k => [k, process.env[k]]));

async function load(env) {
  for (const k of KEYS) delete process.env[k];
  Object.assign(process.env, env);
  vi.resetModules();
  return import('../../config.js');
}

afterEach(() => {
  for (const k of KEYS) if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k];
  vi.restoreAllMocks();
});

describe('ADMIN_PORT', () => {
  it('is none by default, and 0 or an empty value says none', async () => {
    expect((await load({})).ADMIN_PORT).toBe(0);
    expect((await load({ ADMIN_PORT: '0' })).ADMIN_PORT).toBe(0);
    expect((await load({ ADMIN_PORT: ' ' })).ADMIN_PORT).toBe(0);
  });

  it('takes a port, with the token and host beside it', async () => {
    const config = await load({ ADMIN_PORT: '3002', ADMIN_HOST: '127.0.0.1', ADMIN_TOKEN: 's3cret' });
    expect(config.ADMIN_PORT).toBe(3002);
    expect(config.ADMIN_HOST).toBe('127.0.0.1');
    expect(config.ADMIN_TOKEN).toBe('s3cret');
  });

  // Read as "none", any of these would leave /reload, /export and /metrics on the public port
  // while the operator believes they moved.
  it('stops the process on a value that is not a usable port', async () => {
    const exit = vi.spyOn(process, 'exit').mockImplementation(() => { throw new Error('exit'); });
    const said = vi.spyOn(console, 'error').mockImplementation(() => {});
    for (const value of ['-1', '70000', '65536', 'abc', '3002abc', '30.02', '0x10', '+3002']) {
      await expect(load({ ADMIN_PORT: value }), value).rejects.toThrow('exit');
    }
    expect(exit).toHaveBeenCalledWith(1);
    expect(said.mock.calls.every(([line]) => line.startsWith('Invalid value for ADMIN_PORT'))).toBe(true);
  });

  it('stops the process when it is the REST or the MCP port', async () => {
    vi.spyOn(process, 'exit').mockImplementation(() => { throw new Error('exit'); });
    const said = vi.spyOn(console, 'error').mockImplementation(() => {});
    await expect(load({ ADMIN_PORT: '3000' })).rejects.toThrow('exit');
    await expect(load({ ADMIN_PORT: '3001' })).rejects.toThrow('exit');
    await expect(load({ ADMIN_PORT: '8080', PORT: '8080' })).rejects.toThrow('exit');
    expect(said.mock.calls.map(([line]) => line).join('\n')).toMatch(/not the one PORT uses[\s\S]*not the one MCP_PORT uses/);
    expect((await load({ ADMIN_PORT: '3000', PORT: '8080' })).ADMIN_PORT).toBe(3000);
  });
});

describe('adminPortEnabled', () => {
  it('is false for 0 alone and true for a port', () => {
    expect(adminPortEnabled(0)).toBe(false);
    expect(adminPortEnabled(1)).toBe(true);
    expect(adminPortEnabled(65535)).toBe(true);
  });

  it('throws for anything else, never taking it for "none"', () => {
    for (const value of [-1, 65536, 3002.5, Number.NaN, '3002', null, 'x']) {
      expect(() => adminPortEnabled(value), String(value)).toThrow(RangeError);
    }
  });
});
