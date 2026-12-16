/**
 * Requests to API v3: the address, the single user token, the location scope
 * and the retry rules they share with the older APIs.
 */
import { z } from 'zod';
import { callV3 } from '../../api/v3/http.js';
import { V3_OPERATIONS } from '../../api/v3/operations.js';
import { oauthGrantsCache } from '../../auth/oauth-access.js';
import { LegacySignInError } from '../../utils/errors.js';
import { v3Mapping } from '../../tools/api-mapping.js';
import { defineTool } from '../../tools/factory.js';
import type { ToolResult } from '../../tools/tool-result.js';
import {
  callV3Tool,
  V3_TOKEN,
  withV3Client,
} from '../../tools/__tests__/helpers/v3.js';
import type { AltegioClient } from '../altegio-client.js';

const EMPTY_LIST = {
  body: { object: 'list', has_more: false, next_cursor: null, data: [] },
};

const resources = (client: AltegioClient) =>
  callV3(
    client,
    'listResources',
    { path: { location_id: 1 }, query: { limit: 25 } },
    'list resources'
  );

const caught = (promise: Promise<unknown>): Promise<unknown> =>
  promise.then(
    () => undefined,
    (error: unknown) => error
  );

const failure = (client: AltegioClient, call = resources) =>
  caught(call(client));

function droppedConnection(): Error {
  return Object.assign(new TypeError('fetch failed'), {
    cause: Object.assign(new Error('closed'), { code: 'UND_ERR_SOCKET' }),
  });
}

describe('a request to API v3', () => {
  it('is signed with the user token only', async () => {
    const { sent } = await withV3Client([EMPTY_LIST], resources);

    expect(sent).toHaveLength(1);
    expect(sent[0]!.url).toBe(
      'https://api.example.test/api/v3/locations/1/resources?limit=25'
    );
    expect(sent[0]!.headers.Authorization).toBe(`Bearer ${V3_TOKEN}`);
    expect(sent[0]!.headers.Accept).toBe('application/json');
    expect(JSON.stringify(sent[0])).not.toContain('synthetic-partner');
  });

  it('reads accessible resources from the origin', async () => {
    const { sent } = await withV3Client([EMPTY_LIST], (client) =>
      callV3(client, 'listAccessibleResources', {}, 'list locations')
    );

    expect(sent[0]!.url).toBe(
      'https://api.example.test/oauth/accessible-resources'
    );
  });

  it('goes to the configured address, and to its origin for OAuth', async () => {
    const config = { apiV3Base: 'https://v3.example.test/next/v3/' };
    const list = await withV3Client([EMPTY_LIST], resources, { config });
    const grants = await withV3Client(
      [EMPTY_LIST],
      (client) =>
        callV3(client, 'listAccessibleResources', {}, 'list locations'),
      { config }
    );

    expect(list.sent[0]!.url).toBe(
      'https://v3.example.test/next/v3/locations/1/resources?limit=25'
    );
    expect(grants.sent[0]!.url).toBe(
      'https://v3.example.test/oauth/accessible-resources'
    );
  });

  it('repeats a list parameter and leaves out an unset one', async () => {
    const { sent } = await withV3Client(
      [{ body: { id: 2, object: 'service' } }],
      (client) =>
        callV3(
          client,
          'getService',
          {
            path: { location_id: 1, service_id: 2 },
            query: { 'include[]': ['team_members'], cursor: undefined },
          },
          'read a service'
        )
    );

    expect(new URL(sent[0]!.url).search).toBe('?include%5B%5D=team_members');
  });

  it('never carries an old sign-in token', async () => {
    const { result, sent } = await withV3Client([EMPTY_LIST], failure, {
      token: 'legacyhash',
    });

    expect(result).toBeInstanceOf(LegacySignInError);
    expect((result as Error).message).toContain('Nothing was sent to Altegio.');
    expect(sent).toEqual([]);
  });

  it('is not sent without a sign-in', async () => {
    const { result, sent } = await withV3Client([EMPTY_LIST], failure, {
      token: null,
    });

    expect((result as Error).name).toBe('AuthenticationError');
    expect(sent).toEqual([]);
  });

  it('is refused for a location outside the consent, before sending', async () => {
    const { result, sent } = await withV3Client([EMPTY_LIST], failure, {
      locationIds: [2],
    });

    expect((result as { statusCode?: number }).statusCode).toBe(403);
    expect(sent).toEqual([]);
  });

  it('keeps a location read free of the v1 my=1 parameter', async () => {
    const { sent } = await withV3Client(
      [{ body: { id: 1, object: 'location' } }],
      (client) =>
        callV3(client, 'getLocation', { path: { location_id: 1 } }, 'read it')
    );

    expect(sent[0]!.url).toBe('https://api.example.test/api/v3/locations/1');
  });

  it('repeats a read once after a dropped connection, never a write', async () => {
    const config = { retryConfig: { maxAttempts: 1, initialDelay: 1 } };
    const read = await withV3Client(
      [droppedConnection(), EMPTY_LIST],
      resources,
      { config }
    );
    const write = await withV3Client(
      [droppedConnection(), { body: { id: 2, object: 'service' } }],
      (client) =>
        failure(client, (c) =>
          callV3(
            c,
            'updateService',
            { path: { location_id: 1, service_id: 2 }, body: { name: 'A' } },
            'update a service'
          )
        ),
      { config }
    );

    expect(read.sent).toHaveLength(2);
    expect(write.sent).toHaveLength(1);
    expect(write.result).toBeInstanceOf(Error);
    expect(write.sent[0]).toMatchObject({
      method: 'PATCH',
      body: { name: 'A' },
    });
    expect(write.sent[0]!.headers['Content-Type']).toBe('application/json');
  });

  it('forgets a refused token', async () => {
    const grants = {
      userId: 1,
      resources: [],
      locationIds: new Set([1]),
      chainIds: new Set<number>(),
      scopes: new Set<string>(),
      fetchedAt: Date.now(),
    };
    oauthGrantsCache.set(V3_TOKEN, grants);
    try {
      await withV3Client(
        [{ status: 401, body: { code: 'invalid_token' } }],
        failure,
        { locationIds: [1] }
      );
      expect(oauthGrantsCache.get(V3_TOKEN)).toBeUndefined();
    } finally {
      oauthGrantsCache.clear();
    }
  });

  it('does not follow a redirect', async () => {
    const { result, sent } = await withV3Client(
      [
        {
          status: 307,
          headers: { location: 'https://elsewhere.example.test/' },
        },
      ],
      (client) =>
        failure(client, (c) =>
          callV3(
            c,
            'updateService',
            { path: { location_id: 1, service_id: 2 }, body: {} },
            'update a service'
          )
        )
    );

    expect(sent).toHaveLength(1);
    expect(sent[0]!.redirect).toBe('manual');
    expect((result as { failure?: unknown }).failure).toMatchObject({
      http_status: 307,
    });
  });

  it('is refused when a path id is missing', async () => {
    const { result, sent } = await withV3Client([EMPTY_LIST], (client) =>
      failure(client, (c) => callV3(c, 'listResources', {}, 'list resources'))
    );

    expect((result as Error).message).toContain('location_id');
    expect(sent).toEqual([]);
  });
});

