/**
 * `locations_update` over API v3: exactly the given fields are sent, `null`
 * clears one, and the answer says which of them Altegio stored. The location is
 * not read again: a new request may be served from a copy of the database that
 * does not have the change yet.
 */
import { updateLocationTool } from '../definitions/index.js';
import type { DefinedTool } from '../factory.js';
import { callV3Tool, type Reply } from './helpers/v3.js';

const tool = updateLocationTool as unknown as DefinedTool;
const LOCATION = 'https://api.example.test/api/v3/locations/1';
const stored = {
  id: 1,
  object: 'location',
  name: 'Demo salon',
  description: null,
  business_type_id: 2,
  address: 'Rua 1',
  coordinates: { latitude: 38.7, longitude: -9.1 },
  phones: ['+13155550100'],
  site: null,
  timezone: 'Europe/Lisbon',
  currency: 'EUR',
  created_at: null,
  city_id: 7,
  country_code: 'PT',
};

/** Update the location; Altegio then stores `changes` of it. */
const update = (
  requested: Record<string, unknown>,
  changes: Record<string, unknown> = requested
) => {
  return callV3Tool(tool, { location_id: 1, ...requested }, [
    { body: { ...stored, ...changes } },
  ]);
};

it('sends only the given fields, in one request', async () => {
  const { result, sent } = await update({
    name: 'Lisbon Center',
    phones: ['+13155550101', '+13155550102'],
  });

  expect(sent.map(({ method, url }) => `${method} ${url}`)).toEqual([
    `PATCH ${LOCATION}`,
  ]);
  expect(sent[0]?.body).toEqual({
    name: 'Lisbon Center',
    phones: ['+13155550101', '+13155550102'],
  });
  expect(result.structuredContent).toEqual({
    id: 1,
    name: 'Lisbon Center',
    city_id: 7,
    address: 'Rua 1',
    phones: ['+13155550101', '+13155550102'],
    verification_source: 'update_response',
    requested_fields: ['name', 'phones'],
    verified_fields: ['name', 'phones'],
    unconfirmed_fields: [],
    next_step: null,
  });
});

it('sends null to clear a field', async () => {
  const cleared = {
    description: null,
    address: null,
    coordinates: null,
    site: null,
  };

  const { result, sent } = await update(cleared);

  expect(sent[0]?.body).toEqual(cleared);
  expect(result.structuredContent).toMatchObject({
    verified_fields: ['description', 'address', 'coordinates', 'site'],
    unconfirmed_fields: [],
  });
});

it('sends an empty list to clear the phones', async () => {
  const { result, sent } = await update({ phones: [] });

  expect(sent[0]?.body).toEqual({ phones: [] });
  expect(result.structuredContent).toMatchObject({
    phones: [],
    verified_fields: ['phones'],
  });
});

it.each<[string, Record<string, unknown>, Record<string, unknown>]>([
  [
    'coordinates rounded to eight decimals',
    { coordinates: { latitude: 38.123456789, longitude: -9.1 } },
    { coordinates: { latitude: 38.12345679, longitude: -9.1 } },
  ],
  [
    'the point 0/0, which Altegio reads as no coordinates',
    { coordinates: { latitude: 0, longitude: 0 } },
    { coordinates: null },
  ],
  [
    'a point that rounds to 0/0',
    { coordinates: { latitude: 0.000000001, longitude: -0.000000001 } },
    { coordinates: null },
  ],
  ['an empty site, which Altegio reads as none', { site: '' }, { site: null }],
])('confirms %s', async (_, requested, changes) => {
  const { result } = await update(requested, changes);

  expect(result.structuredContent).toMatchObject({
    verified_fields: Object.keys(requested),
    unconfirmed_fields: [],
  });
});

it('does not claim a value Altegio stored differently', async () => {
  const { result } = await update(
    { name: 'Lisbon Center', description: '<p onclick="x()">Hi</p>' },
    { name: 'Lisbon Center', description: '<p>Hi</p>' }
  );

  expect(result.isError).toBeUndefined();
  expect(result.structuredContent).toMatchObject({
    verified_fields: ['name'],
    unconfirmed_fields: ['description'],
  });
  expect(result.content[0]?.text).toContain('Not confirmed: description.');
  expect(result.content[0]?.text).toContain('Altegio cleans the HTML');
});

