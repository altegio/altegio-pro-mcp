/** Team members of a location in API v3. */
import { AltegioApiError, failureOf } from '../../utils/errors.js';
import type { ApiFailure } from '../failure.js';
import { DELETE_NOT_FOUND } from './errors.js';
import {
  callV3,
  listUnpagedV3,
  listV3,
  type V3Envelope,
  type V3Transport,
} from './http.js';

const NO_TEAM_MEMBER =
  'No such team member at this location: deleted, or the id is wrong.';

/**
 * API v3 reads team members only for a user who may open the team member
 * settings of the location (`SettingsMasterAccess` in biz.erp); API v1 listed
 * them without it. Agents retried this refusal in a loop.
 */
const READ_FORBIDDEN =
  'The signed-in Altegio user may not open the team member settings of this location, and API v3 needs that right to read team members. Retrying gives the same answer: ask a location owner to grant the right in Altegio, or go on without team members. Reconnecting does not help.';

export interface V3TeamMember {
  id: number;
  name: string;
  specialization: string;
  position_id: number | null;
  online_booking_enabled: boolean;
  /** Whether the team member is in the work schedule of the location. */
  is_schedulable: boolean;
  /** Last working day, `YYYY-MM-DD`; null while employed. */
  dismissal_date: string | null;
}

/** One page of the working team members, by id. */
export function listTeamMembers(
  client: V3Transport,
  locationId: number,
  page: { cursor?: string | undefined; page_size: number }
): Promise<V3Envelope<V3TeamMember>> {
  return listV3<V3TeamMember>(
    client,
    'listTeamMembers',
    {
      path: { location_id: locationId },
      query: { limit: page.page_size, cursor: page.cursor },
    },
    'list team members',
    { forbidden: READ_FORBIDDEN }
  );
}

export interface TeamMemberFields {
  name: string;
  specialization: string;
  /** In the work schedule, which takes a seat in the license. No default. */
  is_schedulable: boolean;
  /** Only with `is_schedulable: true`. */
  position_id?: number;
}

/**
 * A location where everybody is in the work schedule. "Correct the field"
 * would have the agent send true, a paid seat the owner has just declined.
 */
function refusedSchedulable({ errors }: ApiFailure): string | undefined {
  return errors.some(({ pointer }) => pointer === '/is_schedulable')
    ? 'Nothing was created: in this location every team member is in the work schedule, which takes a paid seat in the license. Ask the location owner before creating this one with is_schedulable=true.'
    : undefined;
}

/**
 * Create a team member. A 409 has two causes with one code, no free seat and
 * another creation in progress, so only Altegio's own words name it.
 */
export function createTeamMember(
  client: V3Transport,
  locationId: number,
  body: TeamMemberFields
): Promise<V3TeamMember> {
  return callV3<V3TeamMember>(
    client,
    'createTeamMember',
    { path: { location_id: locationId }, body: { ...body } },
    'create the team member',
    { invalid: refusedSchedulable }
  );
}

/** One team member, a dismissed one too. */
export function getTeamMember(
  client: V3Transport,
  locationId: number,
  teamMemberId: number
): Promise<V3TeamMember> {
  return callV3<V3TeamMember>(
    client,
    'getTeamMember',
    { path: { location_id: locationId, team_member_id: teamMemberId } },
    'read the team member',
    { notFound: NO_TEAM_MEMBER, forbidden: READ_FORBIDDEN }
  );
}

/**
 * Delete a team member. When that takes a user's access to the location away,
 * Altegio asks for `team_members:manage_access`, which this server does not
 * request: no new consent can grant it.
 */
export function deleteTeamMember(
  client: V3Transport,
  locationId: number,
  teamMemberId: number
): Promise<void> {
  return callV3<void>(
    client,
    'deleteTeamMember',
    { path: { location_id: locationId, team_member_id: teamMemberId } },
    'delete the team member',
    {
      notFound: DELETE_NOT_FOUND,
      missingScope: {
        'team_members:manage_access':
          "This team member has a login to Altegio, and deleting them would take that access away, which this connection may not do. Ask the user to revoke the team member's access in Altegio first, then retry. Reconnecting does not help.",
      },
    }
  );
}

/** Altegio answers both cases alike and names no position. */
const LINKS_FORBIDDEN =
  'Either the position of the team member fixes their services, and then services are changed for the position in Altegio, or the signed-in user may not edit services of team members. Ask the user which it is; reconnecting does not help.';

/** What to set on a link; a flag left out stays, but a new link needs both. */
export interface ServiceLinkPatch {
  /** Not for a package: its duration follows from the services in it. */
  duration_seconds?: number;
  online_booking_enabled?: boolean;
  digital_schedule_booking_enabled?: boolean;
}

export interface V3ServiceLink {
  service_id: number;
  /** Null for a package. */
  duration_seconds: number | null;
  online_booking_enabled: boolean;
  digital_schedule_booking_enabled: boolean;
}

