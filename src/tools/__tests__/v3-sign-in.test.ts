/**
 * A connection with the old Altegio sign-in calls a tool that works through
 * API v3: it is told to sign in again, and nothing is sent — the old token
 * never goes to v3, and there is no quiet fallback to the older API.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { Server } from '@modelcontextprotocol/server';
import { AltegioClient } from '../../providers/altegio-client.js';
import { createLogger } from '../../utils/logger.js';
import { apiMapping } from '../api-mapping.js';
import { allToolEntries } from '../inventory.js';
import type { FacetKey } from '../facets.js';
import { registerTools } from '../registry.js';
import { isV3Tool } from '../v3-tools.js';
import { V3_TOKEN } from './helpers/v3.js';

const HOURS = {
  location_id: 1,
  team_member_id: 2,
  dates: ['2026-12-01'],
  intervals: [{ from: '09:00', to: '18:00' }],
};

/**
 * Valid arguments per tool, so each reaches the check instead of failing its
 * own validation. A tool bound to v3 without an entry fails the suite.
 */
const ARGUMENTS: Readonly<Record<string, Record<string, unknown>>> = {
  clients_delete: { location_id: 1, client_id: 2 },
  clients_lookup: { location_id: 1, query: 'Ann' },
  locations_list: {},
  locations_update: { location_id: 1, name: 'Demo salon' },
  positions_create: { location_id: 1, title: 'Stylist' },
  positions_delete: { location_id: 1, position_id: 2 },
  positions_list: { location_id: 1 },
  resources_list: { location_id: 1 },
  schedules_create: HOURS,
  schedules_delete: {
    location_id: 1,
    team_member_id: 2,
    dates: ['2026-12-01'],
  },
  schedules_get: {
    location_id: 1,
    team_member_id: 2,
    date_from: '2026-12-01',
    date_to: '2026-12-07',
  },
  schedules_update: HOURS,
  service_categories_create: { location_id: 1, name: 'Hair' },
  service_categories_delete: { location_id: 1, category_id: 2 },
  service_categories_list: { location_id: 1 },
  services_create: {
    location_id: 1,
    name: 'Haircut',
    category_id: 2,
    duration_seconds: 3600,
    price_min: 10,
  },
  service_categories_update: { location_id: 1, category_id: 2, weight: 3 },
  services_delete: { location_id: 1, service_id: 2 },
  services_link_team_member: {
    location_id: 1,
    service_id: 2,
    team_member_id: 3,
    duration_seconds: 3600,
  },
  services_list: { location_id: 1 },
  services_unlink_team_member: {
    location_id: 1,
    service_id: 2,
    team_member_id: 3,
  },
  services_update: { location_id: 1, service_id: 2, price_min: 10 },
  services_update_team_member_link: {
    location_id: 1,
    service_id: 2,
    team_member_id: 3,
    duration_seconds: 3600,
  },
  team_members_create: {
    location_id: 1,
    name: 'Ann',
    specialization: 'Stylist',
    is_schedulable: true,
  },
  team_members_delete: { location_id: 1, team_member_id: 2 },
  team_members_link_services: {
    location_id: 1,
    team_member_id: 2,
    service_ids: [3],
    duration_seconds: 3600,
  },
  team_members_list: { location_id: 1 },
};

/** A tool with a confirmation, a former name and a dispatcher. */
const GATED = 'services_delete';

const v3Tools = Object.keys(apiMapping).filter(isV3Tool);
const confirmed = new Set(
  allToolEntries()
    .filter((entry) => entry.requiresConfirmation)
    .map((entry) => entry.name)
);

let dir: string;
let fetched: jest.SpyInstance;
let logged: jest.SpyInstance;
const open: Array<() => Promise<void>> = [];

async function connect(
  token: string | undefined,
  facet?: FacetKey
): Promise<Client> {
  const server = new Server(
    { name: 'sign-in-test', version: '0.0.0' },
    { capabilities: { tools: {} } }
  );
  registerTools(
    server,
    new AltegioClient(
      {
        partnerToken: 'synthetic-partner',
        ...(token === undefined ? {} : { userToken: token }),
        apiBase: 'https://api.example.test/api/v1',
        retryConfig: { maxAttempts: 0 },
      },
      dir
    ),
    facet === undefined ? {} : { facet }
  );
  const client = new Client({ name: 'sign-in-test', version: '0.0.0' });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
  open.push(async () => {
    await client.close();
    await server.close();
  });
  return client;
}

