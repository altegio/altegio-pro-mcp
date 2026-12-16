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
