/**
 * Where each tool stands with API v3: works through it, stays on an older API
 * because v3 lacks something, or waits for its move. Together with the
 * bindings in `./api-mapping.ts` the lists cover every `available` operation
 * of v3 in the catalog, so one that appears after a rebuild fails
 * `v3-coverage.test.ts` until someone decides about it.
 */
import { apiMapping } from './api-mapping.js';

/** Whether the tool works through API v3, which takes only an OAuth sign-in. */
export function isV3Tool(name: string): boolean {
  return Object.hasOwn(apiMapping, name) && apiMapping[name]?.spec === 'v3';
}

/** A tool that stays on an older API although v3 has its operation. */
export interface V3Exception {
  tool: string;
  operations: readonly string[];
  /** What v3 lacks for this tool. */
  missing: string;
  /** When to look at it again. */
  revisit: string;
}

const CARD_FIELDS =
  'Client tags, custom fields, SMS consents and balance are not in the answer';
const BILL_OF_MATERIALS =
  'The link between a service and a team member has no bill of materials';
const MANAGE_ACCESS =
  'A team member with system access needs the team_members:manage_access scope, which is not granted to anyone yet';

export const V3_EXCEPTIONS: readonly V3Exception[] = [
  {
    tool: 'appointments_list',
    operations: ['listAppointments', 'getAppointment'],
    missing:
      'No amounts per line, service composition, payment state or tags; no filter by author, event or creation date',
    revisit: 'v3 returns these fields and takes these filters',
  },
  {
    tool: 'appointments_preview_attendance',
    operations: ['getAppointment'],
    missing:
      'Shares the appointment snapshot and the token of appointments_apply_attendance, which v3 has no operation for',
    revisit: 'v3 gets an attendance operation',
  },
  {
    tool: 'clients_get_card',
    operations: ['getClient'],
    missing: CARD_FIELDS,
    revisit: 'v3 returns these fields',
  },
  {
    tool: 'clients_list_profiles',
    operations: ['listClients'],
    missing: `${CARD_FIELDS}; no filter by id, payments or change date, and no exact total`,
    revisit: 'v3 returns these fields and takes these filters',
  },
  {
    tool: 'clients_update',
    operations: ['updateClient'],
    missing: 'Cannot write tags, custom fields or SMS consents',
    revisit: 'v3 writes these fields',
  },
  {
    tool: 'services_link_team_member',
    operations: ['updateTeamMemberServices'],
    missing: BILL_OF_MATERIALS,
    revisit: 'The link takes a bill of materials',
  },
  {
    tool: 'services_update_team_member_link',
    operations: ['updateTeamMemberServices'],
    missing: BILL_OF_MATERIALS,
    revisit: 'The link takes a bill of materials',
  },
  {
    tool: 'team_members_create',
    operations: ['createTeamMember'],
    missing: 'Cannot invite or link a user',
    revisit: 'v3 links a user to a team member',
  },
  {
    tool: 'team_members_delete',
    operations: ['deleteTeamMember'],
    missing: MANAGE_ACCESS,
    revisit: 'The scope is granted',
  },
  {
    tool: 'team_members_link_services',
    operations: ['updateTeamMemberServices'],
    missing: BILL_OF_MATERIALS,
    revisit: 'The link takes a bill of materials',
  },
  {
    tool: 'team_members_update',
    operations: ['updateTeamMember', 'dismissTeamMember'],
    missing: `${MANAGE_ACCESS}; no sort order, profile text, external id or linked user, and a dismissed team member cannot be returned`,
    revisit: 'The scope is granted and v3 writes these fields',
  },
];

/**
 * Tools that move to v3 in a later step, with the operations they will use and
 * the number of that step. Remove a tool from here when it is bound.
 */
export const V3_PENDING: Readonly<
  Record<string, { operations: readonly string[]; release: 1 | 2 | 3 | 4 }>
> = {
  clients_lookup: { operations: ['listClients'], release: 1 },
  positions_list: { operations: ['listPositions'], release: 1 },
  resources_list: { operations: ['listResources'], release: 1 },
  schedules_get: { operations: ['getTeamMemberSchedule'], release: 1 },
  service_categories_list: {
    operations: ['listServiceCategories'],
    release: 1,
  },
  team_members_list: {
    operations: ['listTeamMembers', 'getTeamMember'],
    release: 1,
  },
  services_create: { operations: ['createService'], release: 2 },
  services_list: { operations: ['listServices', 'getService'], release: 2 },
  services_update: { operations: ['getService', 'updateService'], release: 2 },
  clients_delete: { operations: ['getClient', 'deleteClient'], release: 3 },
  locations_update: {
    operations: ['getLocation', 'updateLocation'],
    release: 3,
  },
  positions_create: { operations: ['createPosition'], release: 3 },
  positions_delete: {
    operations: ['getPosition', 'deletePosition'],
    release: 3,
  },
  schedules_create: { operations: ['updateTeamMemberSchedule'], release: 3 },
  schedules_delete: { operations: ['updateTeamMemberSchedule'], release: 3 },
  schedules_update: { operations: ['updateTeamMemberSchedule'], release: 3 },
  service_categories_create: {
    operations: ['listServiceCategories', 'createServiceCategory'],
    release: 3,
  },
  service_categories_delete: {
    operations: ['listServiceCategories', 'deleteServiceCategory'],
    release: 3,
  },
  service_categories_update: {
    operations: ['listServiceCategories', 'updateServiceCategory'],
    release: 3,
  },
  services_delete: { operations: ['getService', 'deleteService'], release: 3 },
  services_unlink_team_member: {
    operations: ['getService', 'getTeamMember', 'updateTeamMemberServices'],
    release: 3,
  },
  locations_list: {
    operations: ['listAccessibleResources', 'getLocation'],
    release: 4,
  },
};

const SIGN_IN =
  'The sign-in itself: the host and the server use it, not an agent.';
const MARKETPLACE =
  'For developers of marketplace apps, not for running a location.';

/** Available operations no tool needs → why. */
export const V3_NO_TOOL: Readonly<Record<string, string>> = {
  getOAuthAuthorizationServerMetadata: SIGN_IN,
  getOAuthProtectedResourceMetadata: SIGN_IN,
  createOAuthToken: SIGN_IN,
  revokeOAuthToken: SIGN_IN,
  registerOAuthClient: SIGN_IN,
  getMe: 'Who is signed in: the server reads it from the sign-in.',
  createClient:
    'No tool creates a single client: a booking or the onboarding import does.',
  listMarketplaceApps: MARKETPLACE,
  createMarketplaceApp: MARKETPLACE,
  getMarketplaceApp: MARKETPLACE,
  updateMarketplaceApp: MARKETPLACE,
  getMarketplaceAppRedirectUris: MARKETPLACE,
  updateMarketplaceAppRedirectUris: MARKETPLACE,
  getMarketplaceAppPublication: MARKETPLACE,
  createMarketplaceAppPublication: MARKETPLACE,
  updateMarketplaceAppPublication: MARKETPLACE,
  submitMarketplaceAppPublication: MARKETPLACE,
  updateMarketplaceAppScopes: MARKETPLACE,
  getMarketplaceAppScopeCatalog: MARKETPLACE,
  listMarketplaceAppInstallations: MARKETPLACE,
  getMarketplaceAppInstallation: MARKETPLACE,
  deleteMarketplaceAppInstallation: MARKETPLACE,
  activateMarketplaceAppInstallation: MARKETPLACE,
  createMarketplaceAppInstallationPayment: MARKETPLACE,
  refundMarketplaceAppInstallationPayment: MARKETPLACE,
};
