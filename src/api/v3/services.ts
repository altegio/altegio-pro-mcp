/**
 * Services of a location in API v3. Prices cross into major units here, both
 * ways, so no tool sees a `_minor` field.
 */
import { callV3, listV3, type V3Envelope, type V3Transport } from './http.js';
import { majorFromMinor } from './money.js';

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
