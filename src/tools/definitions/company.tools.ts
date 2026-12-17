import { paginationInput, pageMetadata } from '../pagination.js';
import { z } from 'zod';
import { defineTool } from '../factory.js';
import { companiesOutput, locationUpdateOutput } from '../output-schemas.js';
import {
  sanitizeUntrusted,
  withUntrustedBlock,
  type UntrustedField,
} from '../tool-result.js';
import {
  updateLocation,
  type V3LocationUpdate,
} from '../../api/v3/locations.js';
import { ToolInputError } from '../../utils/errors.js';

/** The value as Altegio returns it after storing it. */
function asStored(value: unknown): unknown {
  // An empty text clears the field.
  if (value === '') return null;
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return value;
  }
  const { latitude, longitude } = value as Record<string, number>;
  // Eight decimals; adding 0 turns -0 into 0.
  const point = [latitude, longitude].map(
    (degrees) => Number(degrees?.toFixed(8)) + 0
  );
  return point.every((degrees) => degrees === 0) ? null : point;
}

const sameValue = (requested: unknown, observed: unknown): boolean =>
  JSON.stringify(asStored(requested)) === JSON.stringify(asStored(observed));

export const listLocationsTool = defineTool({
  name: 'locations_list',
  category: 'Location',
  description:
    'Locations the user manages — call first for a location_id; ask which one when several. Paged: follow pagination.next_page.',
  annotations: {
    title: 'List Locations',
    readOnlyHint: true,
    openWorldHint: true,
  },
  input: z.object({
    managed_only: z
      .boolean()
      .default(true)
      .describe('Deprecated; managed locations are always returned.'),
    ...paginationInput,
  }),
  outputSchema: companiesOutput,
  handler: async ({ input, client }) => {
    const locations = await client.getCompanies({
      my: 1,
      page: input.page,
      count: input.page_size,
    });

    // Name, address and phone of a location are typed by its owner.
    const lines = [
      `Found ${locations.length} ${locations.length === 1 ? 'location' : 'locations'} (managed by the user), ids: ${locations.map((c) => c.id).join(', ')}.`,
    ];
    const untrusted: UntrustedField[] = [];
    for (const c of locations) {
      untrusted.push({
        label: `location ${c.id} name`,
        value: c.title || c.public_title,
      });
      untrusted.push({ label: `location ${c.id} address`, value: c.address });
      untrusted.push({ label: `location ${c.id} phone`, value: c.phone });
    }

    return {
      text: withUntrustedBlock(lines.join('\n'), untrusted, { maxChars: 200 }),
      structuredContent: {
        items: locations.map((c) => ({
          id: c.id,
          title: c.title,
          address: c.address,
          phone: c.phone,
        })),
        pagination: pageMetadata(input, locations.length),
      },
    };
  },
});

const REMOVED = 'Removed: change it in the location settings in Altegio.';
const PASS_COORDINATES = 'Pass coordinates {latitude, longitude} instead.';

export const updateLocationTool = defineTool({
  name: 'locations_update',
  category: 'Location',
  description:
    'Update a location’s name, description (HTML), address, coordinates, phones, site or city (admin access). Omitted fields stay; null clears description, address, coordinates or site. Fields Altegio stored differently are reported unconfirmed.',
  annotations: {
    title: 'Update Location',
    destructiveHint: false,
    openWorldHint: true,
    idempotentHint: true,
  },
  verifyWith: 'locations_list',
  input: z.object({
    location_id: z.number().int().positive().describe('Location ID'),
    name: z.string().trim().min(1).max(100).optional(),
    description: z.string().nullable().optional(),
    address: z.string().max(400).nullable().optional(),
    coordinates: z
      .object({
        latitude: z.number().min(-90).max(90),
        longitude: z.number().min(-180).max(180),
      })
      .nullable()
      .optional(),
    phones: z
      .array(z.string().regex(/^\+[1-9][0-9]{1,14}$/))
      .max(4)
      .optional()
      .describe('The whole set, each as +13155550100; [] clears it.'),
    site: z.string().nullable().optional(),
    city_id: z
      .number()
      .int()
      .positive()
      .optional()
      .describe('In the country of the location.'),
  }),
  retired: {
    title: 'Pass name instead.',
    website: 'Pass site instead.',
    coordinate_lat: PASS_COORDINATES,
    coordinate_lon: PASS_COORDINATES,
    country: REMOVED,
    country_id: REMOVED,
    city: REMOVED,
    postal_code: REMOVED,
    business_type_id: REMOVED,
    short_description: REMOVED,
  },
  outputSchema: locationUpdateOutput,
  handler: async ({ input, client }) => {
    const { location_id, ...given } = input;
    const changes: V3LocationUpdate = Object.fromEntries(
      Object.entries(given).filter(([, value]) => value !== undefined)
    );
    const requestedFields = Object.keys(changes) as Array<
      keyof V3LocationUpdate
    >;
    if (requestedFields.length === 0) {
      throw new ToolInputError('Pass at least one field to change.');
    }

    // The answer is the location as stored. Reading it again could show the old
    // values: a new request may be served from a copy that lags behind.
    const location = await updateLocation(client, location_id, changes);
    const isVerified = (field: keyof V3LocationUpdate) =>
      sameValue(changes[field], location[field]);
    const verified = requestedFields.filter(isVerified);
    const unconfirmed = requestedFields.filter((field) => !isVerified(field));

    const lines = [`Location ${location_id} update request completed.`];
    if (verified.length > 0) lines.push(`Stored: ${verified.join(', ')}.`);
    if (unconfirmed.length > 0) {
      lines.push(
        `Not confirmed: ${unconfirmed.join(', ')}. Altegio accepted the request, but stores another value; do not claim they persisted.`
      );
    }
    if (unconfirmed.includes('description')) {
      lines.push(
        'Altegio cleans the HTML of a description, so it may differ from what was sent.'
      );
    }
    return {
      // The name is whatever the location now stores, which is not necessarily
      // what this call sent.
      text: withUntrustedBlock(
        lines.join('\n'),
        [{ label: 'location name as stored', value: location.name }],
        { maxChars: 200 }
      ),
      structuredContent: {
        id: location.id,
        name: sanitizeUntrusted(location.name) ?? '',
        city_id: location.city_id,
        address: sanitizeUntrusted(location.address),
        phones: location.phones,
        verification_source: 'update_response',
        requested_fields: requestedFields,
        verified_fields: verified,
        unconfirmed_fields: unconfirmed,
      },
    };
  },
});
