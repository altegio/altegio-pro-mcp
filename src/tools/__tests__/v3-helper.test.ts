/**
 * The test helper fails a tool that sends what its binding does not declare:
 * a binding nobody checks would let the coverage tests pass on paper.
 */
import { z } from 'zod';
import { callV3, type V3Call } from '../../api/v3/http.js';
import type { V3OperationId } from '../../api/v3/operations.js';
import { v3Mapping, type ApiMapping } from '../api-mapping.js';
import { defineTool, type DefinedTool } from '../factory.js';
import { callV3Tool } from './helpers/v3.js';

const tool = (op: V3OperationId, call: V3Call) =>
  defineTool({
    name: 'demo_call',
    category: 'Demo',
    description: 'Demo.',
    input: z.object({}),
    handler: async ({ client }) => {
      await callV3(client, op, call, 'run the demo');
      return { text: 'done' };
    },
  }) as DefinedTool;

const run = (op: V3OperationId, call: V3Call, mappings: ApiMapping[]) =>
  callV3Tool(tool(op, call), {}, [{ body: { object: 'demo' } }], { mappings });

const LOCATION = { path: { location_id: 1 } };

it('accepts what the binding declares', async () => {
  const { result } = await run(
    'listPositions',
    { ...LOCATION, query: { limit: 5 } },
    [v3Mapping('listPositions', { queryParams: ['limit'] })]
  );

  expect(result.isError).toBeUndefined();
});

it('accepts an operation served from the root of the host', async () => {
  const { result } = await run('listAccessibleResources', {}, [
    v3Mapping('listAccessibleResources'),
  ]);

  expect(result.isError).toBeUndefined();
});

it.each<[string, V3OperationId, V3Call, ApiMapping[], string]>([
  [
    'another operation',
    'listPositions',
    LOCATION,
    [v3Mapping('listResources')],
    'GET /locations/1/positions',
  ],
  [
    'no binding at all',
    'listPositions',
    LOCATION,
    [],
    'GET /locations/1/positions',
  ],
  [
    'another query parameter',
    'listPositions',
    { ...LOCATION, query: { limit: 5, cursor: 'a' } },
    [v3Mapping('listPositions', { queryParams: ['limit'] })],
    'cursor',
  ],
  [
    'another body field',
    'createPosition',
    { ...LOCATION, body: { title: 'A', description: 'B' } },
    [v3Mapping('createPosition', { bodyParams: ['title'] })],
    'description',
  ],
  [
    'another field in a body keyed by id',
    'updateTeamMemberServices',
    {
      path: { location_id: 1, team_member_id: 2 },
      body: { '7': { duration_seconds: 60 }, '8': null },
    },
    [v3Mapping('updateTeamMemberServices')],
    'duration_seconds',
  ],
])('fails on %s', async (_case, op, call, mappings, named) => {
  await expect(run(op, call, mappings)).rejects.toThrow(named);
});
