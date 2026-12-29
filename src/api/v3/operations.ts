/**
 * The API v3 operations this server calls, spelled as the specification spells
 * them. A tool's binding (`v3Mapping` in `src/tools/api-mapping.ts`) and the
 * call itself (`callV3`) read the same entry, so a tool cannot declare one
 * operation and call another.
 */
export interface V3Operation {
  operationId: string;
  method: 'get' | 'post' | 'patch' | 'delete';
  path: string;
  /** Served from the root of the host, outside `/api/v3`. */
  root?: 'origin';
  /** The contract answers 204: success has no body. */
  noContent?: true;
}

const LOCATION = '/locations/{location_id}';
const SERVICE = `${LOCATION}/services/{service_id}` as const;
const CATEGORIES = `${LOCATION}/service_categories` as const;
const CATEGORY = `${CATEGORIES}/{service_category_id}` as const;
const TEAM_MEMBER = `${LOCATION}/team_members/{team_member_id}` as const;
const POSITION = `${LOCATION}/positions/{position_id}` as const;
const CLIENT = `${LOCATION}/clients/{client_id}` as const;

export const V3_OPERATIONS = {
  listAccessibleResources: {
    operationId: 'listAccessibleResources',
    method: 'get',
    path: '/oauth/accessible-resources',
    root: 'origin',
  },
  getLocation: { operationId: 'getLocation', method: 'get', path: LOCATION },
  updateLocation: {
    operationId: 'updateLocation',
    method: 'patch',
    path: LOCATION,
  },
  listServices: {
    operationId: 'listServices',
    method: 'get',
    path: `${LOCATION}/services`,
  },
  getService: { operationId: 'getService', method: 'get', path: SERVICE },
  createService: {
    operationId: 'createService',
    method: 'post',
    path: `${LOCATION}/services`,
  },
  updateService: {
    operationId: 'updateService',
    method: 'patch',
    path: SERVICE,
  },
  deleteService: {
    operationId: 'deleteService',
    method: 'delete',
    path: SERVICE,
    noContent: true,
  },
  listServiceCategories: {
    operationId: 'listServiceCategories',
    method: 'get',
    path: CATEGORIES,
  },
  createServiceCategory: {
    operationId: 'createServiceCategory',
    method: 'post',
    path: CATEGORIES,
  },
  updateServiceCategory: {
    operationId: 'updateServiceCategory',
    method: 'patch',
    path: CATEGORY,
  },
  deleteServiceCategory: {
    operationId: 'deleteServiceCategory',
    method: 'delete',
    path: CATEGORY,
    noContent: true,
  },
  listTeamMembers: {
    operationId: 'listTeamMembers',
    method: 'get',
    path: `${LOCATION}/team_members`,
  },
  getTeamMember: {
    operationId: 'getTeamMember',
    method: 'get',
    path: TEAM_MEMBER,
  },
  createTeamMember: {
    operationId: 'createTeamMember',
    method: 'post',
    path: `${LOCATION}/team_members`,
  },
  deleteTeamMember: {
    operationId: 'deleteTeamMember',
    method: 'delete',
    path: TEAM_MEMBER,
    noContent: true,
  },
  getTeamMemberSchedule: {
    operationId: 'getTeamMemberSchedule',
    method: 'get',
    path: `${TEAM_MEMBER}/schedule`,
  },
  updateTeamMemberSchedule: {
    operationId: 'updateTeamMemberSchedule',
    method: 'patch',
    path: `${TEAM_MEMBER}/schedule`,
    noContent: true,
  },
  updateTeamMemberServices: {
    operationId: 'updateTeamMemberServices',
    method: 'patch',
    path: `${TEAM_MEMBER}/services`,
  },
  listPositions: {
    operationId: 'listPositions',
    method: 'get',
    path: `${LOCATION}/positions`,
  },
  getPosition: { operationId: 'getPosition', method: 'get', path: POSITION },
  createPosition: {
    operationId: 'createPosition',
    method: 'post',
    path: `${LOCATION}/positions`,
  },
  deletePosition: {
    operationId: 'deletePosition',
    method: 'delete',
    path: POSITION,
    noContent: true,
  },
  listClients: {
    operationId: 'listClients',
    method: 'get',
    path: `${LOCATION}/clients`,
  },
  getClient: { operationId: 'getClient', method: 'get', path: CLIENT },
  deleteClient: {
    operationId: 'deleteClient',
    method: 'delete',
    path: CLIENT,
    noContent: true,
  },
  listResources: {
    operationId: 'listResources',
    method: 'get',
    path: `${LOCATION}/resources`,
  },
} as const satisfies Record<string, V3Operation>;

export type V3OperationId = keyof typeof V3_OPERATIONS;
