/**
 * Which operations of API v3 the tools use, checked against the generated
 * catalog, so the check needs no private specification. A new operation in
 * the catalog fails here until someone decides what to do with it.
 */
import catalog from '../../generated/catalog.json' with { type: 'json' };
import { V3_OPERATIONS } from '../../api/v3/operations.js';
import { allApiMappings, apiMapping } from '../api-mapping.js';
import { allToolEntries } from '../inventory.js';
import {
  isV3Tool,
  V3_EXCEPTIONS,
  V3_NO_TOOL,
  V3_OLDER_READS,
  V3_PENDING,
} from '../v3-tools.js';

interface Operation {
  source: string;
  operationId: string;
  method: string;
  path: string;
  status?: string;
}

const available = new Map(
  (catalog.operations as Operation[])
    .filter((op) => op.source === 'v3' && op.status === 'available')
    .map((op) => [op.operationId, op])
);
const bindings = allApiMappings().filter(([, m]) => m.spec === 'v3');
const migrated = [
  'clients_delete',
  'clients_lookup',
  'locations_list',
  'locations_update',
  'positions_create',
  'positions_delete',
  'positions_list',
  'resources_list',
  'schedules_create',
  'schedules_delete',
  'schedules_get',
  'schedules_update',
  'service_categories_create',
  'service_categories_delete',
  'service_categories_list',
  'service_categories_update',
  'services_create',
  'services_delete',
  'services_link_team_member',
  'services_list',
  'services_unlink_team_member',
  'services_update',
  'services_update_team_member_link',
  'team_members_create',
  'team_members_delete',
  'team_members_link_services',
  'team_members_list',
];

it('every v3 operation of the server is available under the same address', () => {
  const declared = Object.values(V3_OPERATIONS).map((op) => ({
    id: op.operationId,
    method: op.method.toUpperCase(),
    path: op.path,
  }));

  expect(declared).toEqual(
    declared.map(({ id }) => {
      const op = available.get(id);
      return { id, method: op?.method, path: op?.path };
    })
  );
});

it('every v3 binding names an available operation', () => {
  const declared = bindings.map(([tool, m]) => ({
    tool,
    id: m.operationId,
    method: m.method.toUpperCase(),
    path: m.path,
  }));

  expect(declared).toEqual(
    declared.map(({ tool, id }) => {
      const op = available.get(id);
      return { tool, id, method: op?.method, path: op?.path };
    })
  );
});

it('every available v3 operation is accounted for', () => {
  const accounted = new Set([
    ...bindings.map(([, m]) => m.operationId),
    ...V3_EXCEPTIONS.flatMap((e) => e.operations),
    ...Object.values(V3_PENDING).flatMap((p) => p.operations),
    ...Object.keys(V3_NO_TOOL),
  ]);

  expect([...available.keys()].filter((id) => !accounted.has(id))).toEqual([]);
  expect([...accounted].filter((id) => !available.has(id))).toEqual([]);
});

it('every planned move to v3 is done', () => {
  expect(V3_PENDING).toEqual({});
});

it('an operation without a tool is not used by one', () => {
  const used = new Set([
    ...bindings.map(([, m]) => m.operationId),
    ...V3_EXCEPTIONS.flatMap((e) => e.operations),
    ...Object.values(V3_PENDING).flatMap((p) => p.operations),
  ]);

  expect(Object.keys(V3_NO_TOOL).filter((id) => used.has(id))).toEqual([]);
});

it('no tool is both bound to v3 and listed as pending or excepted', () => {
  const waiting = [
    ...Object.keys(V3_PENDING),
    ...V3_EXCEPTIONS.map((e) => e.tool),
  ];
  const bound = new Set(bindings.map(([tool]) => tool));

  expect(waiting.filter((tool) => bound.has(tool))).toEqual([]);
  expect(new Set(waiting).size).toBe(waiting.length);
});

it('a tool bound to v3 has no binding to an older API left', () => {
  const older = allApiMappings().filter(
    ([tool, m]) => isV3Tool(tool) && m.spec !== 'v3'
  );

  expect(older.map(([tool, m]) => `${tool} ${m.operationId}`)).toEqual([]);
  expect(bindings.map(([tool]) => tool).filter((t) => !isV3Tool(t))).toEqual(
    []
  );
});

it('the tools moved to v3 are bound or pending', () => {
  expect(
    [
      ...Object.keys(apiMapping).filter(isV3Tool),
      ...Object.keys(V3_PENDING),
    ].sort()
  ).toEqual(migrated);
});

it('every reading tool of v3 names its older read', () => {
  const reads = allToolEntries()
    .filter((e) => isV3Tool(e.name) && e.readOnly)
    .map((e) => e.name);

  expect(Object.keys(V3_OLDER_READS).sort()).toEqual(reads.sort());
});

it('every listed tool exists', () => {
  const known = new Set(allToolEntries().map((entry) => entry.name));
  const listed = [...migrated, ...V3_EXCEPTIONS.map((e) => e.tool)];

  expect(listed.filter((tool) => !known.has(tool))).toEqual([]);
  expect(V3_EXCEPTIONS).toHaveLength(6);
});
