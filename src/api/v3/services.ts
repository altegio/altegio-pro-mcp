/**
 * Services of a location in API v3. Prices cross into major units here, both
 * ways, so no tool sees a `_minor` field.
 */
import {
  AltegioApiError,
  AuthenticationError,
  LegacySignInError,
} from '../../utils/errors.js';
import {
  callV3,
  listAllV3,
  listV3,
  type V3Envelope,
  type V3Transport,
} from './http.js';
import { getLocationV3 } from './locations.js';
import { knownCurrency, majorFromMinor, minorFromMajor } from './money.js';

interface V3Price {
  /** Null with a maximum is "up to"; both bounds zero is free. */
  price_min_minor: number | null;
  /** Null with a minimum is "from"; equal to the minimum is a fixed price. */
  price_max_minor: number | null;
}

/** What a team member has of their own for the service; null is none. */
export interface V3ServiceTeamMember extends V3Price {
  team_member_id: number;
  duration_seconds: number | null;
  online_booking_enabled: boolean;
}

export interface V3ServicePackage {
  exec_order: string;
  pricing_type: string;
  price_discount_percent: number;
  status: string;
  components: Array<{ id: number; service_id: number; position: number }>;
}

export interface V3Service extends V3Price {
  id: number;
  type: 'simple' | 'package';
  name: string;
  /** What clients see; equals `name` while the service has no own one. */
  online_booking_name: string;
  online_booking_description: string | null;
  /** Null when the category is not listed at this location. */
  category_id: number | null;
  /** The chain that manages the service; null for one of this location. */
  chain_id: number | null;
  duration_seconds: number;
  weight: number;
  currency: string;
  online_booking_enabled: boolean;
  team_member_ids: number[];
  /** Null for a simple service. */
  package: V3ServicePackage | null;
  /** Only when it was asked for. */
  team_members?: V3ServiceTeamMember[];
}

const NO_SERVICE =
  'No such service at this location: deleted, or the id is wrong.';

/** One page of the services, by id. */
export function listServicesV3(
  client: V3Transport,
  locationId: number,
  page: { cursor?: string | undefined; page_size: number }
): Promise<V3Envelope<V3Service>> {
  return listV3<V3Service>(
    client,
    'listServices',
    {
      path: { location_id: locationId },
      query: { limit: page.page_size, cursor: page.cursor },
    },
    'list services'
  );
}

/** One service, on request with the settings of each linked team member. */
export function getServiceV3(
  client: V3Transport,
  locationId: number,
  serviceId: number,
  include?: 'team_members'
): Promise<V3Service> {
  return callV3<V3Service>(
    client,
    'getService',
    {
      path: { location_id: locationId, service_id: serviceId },
      ...(include ? { query: { 'include[]': [include] } } : {}),
    },
    'read the service',
    { notFound: NO_SERVICE }
  );
}

/**
 * The services with these ids, by id; one the location does not list is not
 * there. The list comes by ascending id, so the read stops at the page that
 * reaches the largest one.
 */
export async function findServicesV3(
  client: V3Transport,
  locationId: number,
  ids: readonly number[]
): Promise<Map<number, V3Service>> {
  const wanted = new Set(ids);
  const largest = Math.max(...ids);
  const rows = await listAllV3<V3Service>(
    client,
    'listServices',
    { path: { location_id: locationId } },
    'read the services',
    (page) => page.some(({ id }) => id >= largest)
  );
  return new Map(
    rows.filter(({ id }) => wanted.has(id)).map((row) => [row.id, row])
  );
}

function projectPrice(price: V3Price, currency: string) {
  return {
    price_min: majorFromMinor(price.price_min_minor, currency),
    price_max: majorFromMinor(price.price_max_minor, currency),
  };
}

/** A service as the tools return it. */
export function projectServiceV3(service: V3Service) {
  return {
    id: service.id,
    type: service.type,
    name: service.name,
    online_booking_name: service.online_booking_name,
    online_booking_description: service.online_booking_description,
    category_id: service.category_id,
    chain_id: service.chain_id,
    duration_seconds: service.duration_seconds,
    weight: service.weight,
    ...projectPrice(service, service.currency),
    currency: service.currency,
    online_booking_enabled: service.online_booking_enabled,
    team_member_ids: service.team_member_ids,
  };
}

