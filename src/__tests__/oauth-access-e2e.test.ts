/**
 * The Altegio OAuth lane end to end over the real HTTP surface: a host that
 * connected through Altegio's authorization server sends one `ag_at_` token
 * per request; the proxy passes it through as `x-altegio-user-token` and
 * nothing else about the caller. Everything below goes through `createApp()`
 * and a real MCP session.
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
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import type { Server as HttpServer } from 'node:http';
import { createApp } from '../http-server.js';
import { oauthGrantsCache } from '../auth/oauth-access.js';
import { createLogger } from '../utils/logger.js';

interface JsonRpcToolResult {
  result: {
    isError?: boolean;
    content: Array<{ text: string }>;
    structuredContent?: { next_step?: string };
  };
}

const TOKEN_A = 'ag_at_e2e_token_a';
const TOKEN_B = 'ag_at_e2e_token_b';
/** Consents without a location: a chain alone, and nothing at all. */
const TOKEN_CHAIN = 'ag_at_e2e_token_chain';
const TOKEN_EMPTY = 'ag_at_e2e_token_empty';
/** A write granted in one location and one chain, but not in the others. */
const TOKEN_PARTIAL = 'ag_at_e2e_token_partial';
/** The analytics agent's system user: a users.hash /pro still admits. */
const LEGACY_TOKEN = 'e2e-system-user-hash';

/** What Altegio says about each token: the same person, two tokens. */
const RESOURCES: Record<string, unknown[]> = {
  [TOKEN_A]: [
    {
      type: 'location',
      id: 4564,
      name: 'Salon A',
      main_chain_id: 100,
      scopes: ['locations:read', 'locations:write', 'clients:read'],
    },
    {
      type: 'location',
      id: 720441,
      name: 'Salon B',
      main_chain_id: null,
      scopes: ['locations:read'],
    },
    {
      type: 'chain',
      id: 100,
      name: 'The chain',
      main_chain_id: null,
      scopes: [
        'chain_loyalty:read',
        'chain_loyalty:configure',
        'chain_clients:read',
      ],
    },
  ],
  [LEGACY_TOKEN]: [],
  [TOKEN_CHAIN]: [
    {
      type: 'chain',
      id: 100,
      name: 'The chain',
      main_chain_id: null,
      scopes: ['chain_loyalty:read'],
    },
  ],
  [TOKEN_EMPTY]: [],
  [TOKEN_PARTIAL]: [
    {
      type: 'location',
      id: 4564,
      name: 'Salon A',
      main_chain_id: 100,
      scopes: [
        'clients:write',
        'team_members:write',
        'services:write',
        'appointments:write',
      ],
    },
    {
      type: 'location',
      id: 720441,
      name: 'Salon B',
      main_chain_id: null,
      scopes: ['clients:read'],
    },
    {
      type: 'chain',
      id: 100,
      name: 'The chain',
      main_chain_id: null,
      scopes: ['chain_loyalty:read'],
    },
    {
      type: 'chain',
      id: 200,
      name: 'Another chain',
      main_chain_id: null,
      scopes: ['chain_loyalty:configure'],
    },
  ],
  [TOKEN_B]: [
    {
      type: 'location',
      id: 4564,
      name: 'Salon A',
      main_chain_id: 100,
      scopes: ['locations:read'],
    },
  ],
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });

