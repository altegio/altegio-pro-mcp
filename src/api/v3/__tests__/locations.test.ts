/** One location over API v3: the address, the answer, a refusal. */
import { withV3Client } from '../../../tools/__tests__/helpers/v3.js';
import { getLocationV3 } from '../locations.js';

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
