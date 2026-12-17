/** The client base of a location in API v3. */
import { callV3, listV3, type V3Envelope, type V3Transport } from './http.js';

/** A client; the tools use these fields of it. */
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

export function getClient(
  client: V3Transport,
  locationId: number,
  clientId: number
): Promise<V3Client> {
  return callV3<V3Client>(
    client,
    'getClient',
    { path: { location_id: locationId, client_id: clientId } },
    'read the client'
  );
}

/**
 * Takes the card out of the client base. A user limited to the clients of one
 * team member gets the same 404 for a client they may not see, so the hint
 * does not claim the card is gone.
 */
export function deleteClient(
  client: V3Transport,
  locationId: number,
  clientId: number
): Promise<void> {
  return callV3<void>(
    client,
    'deleteClient',
    { path: { location_id: locationId, client_id: clientId } },
    'delete the client',
    {
      notFound:
        'Not found: the card may have been deleted earlier, the id may be wrong, or the signed-in user may only see the clients of one team member.',
    }
  );
}
