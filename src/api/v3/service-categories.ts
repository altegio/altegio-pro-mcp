/** Service categories of a location in API v3. */
import {
  callV3,
  listAllV3,
  listV3,
  type V3Envelope,
  type V3Transport,
} from './http.js';
import { DELETE_NOT_FOUND } from './errors.js';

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

/** Every category of the location, for a check that has to see each of them. */
export function allServiceCategories(
  client: V3Transport,
  locationId: number
): Promise<V3ServiceCategory[]> {
  return listAllV3<V3ServiceCategory>(
    client,
    'listServiceCategories',
    { path: { location_id: locationId } },
    'check the service categories'
  );
}

/** Without `weight` Altegio gives the category the highest one, plus one. */
export function createServiceCategory(
  client: V3Transport,
  locationId: number,
  category: { name: string; weight?: number }
): Promise<V3ServiceCategory> {
  return callV3<V3ServiceCategory>(
    client,
    'createServiceCategory',
    { path: { location_id: locationId }, body: category },
    'create the service category'
  );
}

/** A field left out stays; the name of a chain category cannot change here. */
export function updateServiceCategory(
  client: V3Transport,
  locationId: number,
  categoryId: number,
  patch: { name?: string; weight?: number }
): Promise<V3ServiceCategory> {
  return callV3<V3ServiceCategory>(
    client,
    'updateServiceCategory',
    {
      path: { location_id: locationId, service_category_id: categoryId },
      body: patch,
    },
    'update the service category'
  );
}

/** Refused with 409 while the category holds services or is the chain's. */
export function deleteServiceCategory(
  client: V3Transport,
  locationId: number,
  categoryId: number
): Promise<void> {
  return callV3<void>(
    client,
    'deleteServiceCategory',
    { path: { location_id: locationId, service_category_id: categoryId } },
    'delete the service category',
    {
      notFound: DELETE_NOT_FOUND,
      conflict:
        'Altegio refused to delete the category. If it still holds services, move them with services_update or delete them with services_delete first; a category the chain manages is deleted in the chain settings.',
    }
  );
}
