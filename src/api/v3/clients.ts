/** The client base of a location in API v3. */
import { listV3, type V3Envelope, type V3Transport } from './http.js';

/** A client as the list returns it; the tools use these fields of it. */
export interface V3Client {
  id: number;
  name: string | null;
  surname: string | null;
  patronymic: string | null;
  phone: string | null;
  /** Fields sent as `null` because the signed-in user may not see them. */
  redacted_fields: string[];
}

/**
 * One page of the clients with `query` in the name, surname or patronymic, by
 * id. Each field is matched on its own: "Ann Smith" finds only a card that
 * keeps both in one field.
 */
export function listClients(
  client: V3Transport,
  locationId: number,
  search: { query: string; limit: number; cursor?: string | undefined }
): Promise<V3Envelope<V3Client>> {
  return listV3<V3Client>(
    client,
    'listClients',
    {
      path: { location_id: locationId },
      query: {
        query: search.query,
        limit: search.limit,
        cursor: search.cursor,
      },
    },
    'look up a client'
  );
}
