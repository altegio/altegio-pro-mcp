/** Positions (the roles of team members) of a location in API v3. */
import { listV3, type V3Envelope, type V3Transport } from './http.js';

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
