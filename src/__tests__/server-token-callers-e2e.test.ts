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
import { V3_OLDER_READS } from '../tools/v3-tools.js';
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
  /** What Altegio answers. */
  let data: unknown;

  beforeAll(async () => {
    process.env.CREDENTIALS_DIR = mkdtempSync(join(tmpdir(), 'altegio-agent-'));
    Object.assign(process.env, ENV);
    server = createApp().app.listen(0);
    await new Promise<void>((resolve) => server.once('listening', resolve));
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  beforeEach(() => {
    upstream = [];
    data = {};
    jest.spyOn(global, 'fetch').mockImplementation(async (input, init) => {
      upstream.push({
        method: init?.method ?? 'GET',
        url: String(input),
        authorization: new Headers(init?.headers).get('authorization') ?? '',
      });
      return new Response(JSON.stringify({ success: true, data }), {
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

  describe('names what the agent can do, and never a sign-in', () => {
    const agent = { ...AGENT, ...LOCATION };
    const at = { path: '/mcp/readonly' };
    const days = { date_from: '2026-12-01', date_to: '2026-12-07' };
    /**
     * What the refusal of a tool says to pass, what Altegio then gets, a row as
     * Altegio answers it and the fields the agent sees of it: the refusal must
     * promise no others.
     */
    const FOLLOWED: Record<
      string,
      [args: object, params: object, sent: string, row: object, shown: string[]]
    > = {
      clients_lookup: [
        { query: 'Ann' },
        { fullname: 'Ann' },
        '/v1/clients/4564?count=50&fullname=Ann',
        { id: 7, name: 'Ann', surname: 'Lee', phone: '+100' },
        ['id', 'name', 'surname'],
      ],
      locations_list: [
        {},
        {},
        '/v1/locations/4564?my=1',
        { id: 4564, title: 'Salon', timezone_name: 'Europe/Riga' },
        ['id', 'timezone_name', 'title'],
      ],
      positions_list: [
        {},
        {},
        '/v2/locations/4564/positions',
        { type: 'position', id: '3', attributes: { title: 'Stylist' } },
        ['id', 'title'],
      ],
      resources_list: [
        {},
        {},
        '/v1/resources/4564',
        { id: 4, title: 'Chair', instances: [{ id: 41, title: 'Chair 1' }] },
        ['id', 'title'],
      ],
      schedules_get: [
        { team_member_id: 5, ...days },
        { team_member_id: 5, ...days },
        '/v1/locations/4564/team_members/schedule?end_date=2026-12-07&start_date=2026-12-01&team_member_id=5',
        { staff_id: 5, date: '2026-12-01', slots: [{ from: '9', to: '18' }] },
        ['date', 'slots', 'team_member_id'],
      ],
      service_categories_list: [
        {},
        {},
        '/v2/locations/4564/service_categories',
        {
          type: 'service_category',
          id: '2',
          attributes: { salon_service_id: 9, title: 'Hair' },
        },
        ['id', 'title'],
      ],
      services_list: [
        {},
        { is_multi: 0 },
        '/v1/services/4564?is_multi=0',
        {
          id: 1,
          title: 'Cut',
          category_id: 2,
          price_min: 10,
          price_max: 20,
          active: 1,
          staff: [{ id: 5, seance_length: 3600 }],
        },
        ['category_id', 'id', 'price_max', 'price_min', 'title'],
      ],
      team_members_list: [
        {},
        { fired: 0 },
        '/v2/locations/4564/team_members?filter[fired]=0',
        {
          type: 'team_member',
          id: '5',
          attributes: { name: 'Anna', specialization: 'Hair', position_id: 3 },
        },
        ['id', 'name', 'position_id', 'specialization'],
      ],
    };
    const resultOf = (body: string) =>
      JSON.parse(body.slice(body.indexOf('{'))).result;

    it.each(Object.entries(V3_OLDER_READS))(
      '%s needs API v3: its refusal names the read to use and what it lacks',
      async (tool, [operation_id, named, lacks = '']) => {
        const [args, params, sent, row, shown] = FOLLOWED[tool]!;
        const refused = await call(
          agent,
          { name: tool, arguments: { location_id: 4564, ...args } },
          at
        );
        expect(refused.body).toContain('"isError":true');
        expect(resultOf(refused.body).content[0].text).toContain(
          `Call api_call_operation with operation_id="${operation_id}" and in params ${named}. ${lacks}`.trim()
        );
        expect(refused.body).not.toMatch(/reconnect|sign in/i);
        expect(upstream).toEqual([]);

        // A flag is spelled out; the agent has the other values itself.
        for (const [name, value] of Object.entries(params)) {
          expect(named).toContain(value === 0 ? `${name}=0` : name);
        }
        const read = {
          name: 'api_call_operation',
          arguments: { operation_id, params: { location_id: 4564, ...params } },
        };
        data = tool === 'locations_list' ? row : [row];
        const { isError, structuredContent } = resultOf(
          (await call(agent, read, at)).body
        );
        expect(isError).not.toBe(true);
        expect(Object.keys([structuredContent.data].flat()[0]).sort()).toEqual(
          shown
        );
        expect(
          upstream.map(({ url }) => decodeURIComponent(new URL(url).href))
        ).toEqual([`https://api.alteg.io/api${sent}`]);
      }
    );

    it('reads what the older lists lack for one team member', async () => {
      data = {
        id: 5,
        name: 'Anna',
        hidden: 0,
        fired: 1,
        is_bookable: false,
        services_links: [{ service_id: 1, length: 3600, is_online: false }],
      };
      const read = {
        operation_id: 'get_team_member',
        params: { location_id: 4564, team_member_id: 5 },
      };
      const { body } = await call(
        agent,
        { name: 'api_call_operation', arguments: read },
        at
      );
      expect(resultOf(body).structuredContent.data).toMatchObject({
        is_bookable: false,
        services_links: [{ service_id: 1, length: 3600, is_online: false }],
      });
    });

    it('does not offer such a tool next to its operation', async () => {
      for (const [name, args] of [
        ['api_describe_operation', { operation_id: 'list_team_members' }],
        ['api_search_operations', { query: 'list team members' }],
      ]) {
        const { body } = await call(agent, { name, arguments: args }, at);
        expect(body).toContain('it does not take the token');
        expect(body).not.toMatch(/team_members_list`? — prefer it/);
        expect(body).not.toMatch(/signs it in|signed-in user/);
      }
    });

    it('sends the agent for its location to a read that works', async () => {
      const read = { operation_id: 'get_location_list', params: {} };
      const { body } = await call(
        agent,
        { name: 'api_call_operation', arguments: read },
        at
      );
      expect(body).toContain('operation_id=\\"get_location\\"');
      expect(upstream).toEqual([]);
    });

    it('leaves a location it cannot inspect to the operator', async () => {
      const diagnose = async (status: number) => {
        jest.mocked(global.fetch).mockImplementation(async (input) =>
          /permissions|staff/.test(String(input)) || status === 404
            ? new Response('{}', { status })
            : new Response(JSON.stringify({ success: true, data: {} }), {
                headers: { 'content-type': 'application/json' },
              })
        );
        return (
          await call(
            agent,
            {
              name: 'locations_diagnose_access',
              arguments: { location_id: 4564 },
            },
            at
          )
        ).body;
      };
      expect(await diagnose(404)).toMatch(/Verify location_id\./);
      expect(await diagnose(403)).toMatch(/only the operator of this server/);
    });

    it.each<[string, string, number, RegExp]>([
      [
        'a tool its permissions do not cover',
        'mcp:unknown',
        200,
        /decides what this connection may read/,
      ],
      [
        'a token Altegio no longer takes',
        AGENT['x-mcp-auth-scope'],
        401,
        /is missing or no longer valid/,
      ],
      [
        'a right the user of the token lacks',
        AGENT['x-mcp-auth-scope'],
        403,
        /does not let the server's own user/,
      ],
    ])('asks nobody for access after %s', async (_case, scope, status, why) => {
      jest
        .mocked(global.fetch)
        .mockImplementation(async () => new Response('{}', { status }));
      // The second tool has advice of its own: to ask a location owner.
      for (const params of [
        READ,
        {
          name: 'analytics_get_client_visit_stats',
          arguments: { location_id: 4564, client_id: 5 },
        },
      ]) {
        const { body } = await call(
          { ...agent, 'x-mcp-auth-scope': scope },
          params,
          at
        );
        expect(body).toContain('"isError":true');
        expect(body).toMatch(why);
        expect(body).toMatch(/operator of this server/);
        expect(body).toMatch(/do not ask the user/);
        expect(body).not.toMatch(
          /re-authorise|MCP client|the app this|Ask a location owner/
        );
      }
    });

    it.each<[string, { name: string; arguments: object }, RegExp]>([
      [
        'a module the location has off',
        {
          name: 'analytics_get_forecast',
          arguments: { location_id: 4564 },
        },
        /not enabled for this location/,
      ],
      [
        'a read that serves only its own user',
        {
          name: 'api_call_operation',
          arguments: {
            operation_id: 'get_team_member_salary_period',
            params: { location_id: 4564, team_member_id: 5, ...days },
          },
        },
        /call search_team_member_period_salary/,
      ],
    ])('keeps the reason of a 403 for %s', async (_case, params, reason) => {
      jest
        .mocked(global.fetch)
        .mockImplementation(async () => new Response('{}', { status: 403 }));
      const { body } = await call(agent, params, at);
      expect(body).toContain('"isError":true');
      expect(body).toMatch(reason);
      expect(body).not.toMatch(/does not let the server's own user/);
    });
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

  /** `run` against a second server with settings of its own. */
  const withServer = async (
    env: Record<string, string>,
    run: (at: string) => Promise<void>
  ) => {
    Object.assign(process.env, env);
    ConfigLoader.getInstance().reset();
    const other = createApp().app.listen(0, '127.0.0.1');
    try {
      await new Promise<void>((resolve) => other.once('listening', resolve));
      await run(`http://127.0.0.1:${(other.address() as AddressInfo).port}`);
    } finally {
      await new Promise((resolve) => other.close(resolve));
      Object.assign(process.env, ENV);
      ConfigLoader.getInstance().reset();
    }
  };

  it('gives the token to no name in local mode, where nothing is signed', async () => {
    delete process.env.MCP_PROXY_BACKEND_KEY;
    await withServer({ MCP_HTTP_MODE: 'local' }, async (at) => {
      const { status, body } = await call({ ...AGENT, ...LOCATION }, READ, {
        at,
      });
      expect(status).toBe(200);
      expect(body).toContain('"isError":true');
      expect(upstream).toEqual([]);
    });
  });

  it('reads through API v3 once the token of the server is an OAuth one', async () => {
    const token = `ag_at_${'a'.repeat(48)}`;
    await withServer({ ALTEGIO_USER_TOKEN: token }, async (at) => {
      const reply = async (name: string, args: Record<string, unknown>) =>
        (
          await call(
            { ...AGENT, ...LOCATION },
            { name, arguments: args },
            { at }
          )
        ).body;
      const replies = [
        await reply('team_members_list', { location_id: 4564 }),
        await reply('api_describe_operation', {
          operation_id: 'list_team_members',
        }),
      ];
      expect(replies.join()).not.toContain('does not take the token');
      expect(upstream).toHaveLength(1);
      expect(upstream[0]!.url).toMatch(/\/v3\/.*4564/);
      expect(upstream[0]!.authorization).toContain(token);
    });
  });
});
