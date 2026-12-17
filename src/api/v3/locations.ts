/** One location in API v3. */
import { callV3, type V3Transport } from './http.js';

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
    'read the location'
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