describe('Altegio OAuth lane, end to end', () => {
  const nativeFetch = global.fetch;
  let credentialsDir: string;
  let httpServer: HttpServer;
  let url: string;
  let upstream: Array<{ url: string; authorization: string | null }>;
  let refused: Set<string>;
  let openSessions: string[];

  beforeAll(async () => {
    credentialsDir = mkdtempSync(join(tmpdir(), 'altegio-oauth-e2e-'));
    process.env.CREDENTIALS_DIR = credentialsDir;
    const { app } = createApp();
    httpServer = app.listen(0);
    await new Promise<void>((resolve) => httpServer.once('listening', resolve));
    const { port } = httpServer.address() as AddressInfo;
    url = `http://127.0.0.1:${port}/mcp`;
  });

  beforeEach(() => {
    upstream = [];
    refused = new Set();
    openSessions = [];
    oauthGrantsCache.clear();
    jest.spyOn(global, 'fetch').mockImplementation(async (input, init) => {
      const target = String(input);
      if (!target.startsWith('https://api.alteg.io/')) {
        return nativeFetch(input, init);
      }
      const authorization = new Headers(init?.headers).get('authorization');
      const token = Object.keys(RESOURCES).find((t) =>
        authorization?.includes(t)
      );
      upstream.push({ url: target, authorization });
      if (!token || refused.has(token)) {
        return json(
          { success: false, meta: { message: 'Authorization required' } },
          401
        );
      }
      if (target.includes('/oauth/accessible-resources')) {
        return json({ object: 'list', data: RESOURCES[token] });
      }
      if (target.endsWith('/user/data')) {
        return json({ success: true, data: { id: 42, name: 'Owner' } });
      }
      if (target.includes('/api/v3/locations/4564')) {
        return json({
          id: 4564,
          object: 'location',
          name: 'Renamed',
          description: null,
          address: null,
          coordinates: null,
          phones: [],
          site: null,
          city_id: 7,
        });
      }
      if (target.includes('/chains/100/loyalty/membership_types')) {
        return json({
          success: true,
          data: {
            id: 55,
            title: 'Ten visits',
            price: 100,
            location_ids: [4564],
            services: [],
          },
        });
      }
      if (target.includes('/chains')) {
        return json({ success: true, data: [] });
      }
      return json({ success: true, data: { id: 4564, title: 'A' } });
    });
  });

  afterEach(async () => {
    await Promise.all(
      openSessions.map((sessionId) =>
        nativeFetch(url, {
          method: 'DELETE',
          headers: { 'mcp-session-id': sessionId },
        }).catch(() => undefined)
      )
    );
    jest.restoreAllMocks();
    oauthGrantsCache.clear();
  });

  afterAll(async () => {
    await new Promise<void>((resolve, reject) =>
      httpServer.close((error) => (error ? reject(error) : resolve()))
    );
    rmSync(credentialsDir, { recursive: true, force: true });
    delete process.env.CREDENTIALS_DIR;
  });

  const parseSse = async <T>(res: Response): Promise<T> => {
    const body = await res.text();
    const line = body
      .split('\n')
      .find((candidate) => candidate.startsWith('data:'));
    return JSON.parse((line ?? '').slice('data:'.length).trim()) as T;
  };

  const openSession = async (
    token: string,
    extra: Record<string, string> = {}
  ) => {
    const headers: Record<string, string> = {
      accept: 'application/json, text/event-stream',
      'content-type': 'application/json',
      'x-altegio-user-token': token,
      ...extra,
    };
    const post = (
      body: unknown,
      sessionId?: string,
      override?: Record<string, string>
    ) =>
      nativeFetch(url, {
        method: 'POST',
        headers: {
          ...headers,
          ...override,
          ...(sessionId ? { 'mcp-session-id': sessionId } : {}),
        },
        body: JSON.stringify(body),
      });
    const init = await post({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2025-11-25',
        capabilities: {},
        clientInfo: { name: 'oauth-e2e', version: '1.0.0' },
      },
    });
    expect(init.status).toBe(200);
    const sessionId = init.headers.get('mcp-session-id') as string;
    openSessions.push(sessionId);
    await parseSse(init);
    await post(
      { jsonrpc: '2.0', method: 'notifications/initialized' },
      sessionId
    );
    let nextId = 2;
    return {
      sessionId,
      call: (
        name: string,
        args: Record<string, unknown> = {},
        override?: Record<string, string>
      ) =>
        post(
          {
            jsonrpc: '2.0',
            id: nextId++,
            method: 'tools/call',
            params: { name, arguments: args },
          },
          sessionId,
          override
        ),
    };
  };

  it('signs a call of the older API with the partner token and the access token', async () => {
    const session = await openSession(TOKEN_A);
    const payload = await parseSse<JsonRpcToolResult>(
      await session.call('locations_diagnose_access', { location_id: 4564 })
    );
    expect(payload.result.isError).not.toBe(true);
    const { url: address, authorization } = upstream.at(-1)!;
    expect(address).toContain('https://api.alteg.io/api/v1/');
    expect(authorization).toBe(`Bearer test-partner-token, User ${TOKEN_A}`);
  });

  it('lists the locations of the consent with the access token alone', async () => {
    const session = await openSession(TOKEN_A);
    const before = upstream.length;
    const payload = await parseSse<JsonRpcToolResult>(
      await session.call('locations_list')
    );
    expect(payload.result.isError).not.toBe(true);
    expect(upstream.slice(before)).toEqual([
      {
        url: 'https://api.alteg.io/oauth/accessible-resources',
        authorization: `Bearer ${TOKEN_A}`,
      },
    ]);
    const { text } = payload.result.content[0]!;
    expect(text).toContain('Location 4564');
    expect(text).toContain('Salon B');
    expect(text).not.toContain('The chain');
  });

  it.each([
    ['list_locations', { my: 1, page: 1, count: 25 }],
    ['locations_list', { managed_only: true, page: 1, page_size: 25 }],
  ])('serves %s as a cached tool list calls it', async (name, args) => {
    const session = await openSession(TOKEN_A);
    const payload = await parseSse<JsonRpcToolResult>(
      await session.call(name, args)
    );
    expect(payload.result.isError).not.toBe(true);
    expect(payload.result.content[0]!.text).toContain('Location 4564');
  });

  it('refuses the details of a location outside the consent before any request', async () => {
    const session = await openSession(TOKEN_A);
    const before = upstream.length;
    const denied = await parseSse<JsonRpcToolResult>(
      await session.call('locations_list', { location_id: 999 })
    );
    expect(denied.result.isError).toBe(true);
    expect(denied.result.content[0]!.text).toContain(
      'does not include location 999'
    );
    expect(upstream).toHaveLength(before);
  });

  it.each([
    ['a chain alone', TOKEN_CHAIN],
    ['nothing', TOKEN_EMPTY],
  ])(
    'says who can grant a location when the consent covers %s',
    async (_case, token) => {
      const session = await openSession(token);
      const before = upstream.length;
      const denied = await parseSse<JsonRpcToolResult>(
        await session.call('locations_list')
      );
      expect(denied.result.isError).toBe(true);
      const { text } = denied.result.content[0]!;
      expect(text).toContain('locations:read');
      expect(text).toContain('covers no location');
      expect(text).toContain('rights in at least one location');
      expect(text).not.toContain('choose');
      expect(denied.result.structuredContent?.next_step).toContain(
        'as an Altegio user with rights in at least one location'
      );
      expect(upstream).toHaveLength(before);
    }
  );

  it('ignores the proxy scope header and refuses a write the grant lacks', async () => {
    const session = await openSession(TOKEN_A, {
      'x-mcp-auth-scope': 'mcp:pro:read mcp:pro:write',
    });
    const allowed = await parseSse<JsonRpcToolResult>(
      await session.call('locations_update', {
        location_id: 4564,
        name: 'Renamed',
      })
    );
    expect(allowed.result.isError).not.toBe(true);
    // API v3 takes the access token alone, without the partner token.
    expect(upstream.at(-1)).toEqual({
      url: 'https://api.alteg.io/api/v3/locations/4564',
      authorization: `Bearer ${TOKEN_A}`,
    });

    const before = upstream.length;
    const denied = await parseSse<JsonRpcToolResult>(
      await session.call('locations_update', {
        location_id: 720441,
        name: 'Renamed',
      })
    );
    expect(denied.result.isError).toBe(true);
    expect(denied.result.content[0]!.text).toMatch(
      /location 720441.*locations:write/
    );
    expect(upstream).toHaveLength(before);
  });

  it.each([
    [
      'a location',
      'clients_delete',
      { location_id: 720441, client_id: 5 },
      /location 720441.*clients:write/,
    ],
    [
      'a chain',
      'memberships_delete_type',
      { chain_id: 100, type_id: 55 },
      /chain 100.*chain_loyalty:configure/,
    ],
  ])(
    'refuses a deletion %s does not grant before asking anyone to confirm it',
    async (_case, name, args, said) => {
      const session = await openSession(TOKEN_PARTIAL);
      const before = upstream.length;
      const denied = await parseSse<JsonRpcToolResult>(
        await session.call(name, args)
      );
      expect(denied.result.isError).toBe(true);
      const { text } = denied.result.content[0]!;
      expect(text).toMatch(said);
      expect(text).not.toContain('confirmation_token');
      expect(upstream).toHaveLength(before);
    }
  );

  it.each([
    ['a deletion the location grants', 'clients_delete', { client_id: 5 }],
    // The rollback drops arguments it does not take: a chain among them is
    // not what the call reaches.
    [
      'a rollback with an argument it ignores',
      'onboarding_rollback_phase',
      { phase_name: 'clients', chain_id: 999 },
    ],
  ])('still asks to confirm %s', async (_case, name, args) => {
    const session = await openSession(TOKEN_PARTIAL);
    const asked = await parseSse<JsonRpcToolResult>(
      await session.call(name, { location_id: 4564, ...args })
    );
    expect(asked.result.isError).not.toBe(true);
    expect(asked.result.structuredContent).toMatchObject({
      status: 'confirmation_required',
      changed: false,
      confirmation_token: expect.any(String),
    });
  });

  it('refuses a chain outside the consent before any request', async () => {
    const session = await openSession(TOKEN_A);
    const before = upstream.length;
    const denied = await parseSse<JsonRpcToolResult>(
      await session.call('memberships_list_types', {
        chain_id: 200,
        page: 1,
        page_size: 10,
      })
    );
    expect(denied.result.isError).toBe(true);
    expect(denied.result.content[0]!.text).toContain('chain 200');
    expect(upstream).toHaveLength(before);
  });

  it('lets the executor read a granted chain and refuses another', async () => {
    const session = await openSession(TOKEN_A);
    const allowed = await parseSse<JsonRpcToolResult>(
      await session.call('api_call_operation', {
        operation_id: 'get_chain_client_by_phone_number',
        params: { chain_id: 100, phone: '+10000000000' },
      })
    );
    expect(allowed.result.isError).not.toBe(true);
    expect(upstream.some((u) => u.url.includes('/chains/100/clients'))).toBe(
      true
    );

    const before = upstream.length;
    const denied = await parseSse<JsonRpcToolResult>(
      await session.call('api_call_operation', {
        operation_id: 'get_chain_client_by_phone_number',
        params: { chain_id: 200, phone: '+10000000000' },
      })
    );
    expect(denied.result.isError).toBe(true);
    expect(denied.result.content[0]!.text).toContain('chain 200');
    expect(upstream).toHaveLength(before);
  });

  it.each([
    [
      'next to the location',
      'get_booking_user_chain_attendance_statistics',
      { location_id: 4564, client_id: 7 },
      '/chain_attendances_statistic/100',
    ],
    [
      'and only narrows it by a location',
      'get_chain_loyalty_transaction_list',
      {
        location_ids: [999],
        created_after: '2026-12-01',
        created_before: '2026-12-07',
      },
      '/chains/100/loyalty/transactions',
    ],
  ])(
    'asks for the chain when an operation names one %s',
    async (_case, operation_id, params, sent) => {
      const session = await openSession(TOKEN_A);
      const read = async (chain_id: number) =>
        parseSse<JsonRpcToolResult>(
          await session.call('api_call_operation', {
            operation_id,
            params: { ...params, chain_id },
          })
        );
      const before = upstream.length;
      const denied = await read(200);
      expect(denied.result.isError).toBe(true);
      expect(denied.result.content[0]!.text).toContain('chain 200');
      expect(upstream).toHaveLength(before);

      await read(100);
      expect(upstream).toHaveLength(before + 1);
      expect(upstream.at(-1)?.url).toContain(sent);
    }
  );

  it('confines a shared token to the location the embedding declares', async () => {
    // One token for two locations, the header naming one: the other is
    // neither listed nor readable, and no chain-level read gets through.
    const session = await openSession(TOKEN_A, {
      'x-altegio-company-id': '4564',
    });
    const listing = await parseSse<JsonRpcToolResult>(
      await session.call('locations_list')
    );
    expect(listing.result.isError).not.toBe(true);
    expect(listing.result.content[0]!.text).toContain('4564');
    expect(listing.result.content[0]!.text).not.toContain('720441');
    expect(listing.result.content[0]!.text).not.toContain('Salon B');

    const before = upstream.length;
    for (const tool of ['resources_list', 'locations_list']) {
      const hidden = await parseSse<JsonRpcToolResult>(
        await session.call(tool, { location_id: 720441 })
      );
      expect(hidden.result.isError).toBe(true);
      expect(hidden.result.content[0]!.text).toMatch(
        /confined to location 4564/
      );
    }

    const chain = await parseSse<JsonRpcToolResult>(
      await session.call('api_call_operation', {
        operation_id: 'get_chain_client_by_phone_number',
        params: { chain_id: 100, phone: '+10000000000' },
      })
    );
    expect(chain.result.isError).toBe(true);
    expect(chain.result.content[0]!.text).toMatch(/chain-level/);
    expect(upstream).toHaveLength(before);
  });

  it('confines a users.hash session to the declared location, chains included', async () => {
    const session = await openSession(LEGACY_TOKEN, {
      'x-altegio-company-id': '4564',
    });
    const before = upstream.length;
    const listing = await parseSse<JsonRpcToolResult>(
      await session.call('locations_list')
    );
    expect(listing.result.isError).toBe(true);
    expect(listing.result.content[0]!.text).toContain('old Altegio sign-in');

    const hidden = await parseSse<JsonRpcToolResult>(
      await session.call('booking_forms_list', { location_id: 720441 })
    );
    expect(hidden.result.isError).toBe(true);
    expect(hidden.result.content[0]!.text).toContain('720441');

    const chain = await parseSse<JsonRpcToolResult>(
      await session.call('api_call_operation', {
        operation_id: 'get_chain_client_by_phone_number',
        params: { chain_id: 100, phone: '+10000000000' },
      })
    );
    expect(chain.result.isError).toBe(true);
    expect(chain.result.content[0]!.text).toMatch(/chain-level/);

    const types = await parseSse<JsonRpcToolResult>(
      await session.call('memberships_list_types', {
        chain_id: 100,
        page: 1,
        page_size: 10,
      })
    );
    expect(types.result.isError).toBe(true);

    const deposits = await parseSse<JsonRpcToolResult>(
      await session.call('api_call_operation', {
        operation_id: 'get_client_account_list_by_chain',
        params: { chain_id: 100 },
      })
    );
    expect(deposits.result.isError).toBe(true);

    const cards = await parseSse<JsonRpcToolResult>(
      await session.call('api_call_operation', {
        operation_id: 'get_loyalty_card_list_by_phone',
        params: { phone: '10000000000', chain_id: 200, location_id: 4564 },
      })
    );
    expect(cards.result.isError).toBe(true);
    expect(cards.result.content[0]!.text).toMatch(/chain-level/);
    expect(upstream).toHaveLength(before);
  });

  it('refuses a membership type sold at a location outside the consent', async () => {
    const session = await openSession(TOKEN_A);
    const before = upstream.length;
    const denied = await parseSse<JsonRpcToolResult>(
      await session.call('memberships_create_type', {
        chain_id: 100,
        title: 'Ten visits',
        price: 100,
        location_ids: [4564, 999],
        services: [{ service_id: 7, visits: 10 }],
      })
    );
    expect(denied.result.isError).toBe(true);
    expect(denied.result.content[0]!.text).toContain('999');
    expect(upstream).toHaveLength(before);

    await parseSse<JsonRpcToolResult>(
      await session.call('memberships_create_type', {
        chain_id: 100,
        title: 'Ten visits',
        price: 100,
        location_ids: [4564],
        services: [{ service_id: 7, visits: 10 }],
      })
    );
    expect(
      upstream.some((u) =>
        u.url.includes('/chains/100/loyalty/membership_types')
      )
    ).toBe(true);
  });

  it('logs the call under the Altegio user, never under the token', async () => {
    const toolLog = jest.spyOn(createLogger('tool-calls'), 'info');
    const session = await openSession(TOKEN_A);
    await parseSse(await session.call('locations_list', { page_size: 1 }));
    const line = toolLog.mock.calls
      .map(([fields]) => fields as Record<string, unknown>)
      .find((fields) => fields.tool === 'locations_list');
    expect(line?.principal).toBe('altegio-user-42');
    expect(JSON.stringify(line)).not.toContain(TOKEN_A);
  });

  it('resolves a rotated token again and keeps the same person', async () => {
    const session = await openSession(TOKEN_A);
    await parseSse(await session.call('users_get_current'));
    const rotated = await parseSse<JsonRpcToolResult>(
      await session.call(
        'users_get_current',
        {},
        { 'x-altegio-user-token': TOKEN_B }
      )
    );
    expect(rotated.result.isError).not.toBe(true);
    const resolutions = upstream.filter((u) =>
      u.url.includes('/oauth/accessible-resources')
    );
    expect(resolutions.map((u) => u.authorization)).toEqual([
      `Bearer ${TOKEN_A}`,
      `Bearer ${TOKEN_B}`,
    ]);
    expect(oauthGrantsCache.get(TOKEN_A)?.userId).toBe(42);
    expect(oauthGrantsCache.get(TOKEN_B)?.userId).toBe(42);
  });

  it('challenges the next request at the door once Altegio refuses the token', async () => {
    const session = await openSession(TOKEN_A);
    refused.add(TOKEN_A);
    const failed = await parseSse<JsonRpcToolResult>(
      await session.call('locations_list')
    );
    expect(failed.result.isError).toBe(true);
    expect(failed.result.content[0]!.text).toMatch(/reconnect Altegio/);
    expect(oauthGrantsCache.get(TOKEN_A)).toBeUndefined();

    const challenged = await session.call('locations_list');
    expect(challenged.status).toBe(401);
    expect(challenged.headers.get('www-authenticate')).toContain(
      'resource_metadata='
    );
  });
});