function isServiceLink(row: unknown): row is V3ServiceLink {
  const link = row as Partial<V3ServiceLink> | null | undefined;
  return (
    typeof link?.service_id === 'number' &&
    (link.duration_seconds === null ||
      typeof link.duration_seconds === 'number') &&
    typeof link.online_booking_enabled === 'boolean' &&
    typeof link.digital_schedule_booking_enabled === 'boolean'
  );
}

/**
 * Altegio refuses the whole request for one link, and names the link itself
 * or a field its kind does not have: no argument to correct.
 */
function refusedLinks({ errors }: ApiFailure): string | undefined {
  const pointers = errors.map(({ pointer }) => pointer ?? '');
  if (pointers.some((pointer) => pointer.endsWith('/duration_seconds'))) {
    return 'Nothing was changed. A package has no duration of its own for a team member: it follows from the services in it.';
  }
  return pointers.length > 0 && pointers.every((p) => /^\/\d+$/.test(p))
    ? 'Nothing was changed: Altegio refused the link for the reason below. A team member who is dismissed or outside the work schedule takes no services until that is changed in Altegio.'
    : undefined;
}

/** Whether a change was refused because there is no link to change. */
export function isMissingLink(error: unknown): boolean {
  return (
    failureOf(error)?.errors.some(
      ({ code, pointer }) =>
        code === 'missing_field' && pointer?.endsWith('/online_booking_enabled')
    ) ?? false
  );
}

/**
 * Create or change links of a team member to services, all or none. The answer
 * is matched by service id: one without a link that was sent does not prove
 * the change.
 */
export async function updateServiceLinks(
  client: V3Transport,
  locationId: number,
  teamMemberId: number,
  links: ReadonlyMap<number, ServiceLinkPatch>
): Promise<Map<number, V3ServiceLink>> {
  const rows = await listUnpagedV3<unknown>(
    client,
    'updateTeamMemberServices',
    {
      path: { location_id: locationId, team_member_id: teamMemberId },
      body: Object.fromEntries(links),
    },
    'link the team member to services',
    {
      notFound: NO_TEAM_MEMBER,
      forbidden: LINKS_FORBIDDEN,
      invalid: refusedLinks,
    }
  );
  const saved = new Map(
    rows.filter(isServiceLink).map((link) => [link.service_id, link])
  );
  if ([...links.keys()].some((id) => !saved.has(id))) {
    throw new AltegioApiError(
      'Altegio answered without the links that were sent.',
      200
    );
  }
  return saved;
}

/** Remove the link to a service; also succeeds when there is none. */
export async function unlinkServiceFromTeamMember(
  client: V3Transport,
  locationId: number,
  teamMemberId: number,
  serviceId: number
): Promise<void> {
  await callV3(
    client,
    'updateTeamMemberServices',
    {
      path: { location_id: locationId, team_member_id: teamMemberId },
      // A merge patch keyed by service id: null removes the link.
      body: { [String(serviceId)]: null },
    },
    'unlink the team member from the service',
    {
      notFound: NO_TEAM_MEMBER,
      forbidden: LINKS_FORBIDDEN,
    }
  );
}

/** The most days one request for a schedule covers, both ends included. */
export const MAX_SCHEDULE_DAYS = 92;

/** Working hours, `HH:MM` local time of the location; `to` may be `24:00`. */
export interface V3WorkInterval {
  from: string;
  to: string;
}

export interface V3ScheduleDay {
  date: string;
  /** Empty is a day off. */
  intervals: V3WorkInterval[];
}

const NO_SCHEDULE =
  'No such team member at this location, or the signed-in user may not see their schedule.';

/**
 * The working schedule for a range of at most `MAX_SCHEDULE_DAYS`, in date
 * order. Days the signed-in user may not look back to are left out.
 */
export async function getTeamMemberSchedule(
  client: V3Transport,
  locationId: number,
  teamMemberId: number,
  range: { date_from: string; date_to: string }
): Promise<V3ScheduleDay[]> {
  const { days } = await callV3<{ days: V3ScheduleDay[] }>(
    client,
    'getTeamMemberSchedule',
    {
      path: { location_id: locationId, team_member_id: teamMemberId },
      query: { date_from: range.date_from, date_to: range.date_to },
    },
    'read the schedule',
    { notFound: NO_SCHEDULE }
  );
  return days;
}

/** The most dates one change of a schedule holds. */
export const MAX_SCHEDULE_CHANGES = 100;

/**
 * Change the working schedule by date: the intervals replace the whole day,
 * `null` clears it, and a date left out stays. One bad date refuses them all.
 */
export function updateTeamMemberSchedule(
  client: V3Transport,
  locationId: number,
  teamMemberId: number,
  days: Record<string, { intervals: V3WorkInterval[] } | null>
): Promise<void> {
  return callV3<void>(
    client,
    'updateTeamMemberSchedule',
    {
      path: { location_id: locationId, team_member_id: teamMemberId },
      body: days,
    },
    'change the schedule',
    { notFound: NO_SCHEDULE }
  );
}
