/** Positions (the roles of team members) of a location in API v3. */
import { DELETE_NOT_FOUND } from './errors.js';
import { callV3, listV3, type V3Envelope, type V3Transport } from './http.js';

export interface V3Position {
  id: number;
  title: string;
}

/** One page of the list, by id. */
export function listPositions(
  client: V3Transport,
  locationId: number,
  page: { cursor?: string | undefined; page_size: number }
): Promise<V3Envelope<V3Position>> {
  return listV3<V3Position>(
    client,
    'listPositions',
    {
      path: { location_id: locationId },
      query: { limit: page.page_size, cursor: page.cursor },
    },
    'list positions'
  );
}

export function getPosition(
  client: V3Transport,
  locationId: number,
  positionId: number
): Promise<V3Position> {
  return callV3<V3Position>(
    client,
    'getPosition',
    { path: { location_id: locationId, position_id: positionId } },
    'read the position'
  );
}

/** The position joins the chain of the location and is used only there. */
export function createPosition(
  client: V3Transport,
  locationId: number,
  position: { title: string }
): Promise<V3Position> {
  return callV3<V3Position>(
    client,
    'createPosition',
    { path: { location_id: locationId }, body: position },
    'create the position',
    {
      conflict:
        'Positions belong to a chain: this location has no active chain or is not in its main chain.',
    }
  );
}

/** Takes the position from this location; the chain keeps it. */
export function deletePosition(
  client: V3Transport,
  locationId: number,
  positionId: number
): Promise<void> {
  return callV3<void>(
    client,
    'deletePosition',
    { path: { location_id: locationId, position_id: positionId } },
    'delete the position',
    {
      notFound: DELETE_NOT_FOUND,
      conflict:
        'Working team members of this location hold the position: team_members_list shows it as position_id. Change their position in the team member settings in Altegio, then retry.',
    }
  );
}