export type ServiceView = ReturnType<typeof projectServiceV3>;

/** What only a read of one service adds to it. */
export function projectServiceDetailsV3(service: V3Service) {
  return {
    package: service.package && {
      exec_order: service.package.exec_order,
      pricing_type: service.package.pricing_type,
      price_discount_percent: service.package.price_discount_percent,
      status: service.package.status,
      components: service.package.components.map(
        ({ service_id, position }) => ({ service_id, position })
      ),
    },
    team_members: (service.team_members ?? []).map((member) => ({
      team_member_id: member.team_member_id,
      duration_seconds: member.duration_seconds,
      ...projectPrice(member, service.currency),
      online_booking_enabled: member.online_booking_enabled,
    })),
  };
}

/** What a service is written with; prices in major units, null opens a bound. */
export interface ServiceFields {
  name?: string | undefined;
  online_booking_name?: string | null | undefined;
  online_booking_description?: string | null | undefined;
  category_id?: number | undefined;
  duration_seconds?: number | undefined;
  price_min?: number | null | undefined;
  price_max?: number | null | undefined;
  online_booking_enabled?: boolean | undefined;
}

/** A read a write depends on: when it fails, the answer says nothing changed. */
export async function readBeforeWrite<T>(
  read: Promise<T>,
  whatFailed: string
): Promise<T> {
  try {
    return await read;
  } catch (error) {
    // Signing in again comes first, whatever the read was for.
    if (
      error instanceof AuthenticationError ||
      error instanceof LegacySignInError
    ) {
      throw error;
    }
    const refusal = new AltegioApiError(
      `Nothing was changed: ${whatFailed}. ${error instanceof Error ? error.message : ''}`.trim(),
      error instanceof AltegioApiError ? error.statusCode : 502
    );
    refusal.cause = error;
    throw refusal;
  }
}

/**
 * The currency a price is about to be written in. Even a whole number needs
 * it: 500 is 500 minor units in JPY and 50000 in EUR. When it cannot be read,
 * nothing is written.
 */
function currencyOf(read: Promise<{ currency: string }>): Promise<string> {
  return readBeforeWrite(
    read.then(({ currency }) => knownCurrency(currency)),
    'a price is sent in the currency of the location, which could not be read'
  );
}

/** The fields as API v3 takes them: passed prices in minor units of `currency`. */
function bodyOf(
  { price_min, price_max, ...rest }: ServiceFields,
  currency: string
): Record<string, unknown> {
  return {
    ...rest,
    ...(price_min === undefined
      ? {}
      : { price_min_minor: minorFromMajor(price_min, currency, 'price_min') }),
    ...(price_max === undefined
      ? {}
      : { price_max_minor: minorFromMajor(price_max, currency, 'price_max') }),
  };
}

/** Create a simple service, after reading the currency its price is in. */
export async function createServiceV3(
  client: V3Transport,
  locationId: number,
  fields: ServiceFields
): Promise<V3Service> {
  const currency = await currencyOf(getLocationV3(client, locationId));
  return callV3<V3Service>(
    client,
    'createService',
    {
      path: { location_id: locationId },
      body: { type: 'simple', ...bodyOf(fields, currency) },
    },
    'create the service'
  );
}

/**
 * Change the passed fields of a service; null clears one. The service is read
 * first only for a price, which needs its currency.
 */
export async function updateServiceV3(
  client: V3Transport,
  locationId: number,
  serviceId: number,
  fields: ServiceFields
): Promise<V3Service> {
  const priced =
    fields.price_min !== undefined || fields.price_max !== undefined;
  const body = priced
    ? bodyOf(
        fields,
        await currencyOf(getServiceV3(client, locationId, serviceId))
      )
    : fields;
  return callV3<V3Service>(
    client,
    'updateService',
    {
      path: { location_id: locationId, service_id: serviceId },
      body,
    },
    'update the service',
    { notFound: NO_SERVICE }
  );
}

/** Delete a service. */
export function deleteServiceV3(
  client: V3Transport,
  locationId: number,
  serviceId: number
): Promise<void> {
  return callV3<void>(
    client,
    'deleteService',
    { path: { location_id: locationId, service_id: serviceId } },
    'delete the service',
    {
      notFound:
        'Not found: it may have been deleted earlier, or the id is wrong.',
    }
  );
}