describe('userTokenKind', () => {
  it.each([
    [null, 'none'],
    ['legacyhash', 'legacy'],
    [V3_TOKEN, 'oauth'],
  ] as const)('tells %s as %s', async (token, kind) => {
    const { result } = await withV3Client(
      [],
      async (client) => client.userTokenKind(),
      { token }
    );
    expect(result).toBe(kind);
  });
});

describe('the answer to a v3 write', () => {
  const tool = (op: 'createPosition' | 'deletePosition') =>
    defineTool({
      name: 'probe_v3_write',
      category: 'Test',
      description: 'Probe.',
      annotations: { readOnlyHint: false },
      input: z.object({}),
      handler: async ({ client }) => {
        const path: Record<string, number> =
          op === 'createPosition'
            ? { location_id: 1 }
            : { location_id: 1, position_id: 2 };
        await callV3(client, op, { path, body: undefined }, 'probe');
        return { text: 'done' };
      },
    });
  const errorOf = (result: ToolResult) =>
    (result.structuredContent as { error?: Record<string, unknown> }).error;

  it.each([
    ['an empty 201', { status: 201 }],
    ['a 201 that is not JSON', { status: 201, body: '<html>' }],
    ['a 204 the contract does not promise', { status: 204 }],
  ])('is unconfirmed after %s', async (_case, reply) => {
    const { result } = await callV3Tool(tool('createPosition'), {}, [reply], {
      mappings: [v3Mapping('createPosition')],
    });

    expect(result.isError).toBe(true);
    expect(errorOf(result)).toMatchObject({
      http_status: reply.status,
      outcome: 'unknown',
    });
  });

  it('is a success after the 204 the contract promises', async () => {
    const { result } = await callV3Tool(
      tool('deletePosition'),
      {},
      [{ status: 204 }],
      { mappings: [v3Mapping('deletePosition')] }
    );

    expect(result.isError).toBeUndefined();
  });
});

describe('V3_OPERATIONS', () => {
  it('keys every operation by its own id', () => {
    for (const [key, operation] of Object.entries(V3_OPERATIONS)) {
      expect(operation.operationId).toBe(key);
    }
  });
});
