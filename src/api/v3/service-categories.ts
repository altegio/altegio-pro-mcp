/** Service categories of a location in API v3. */
import { listV3, type V3Envelope, type V3Transport } from './http.js';

export interface V3ServiceCategory {
  id: number;
  name: string;
  /** Display order, higher first; the list itself goes by id. */
  weight: number;
  /** The chain that manages the category; null for the location's own one. */
  chain_id: number | null;
}

/** One page of the list, by id. */
export function listServiceCategories(
  client: V3Transport,
  locationId: number,
  page: { cursor?: string | undefined; page_size: number }
): Promise<V3Envelope<V3ServiceCategory>> {
  return listV3<V3ServiceCategory>(
    client,
    'listServiceCategories',
    {
      path: { location_id: locationId },
      query: { limit: page.page_size, cursor: page.cursor },
    },
    'list service categories'
  );
}
