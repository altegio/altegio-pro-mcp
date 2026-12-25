/**
 * A machine caller that acts with the server's own user token, end to end:
 * from the headers the proxy signs to the requests Altegio receives.
 *
 * `altegio-client.test.ts` pins the rules in the API client. This pins what
 * they rest on: the caller's name counts only in a signed request, and the
 * rules hold on the full surface under a full grant.
 */
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  jest,
} from '@jest/globals';
import { createHmac } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ConfigLoader } from '../config/schema.js';
import { createApp } from '../http-server.js';
import { createLogger } from '../utils/logger.js';
import { UpstreamRateGate } from '../utils/upstream-budget.js';

const KEY = '0123456789abcdef0123456789abcdef';
const ENV = {
  MCP_HTTP_MODE: 'hosted',
  MCP_PROXY_BACKEND_KEY: KEY,
  ALTEGIO_USER_TOKEN: 'server-user-token',
  ALTEGIO_USER_TOKEN_CALLERS: 'agent',
};
const AGENT = {
  'x-mcp-auth-kind': 'machine',
  'x-mcp-auth-machine-name': 'agent',
  'x-mcp-auth-scope': 'mcp:pro:read mcp:pro:write',
};
const LOCATION = { 'x-altegio-company-id': '4564' };
const READ = {
  name: 'settings_get_appointment_calendar',
  arguments: { location_id: 4564 },
};