async function call(
  client: Client,
  name: string,
  args: Record<string, unknown>
) {
  const result = (await client.callTool({
    name,
    arguments: args,
  })) as CallToolResult;
  return {
    result,
    text: result.content
      .map((block) => (block.type === 'text' ? block.text : ''))
      .join('\n'),
    line: logged.mock.calls.at(-1)?.[0] as Record<string, unknown>,
  };
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'altegio-sign-in-'));
  fetched = jest
    .spyOn(global, 'fetch')
    .mockRejectedValue(new Error('Unexpected network request in test'));
  logged = jest
    .spyOn(createLogger('tool-calls'), 'info')
    .mockImplementation(() => {});
});

afterEach(async () => {
  for (const close of open.splice(0)) await close();
  jest.restoreAllMocks();
  rmSync(dir, { recursive: true, force: true });
});

function expectRefused(
  tool: string,
  { result, text, line }: Awaited<ReturnType<typeof call>>
): void {
  expect(result.isError).toBe(true);
  expect(text).toContain(
    `${tool} works through Altegio API v3, and this connection uses the old Altegio sign-in. Nothing was sent to Altegio.`
  );
  expect(result.structuredContent).toMatchObject({
    next_step: expect.stringContaining('Altegio') as string,
    error: { source: 'server', http_status: null },
  });
  expect(JSON.stringify(result)).not.toContain('confirmation_token');
  expect(line).toMatchObject({
    tool,
    outcome: 'error',
    error_class: 'legacy_sign_in',
  });
  expect(fetched).not.toHaveBeenCalled();
}

describe.each(v3Tools)('%s', (tool) => {
  it('refuses the old sign-in before any request or confirmation', async () => {
    expect(ARGUMENTS[tool]).toBeDefined();
    const client = await connect('old-user-token');

    const answer = await call(client, tool, ARGUMENTS[tool]!);

    expectRefused(tool, answer);
    expect(answer.text).toContain('sign in through the browser, then retry.');
  });

  it('reports wrong arguments first', async () => {
    const client = await connect('old-user-token');

    const { result, text, line } = await call(client, tool, {
      ...ARGUMENTS[tool],
      location_id: 'x',
    });

    expect(result.isError).toBe(true);
    expect(text).toContain('location_id');
    expect(text).not.toContain('old Altegio sign-in');
    expect(line).toMatchObject({ error_class: 'validation' });
    expect(fetched).not.toHaveBeenCalled();
  });

  it('keeps the sign-in message without a token', async () => {
    const client = await connect(undefined);

    const { text } = await call(client, tool, ARGUMENTS[tool]!);

    expect(text).not.toContain('old Altegio sign-in');
    expect(fetched).not.toHaveBeenCalled();
    // Without a sign-in a confirmation names its target by id, as before.
    if (!confirmed.has(tool)) {
      expect(text).toContain('Authentication required');
    }
  });

  it('lets an Altegio OAuth sign-in through', async () => {
    const client = await connect(V3_TOKEN);

    const { text, line } = await call(client, tool, ARGUMENTS[tool]!);

    expect(text).not.toContain('old Altegio sign-in');
    expect(line.error_class).not.toBe('legacy_sign_in');
  });
});

describe('every way to a tool', () => {
  it('refuses under a former name', async () => {
    const client = await connect('old-user-token');

    expectRefused(
      GATED,
      await call(client, 'delete_service', { company_id: 1, service_id: 2 })
    );
  });

  it('refuses through a dispatcher', async () => {
    const client = await connect('old-user-token');

    expectRefused(
      GATED,
      await call(client, 'tools_call_destructive', {
        tool: GATED,
        arguments: ARGUMENTS[GATED],
      })
    );
  });

  it('does not send the caller to auth_login, which gives the old sign-in', async () => {
    const client = await connect('old-user-token', 'all');

    const answer = await call(client, GATED, ARGUMENTS[GATED]!);

    expectRefused(GATED, answer);
    expect(answer.text).toContain('auth_login gives the old sign-in too');
  });
});

it('leaves a tool of the older API alone', async () => {
  const client = await connect('old-user-token');

  const { text, line } = await call(client, 'appointments_list', {
    location_id: 1,
  });

  expect(text).not.toContain('old Altegio sign-in');
  expect(line.error_class).not.toBe('legacy_sign_in');
  expect(fetched).toHaveBeenCalled();
});