it.each<[string, Record<string, unknown>, Record<string, unknown>]>([
  [
    'phones',
    { phones: ['+13155550101'] },
    { phones: ['+13155550100', '+13155550101'] },
  ],
  [
    'coordinates',
    { coordinates: { latitude: 38.7, longitude: -9.1 } },
    { coordinates: { latitude: 38.7, longitude: -9.2 } },
  ],
  ['name', { name: 'Visit example.test' }, { name: 'Visit' }],
])('does not claim %s the answer contradicts', async (field, sent, answer) => {
  const { result } = await update(sent, answer);

  expect(result.structuredContent).toMatchObject({
    verified_fields: [],
    unconfirmed_fields: [field],
  });
});

it('cleans the text other people typed in the structured result', async () => {
  const { result } = await update(
    { city_id: 8 },
    { city_id: 8, name: 'Demo\n\nsalon', address: 'Rua\n\n1' }
  );

  expect(result.structuredContent).toMatchObject({
    name: 'Demo salon',
    address: 'Rua 1',
  });
});

it.each<[string, Record<string, unknown>, string]>([
  ['nothing to change', {}, 'at least one field'],
  ['a phone without +', { phones: ['13155550101'] }, 'phones.0: '],
  [
    'five phones',
    { phones: Array.from({ length: 5 }, (_, i) => `+1315555010${i}`) },
    'phones: Too big',
  ],
  ['a blank name', { name: '  ' }, 'name: Too small'],
  ['a null name', { name: null }, 'name: '],
  [
    'one coordinate',
    { coordinates: { latitude: 38.7 } },
    'coordinates.longitude: ',
  ],
  ['title', { title: 'New' }, 'Pass name instead.'],
  ['website', { website: 'example.test' }, 'Pass site instead.'],
  [
    'coordinate_lat',
    { coordinate_lat: 38.7 },
    'Pass coordinates {latitude, longitude} instead.',
  ],
  ...[
    'country',
    'country_id',
    'city',
    'postal_code',
    'business_type_id',
    'short_description',
  ].map((field): [string, Record<string, unknown>, string] => [
    field,
    { name: 'New', [field]: 'x' },
    'Removed: change it in the location settings in Altegio.',
  ]),
])('refuses %s without a request', async (_, requested, reason) => {
  const { result, sent } = await callV3Tool(
    tool,
    { location_id: 1, ...requested },
    []
  );

  expect(result.isError).toBe(true);
  expect(result.content[0]?.text).toContain(reason);
  expect(sent).toEqual([]);
});

const refusal: Reply = {
  status: 422,
  body: {
    type: 't',
    title: 'x',
    status: 422,
    code: 'validation_failed',
    detail: 'The request is not valid.',
    errors: [
      {
        code: 'invalid_value',
        source: 'body',
        pointer: '/city_id',
        message: 'The city is not in the country of the location.',
      },
    ],
  },
};

it('shows which field Altegio refused', async () => {
  const { result, sent } = await callV3Tool(
    tool,
    { location_id: 1, city_id: 8 },
    [refusal]
  );

  expect(sent).toHaveLength(1);
  expect(result.isError).toBe(true);
  expect(result.content[0]?.text).toContain('/city_id');
});

it.each<[string, Reply | Error]>([
  ['is lost', { status: 504 }],
  ['times out', new DOMException('deadline exceeded', 'TimeoutError')],
  ['is empty', { status: 200 }],
  ['cannot be read', { body: '<html>' }],
])('may have saved the fields when the answer %s', async (_, reply) => {
  const { result, sent } = await callV3Tool(
    tool,
    { location_id: 1, name: 'New' },
    [reply]
  );

  expect(sent).toHaveLength(1);
  expect(result.isError).toBe(true);
  expect(result.structuredContent).toMatchObject({
    error: { outcome: 'unknown' },
  });
});
