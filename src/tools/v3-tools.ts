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

/**
 * The documented read of an older API closest to a reading tool of v3, for a
 * connection whose token v3 does not take: `api_call_operation` runs it with
 * these params. Not always the operation the catalog lists under the tool: it
 * has to name the location in its path, and the executor has to be able to send
 * it. The params keep the meaning of the tool: without them the older read
 * lists the dismissed too, has no prices or is refused. `lacks` is what the
 * tool returns and this read does not, with the read that has it.
 */
export const V3_OLDER_READS: Readonly<
  Record<string, readonly [operationId: string, params: string, lacks?: string]>
> = {
  clients_lookup: [
    'deprecated_get_client_list',
    'location_id and one of fullname, phone, email',
    'fullname finds a first name, not a surname.',
  ],
  locations_list: ['get_location', 'location_id'],
  positions_list: ['list_positions', 'location_id'],
  resources_list: [
    'get_resource_list',
    'location_id',
    'It has ids and titles only, not the single units.',
  ],
  schedules_get: [
    'get_team_member_schedule_list',
    'location_id, team_member_id, date_from and date_to',
  ],
  service_categories_list: [
    'list_service_categories',
    'location_id',
    'It has ids and titles only, in display order.',
  ],
  services_list: [
    'list_services',
    'location_id and is_multi=0, which adds prices (is_multi=1 for group events); category_id reads a part of a long list',
    'It has no duration, online booking or team members: operation_id="get_service" with location_id, service_id and category_id has them for one service; active=1 means online booking.',
  ],
  team_members_list: [
    'list_team_members',
    'location_id and fired=0, which leaves out the dismissed',
    'It does not say who takes online bookings or is in the work schedule: operation_id="get_team_member" with location_id and team_member_id says the first for one team member, dismissed too.',
  ],
};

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
> = {};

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
