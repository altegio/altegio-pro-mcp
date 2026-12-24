/** The locations of the consent, and one of them in full, in API v3. */
import { callV3, listUnpagedV3, type V3Transport } from './http.js';

/** What the consent says about a location. */
export interface V3GrantedLocation {
  id: number;
  name: string;
  /** The consent may cover the location and not this chain. */
  main_chain_id: number | null;
}

/**
 * Every location the consent of this connection covers. Altegio answers for
 * the access token itself, so this needs no scope. A chain, or the developer
 * account of the person, is not a location and is left out.
 */
export async function listGrantedLocations(
  client: V3Transport
): Promise<V3GrantedLocation[]> {
  const resources = await listUnpagedV3<V3GrantedLocation & { type: string }>(
    client,
    'listAccessibleResources',
    {},
    'list the locations'
  );
  return resources
    .filter(({ type }) => type === 'location')
    .map(({ id, name, main_chain_id }) => ({ id, name, main_chain_id }));
}

export interface V3Location {
  id: number;
  name: string;
  /** HTML as typed in Altegio. */
  description: string | null;
  business_type_id: number | null;
  address: string | null;
  coordinates: { latitude: number; longitude: number } | null;
  /** E.164; a number Altegio cannot parse is left out. */
  phones: string[];
  site: string | null;
  /** IANA name, e.g. `Europe/Lisbon`. */
  timezone: string;
  /** ISO 4217; every price of the location is in it. */
  currency: string;
  country_code: string;
  city_id: number;
}

/** Read one location. Needs the `locations:read` scope. */
export function getLocationV3(
  client: V3Transport,
  locationId: number
): Promise<V3Location> {
  return callV3<V3Location>(
    client,
    'getLocation',
    { path: { location_id: locationId } },
    'read the location',
    {
      notFound:
        'No such location, or this connection may not see it: locations_list without location_id shows those it may.',
    }
  );
}

/** Merge patch: a field left out stays, `null` clears the one that allows it. */
export interface V3LocationUpdate {
  name?: string | undefined;
  description?: string | null | undefined;
  address?: string | null | undefined;
  coordinates?: V3Location['coordinates'] | undefined;
  /** An empty list clears the phones. */
  phones?: string[] | undefined;
  site?: string | null | undefined;
  city_id?: number | undefined;
}

export function updateLocation(
  client: V3Transport,
  locationId: number,
  changes: V3LocationUpdate
): Promise<V3Location> {
  return callV3<V3Location>(
    client,
    'updateLocation',
    { path: { location_id: locationId }, body: changes },
    'update the location'
  );
}
