/** Resources of a location (cabinets, chairs, equipment) in API v3. */
import { listV3, type V3Envelope, type V3Transport } from './http.js';

export interface V3Resource {
  id: number;
  title: string;
  /** The single units of the resource, by id; appointments refer to these. */
  instances: Array<{ id: number; title: string }>;
}

/** One page of the list, by id. */
export function listResources(
  client: V3Transport,
  locationId: number,
  page: { cursor?: string | undefined; page_size: number }
): Promise<V3Envelope<V3Resource>> {
  return listV3<V3Resource>(
    client,
    'listResources',
    {
      path: { location_id: locationId },
      query: { limit: page.page_size, cursor: page.cursor },
    },
    'list resources'
  );
}