describe('a machine caller acting with the server token, end to end', () => {
  const nativeFetch = global.fetch;
  let server: Server;
  let origin: string;
  let upstream: Array<{ method: string; url: string; authorization: string }>;

  beforeAll(async () => {
    process.env.CREDENTIALS_DIR = mkdtempSync(join(tmpdir(), 'altegio-agent-'));
    Object.assign(process.env, ENV);
    server = createApp().app.listen(0);
    await new Promise<void>((resolve) => server.once('listening', resolve));
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  beforeEach(() => {
    upstream = [];
    jest.spyOn(global, 'fetch').mockImplementation(async (input, init) => {
      upstream.push({
        method: init?.method ?? 'GET',
        url: String(input),
        authorization: new Headers(init?.headers).get('authorization') ?? '',
      });
      return new Response(JSON.stringify({ success: true, data: {} }), {
        headers: { 'content-type': 'application/json' },
      });
    });
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  afterAll(async () => {
    await new Promise((resolve) => server.close(resolve));
    rmSync(process.env.CREDENTIALS_DIR ?? '', { recursive: true, force: true });
    for (const name of ['CREDENTIALS_DIR', ...Object.keys(ENV)]) {
      delete process.env[name];
    }
  });

  /** One `tools/call`, signed the way the proxy signs it. */
  const call = async (
    headers: Record<string, string>,
    params: unknown = READ,
    {
      path = '/mcp',
      key = KEY,
      at = origin,
    }: { path?: string; key?: string; at?: string } = {}
  ) => {
    const seconds = Math.floor(Date.now() / 1000);
    const canonical = [
      'mcp-proxy-auth/v1',
      seconds,
      'POST',
      path,
      ...Object.entries(headers)
        .filter(([name]) => name.startsWith('x-mcp-auth-'))
        .sort(([a], [b]) => (a < b ? -1 : 1))
        .map(([name, value]) => `${name}:${value}`),
    ].join('\n');
    const mac = createHmac('sha256', key).update(canonical).digest('hex');
    const response = await nativeFetch(`${at}${path}`, {
      method: 'POST',
      headers: {
        accept: 'application/json, text/event-stream',
        'content-type': 'application/json',
        'x-mcp-proxy-auth': `v1:${seconds}:${mac}`,
        ...headers,
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params,
      }),
    });
    return { status: response.status, body: await response.text() };
  };

  it.each([
    ['/mcp', READ],
    ['/mcp/readonly', READ],
    [
      '/mcp/readonly',
      {
        name: 'api_call_operation',
        arguments: {
          operation_id: 'list_team_members',
          params: { location_id: 4564 },
        },
      },
    ],
  ])(
    'reads the location it names with the server token on %s: %j',
    async (path, params) => {
      const { status, body } = await call({ ...AGENT, ...LOCATION }, params, {
        path,
      });
      expect(status).toBe(200);
      expect(body).not.toContain('"isError":true');
      expect(body).not.toContain(ENV.ALTEGIO_USER_TOKEN);
      expect(upstream.length).toBeGreaterThan(0);
      for (const request of upstream) {
        expect(request).toMatchObject({
          method: 'GET',
          url: expect.stringContaining('/locations/4564'),
          authorization: 'Bearer test-partner-token, User server-user-token',
        });
      }
    }
  );

  it('logs the location it read with the server token, and no other', async () => {
    const log = jest.spyOn(createLogger('tool-calls'), 'info');
    const agent = { ...AGENT, ...LOCATION };
    await call(agent);
    expect(log.mock.lastCall?.[0]).toMatchObject({
      event: 'tool_call',
      outcome: 'success',
      location_ids: [4564],
    });
    // A caller with a token of its own can open only what that token opens.
    await call({ ...agent, 'x-altegio-user-token': 'own-token' });
    expect(log.mock.lastCall?.[0]).toMatchObject({ outcome: 'success' });
    expect(log.mock.lastCall?.[0]).not.toHaveProperty('location_ids');
    // A refused call read nothing, so its line names nothing.
    await call(agent, {
      name: 'api_call_operation',
      arguments: {
        operation_id: 'list_team_members',
        params: { location_id: 4564, company_id: 999 },
      },
    });
    expect(log.mock.lastCall?.[0]).toMatchObject({ outcome: 'error' });
    expect(log.mock.lastCall?.[0]).not.toHaveProperty('location_ids');
    // Nor did one that the request window never let out.
    jest
      .spyOn(UpstreamRateGate.prototype, 'admit')
      .mockRejectedValueOnce(new Error('no room'));
    await call(agent);
    expect(log.mock.lastCall?.[0]).toMatchObject({ outcome: 'error' });
    expect(log.mock.lastCall?.[0]).not.toHaveProperty('location_ids');
    jest
      .mocked(global.fetch)
      .mockResolvedValue(new Response(null, { status: 500 }));
    await call(agent);
    expect(log.mock.lastCall?.[0]).toMatchObject({
      outcome: 'error',
      location_ids: [4564],
    });
  });

  it.each<[string, Record<string, string>, unknown]>([
    [
      'another machine',
      { ...AGENT, ...LOCATION, 'x-mcp-auth-machine-name': 'other' },
      READ,
    ],
    [
      'a person who signed in under the name of the machine',
      {
        ...AGENT,
        ...LOCATION,
        'x-mcp-auth-kind': 'user',
        'x-mcp-auth-email': 'agent',
      },
      READ,
    ],
    ['a request that names no location', AGENT, READ],
    [
      'a request that names its location badly',
      { ...AGENT, 'x-altegio-company-id': 'all' },
      READ,
    ],
    [
      'a location the request did not name',
      { ...AGENT, 'x-altegio-company-id': '999' },
      READ,
    ],
    [
      'an operation that cannot be confined to a location',
      { ...AGENT, ...LOCATION },
      {
        name: 'api_call_operation',
        arguments: { operation_id: 'get_location_list', params: {} },
      },
    ],
    [
      'an operation that names a second location',
      { ...AGENT, ...LOCATION },
      {
        name: 'api_call_operation',
        arguments: {
          operation_id: 'list_team_members',
          params: { location_id: 4564, company_id: 999 },
        },
      },
    ],
    [
      'the profile of the server user',
      { ...AGENT, ...LOCATION },
      { name: 'users_get_current', arguments: {} },
    ],
  ])('sends nothing for %s', async (_case, headers, params) => {
    const { status, body } = await call(headers, params);
    expect(status).toBe(200);
    expect(body).toContain('"isError":true');
    expect(upstream).toEqual([]);
  });

  it('sends no write, even on the full surface under a full grant', async () => {
    const { body } = await call(
      { ...AGENT, ...LOCATION },
      {
        name: 'clients_update',
        arguments: { location_id: 4564, client_id: 1, name: 'New name' },
      }
    );
    expect(body).toContain('only reads');
    expect(upstream.filter(({ method }) => method !== 'GET')).toEqual([]);
  });

  it.each<[string, Record<string, string>]>([
    ['signed with another key', {}],
    ['not signed', { 'x-mcp-proxy-auth': '' }],
  ])('refuses the name of the machine when it is %s', async (_case, extra) => {
    const forged = await call({ ...AGENT, ...LOCATION, ...extra }, READ, {
      key: 'f'.repeat(32),
    });
    expect(forged.status).toBe(401);
    expect(upstream).toEqual([]);
  });

  it('gives the token to no name in local mode, where nothing is signed', async () => {
    process.env.MCP_HTTP_MODE = 'local';
    delete process.env.MCP_PROXY_BACKEND_KEY;
    ConfigLoader.getInstance().reset();
    const local = createApp().app.listen(0, '127.0.0.1');
    try {
      await new Promise<void>((resolve) => local.once('listening', resolve));
      const { port } = local.address() as AddressInfo;
      const { status, body } = await call({ ...AGENT, ...LOCATION }, READ, {
        at: `http://127.0.0.1:${port}`,
      });
      expect(status).toBe(200);
      expect(body).toContain('"isError":true');
      expect(upstream).toEqual([]);
    } finally {
      await new Promise((resolve) => local.close(resolve));
      Object.assign(process.env, ENV);
      ConfigLoader.getInstance().reset();
    }
  });
});
