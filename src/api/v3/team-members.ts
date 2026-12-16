/** Team members of a location in API v3. */
import { callV3, listV3, type V3Envelope, type V3Transport } from './http.js';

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
    'list team members'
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
    {
      notFound:
        'No such team member at this location: deleted, or the id is wrong.',
    }
  );
}
