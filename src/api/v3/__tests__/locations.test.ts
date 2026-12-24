/** One location over API v3: the address, the answer, a refusal. */
import { withV3Client } from '../../../tools/__tests__/helpers/v3.js';
import { getLocationV3, listGrantedLocations } from '../locations.js';

const location = {
  id: 1,
  object: 'location',
  name: 'Demo salon',
  description: null,
  business_type_id: 2,
  address: 'Rua 1',
  coordinates: { latitude: 38.7, longitude: -9.1 },
  phones: ['+351210000175'],
  site: null,
  timezone: 'Europe/Lisbon',
  currency: 'EUR',
  created_at: null,
  city_id: 7,
  country_code: 'PT',
};

it('reads the location with its currency', async () => {
  const { result, sent } = await withV3Client([{ body: location }], (client) =>
    getLocationV3(client, 1)
  );

  expect(result).toMatchObject({
    id: 1,
    currency: 'EUR',
    phones: ['+351210000175'],
  });
  expect(sent).toHaveLength(1);
  expect(sent[0]).toMatchObject({
    method: 'GET',
    url: 'https://api.example.test/api/v3/locations/1',
  });
});

it('keeps the refusal of Altegio', async () => {
  const refused = withV3Client(
    [
      {
        status: 403,
        body: {
          status: 403,
          code: 'missing_scope',
          detail: 'No locations:read',
        },
      },
    ],
    (client) => getLocationV3(client, 1)
  );

  await expect(refused).rejects.toMatchObject({
    failure: { http_status: 403, code: 'missing_scope' },
  });
});

describe('the locations of the consent', () => {
  const row = (type: string, id: number, main_chain_id: number | null) => ({
    object: 'accessible_resource',
    type,
    id,
    name: `${type} ${id}`,
    main_chain_id,
    scopes: ['locations:read'],
  });
  const list = (body: unknown) =>
    withV3Client([{ body }], (client) => listGrantedLocations(client));

  it('asks the root of the host, with the access token alone', async () => {
    const { sent } = await list({ object: 'list', data: [] });

    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      method: 'GET',
      url: 'https://api.example.test/oauth/accessible-resources',
      headers: { Authorization: 'Bearer ag_at_test' },
    });
  });

  it('keeps locations and drops chains and developer accounts', async () => {
    const { result } = await list({
      object: 'list',
      data: [
        row('chain', 42, null),
        row('location', 10, 42),
        row('location', 11, null),
        row('developer_member', 501, null),
      ],
    });

    expect(result).toEqual([
      { id: 10, name: 'location 10', main_chain_id: 42 },
      { id: 11, name: 'location 11', main_chain_id: null },
    ]);
  });

  it.each<[string, unknown]>([
    ['no rows', { object: 'list' }],
    ['rows that are not a list', { object: 'list', data: null }],
    ['a page instead of JSON', '<html></html>'],
  ])(
    'does not take an answer with %s for an empty consent',
    async (_, body) => {
      await expect(list(body)).rejects.toThrow(
        'Altegio answered without the data needed to list the locations.'
      );
    }
  );
});
