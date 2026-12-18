import {
  pageMetadata,
  paginateCollection,
  paginationInput,
  type PageInput,
} from '../pagination.js';
import { z } from 'zod';
import { defineTool, type HandlerOutput } from '../factory.js';
import { locationsOutput, locationUpdateOutput } from '../output-schemas.js';
import {
  sanitizeUntrusted,
  UNTRUSTED_FIELD_MAX_CHARS,
  withUntrustedBlock,
} from '../tool-result.js';
import {
  getLocationV3,
  listGrantedLocations,
  updateLocation,
  type V3LocationUpdate,
} from '../../api/v3/locations.js';
import type { AltegioClient } from '../../providers/altegio-client.js';
import {
  hasDeclaredLocations,
  isCompanyAllowed,
} from '../../request-context.js';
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

/** Nothing to list: why, and who can change it. */
function noLocations(consentHasSome: boolean): HandlerOutput {
  // The consent has locations and the request may reach none of them.
  const [reason, nextStep] =
    consentHasSome && hasDeclaredLocations()
      ? [
          'This request is confined by X-Altegio-Company-Id to locations the Altegio consent of this connection does not cover.',
          'Tell the user that X-Altegio-Company-Id has to name a location the Altegio consent covers: the app that sends the header sets it. Do not retry before that.',
        ]
      : [
          'The Altegio consent of this connection covers no location, so no location can be read or changed.',
          // The consent screen has no list to pick from: Altegio grants every
          // location where the user holds the rights the connection asks for.
          'Ask the user to reconnect Altegio in the app this connection runs in, signed in as an Altegio user with rights in at least one location. Do not retry before that.',
        ];
  return { text: `${reason} ${nextStep}`, nextStep };
}

/** `locations_update` replaces the whole text, so a cut one must not go back. */
const DESCRIPTION_CUT =
  'The description is cut here. Do not pass it to locations_update, which replaces the whole text: edit it in Altegio.';

/** The locations of the consent this request may reach, one page of them. */
async function locationPage(
  client: AltegioClient,
  input: PageInput
): Promise<HandlerOutput> {
  const granted = await listGrantedLocations(client);
  const { items, pagination } = paginateCollection(
    granted.filter(({ id }) => isCompanyAllowed(id)),
    input
  );
  const structuredContent = {
    items: items.map(({ id, name, main_chain_id }) => ({
      id,
      name: sanitizeUntrusted(name) ?? '',
      main_chain_id,
    })),
    pagination,
  };
  const total = pagination.total ?? 0;
  if (total === 0) {
    return { ...noLocations(granted.length > 0), structuredContent };
  }
  if (items.length === 0) {
    return {
      text: `No locations on page ${input.page}: there are ${total} in all. Start again from page 1.`,
      structuredContent,
    };
  }

  const count =
    items.length === total ? String(total) : `${items.length} of ${total}`;
  const lines = [
    `${count} location(s) granted to this connection. Pass location_id to read the address, phones, time zone and currency of one:`,
    ...items.map(
      ({ id, main_chain_id }) =>
        `- Location ${id}${main_chain_id === null ? '' : ` · main chain id ${main_chain_id}`}`
    ),
  ];
  return {
    // The name of a location is typed by its owner.
    text: withUntrustedBlock(
      lines.join('\n'),
      items.map(({ id, name }) => ({
        label: `location ${id} name`,
        value: name,
      })),
      { maxChars: 200 }
    ),
    structuredContent,
  };
}

/** One location in full, in the shape of a list that holds it alone. */
async function oneLocation(
  client: AltegioClient,
  locationId: number,
  input: PageInput
): Promise<HandlerOutput> {
  if (input.page > 1) {
    throw new ToolInputError(
      'Pass location_id or page, not both: location_id reads one location, page continues the list.'
    );
  }
  const location = await getLocationV3(client, locationId);
  const { id, coordinates, phones, timezone, currency } = location;
  const { country_code, city_id, business_type_id } = location;
  const cut =
    (sanitizeUntrusted(location.description, { maxChars: Infinity }) ?? '')
      .length > UNTRUSTED_FIELD_MAX_CHARS;
  const facts = [
    `Location ${id}`,
    `time zone ${timezone}`,
    `currency ${currency}`,
    `country ${country_code}`,
    `city id ${city_id}`,
    ...(business_type_id === null
      ? []
      : [`business type id ${business_type_id}`]),
    ...(coordinates === null
      ? []
      : [`coordinates ${coordinates.latitude}, ${coordinates.longitude}`]),
  ];
  return {
    // Its owner typed all of these.
    text: withUntrustedBlock(
      [facts.join(' · '), ...(cut ? [DESCRIPTION_CUT] : [])].join('\n'),
      [
        { label: 'name', value: location.name },
        { label: 'address', value: location.address },
        { label: 'phones', value: phones.join(', ') },
        { label: 'site', value: location.site },
        { label: 'description', value: location.description },
      ]
    ),
    ...(cut ? { nextStep: DESCRIPTION_CUT } : {}),
    structuredContent: {
      items: [
        {
          id,
          name: sanitizeUntrusted(location.name) ?? '',
          description: sanitizeUntrusted(location.description),
          address: sanitizeUntrusted(location.address),
          coordinates,
          phones,
          site: sanitizeUntrusted(location.site),
          timezone,
          currency,
          country_code,
          city_id,
          business_type_id,
        },
      ],
      pagination: pageMetadata(input, 1, 1),
    },
  };
}

const GRANTED_ONLY =
  'Omit it: only locations this connection was granted are returned.';

export const listLocationsTool = defineTool({
  name: 'locations_list',
  category: 'Location',
  description:
    'Granted locations — call first for a location_id; ask which one when several. With location_id: its address, phones, site, time zone, currency, description. Paged: follow pagination.next_page.',
  annotations: {
    title: 'List Locations',
    readOnlyHint: true,
    openWorldHint: true,
  },
  input: z.object({
    // Explained in the description: the listing budgets have no room for twice.
    location_id: z.number().int().positive().optional(),
    ...paginationInput,
  }),
  retired: {
    managed_only: GRANTED_ONLY,
    // The same flag in the former `list_locations`.
    my: GRANTED_ONLY,
  },
  harmless: { managed_only: true, my: 1 },
  outputSchema: locationsOutput,
  handler: ({ input: { location_id, ...page }, client }) =>
    location_id === undefined
      ? locationPage(client, page)
      : oneLocation(client, location_id, page),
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
  verifyArgument: 'location_id',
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
