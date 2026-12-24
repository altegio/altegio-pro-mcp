/**
 * The service tools over API v3: the requests, prices in major units with the
 * currency, and what the agent is told.
 */
import type { DefinedTool } from '../factory.js';
import {
  createServiceTool,
  getServicesTool,
  updateServiceTool,
} from '../definitions/index.js';
import { callV3Tool, type Reply } from './helpers/v3.js';

const ORIGIN = 'https://api.example.test/api/v3';
const haircut = {
  id: 100,
  object: 'service',
  type: 'simple',
  name: 'Haircut',
  online_booking_name: 'Haircut',
  online_booking_description: null,
  category_id: 205,
  chain_id: null,
  duration_seconds: 3600,
  weight: 2,
  price_min_minor: 55050,
  price_max_minor: 55050,
  currency: 'EUR',
  online_booking_enabled: true,
  team_member_ids: [321, 322],
  package: null,
  created_at: '2026-07-01T08:00:00Z',
};
const list = (data: unknown[], next_cursor: string | null = null): Reply => ({
  body: { object: 'list', has_more: next_cursor !== null, next_cursor, data },
});
const location = (currency: string): Reply => ({
  body: { id: 1, object: 'location', name: 'Demo', currency },
});
/** The service in `currency`, as Altegio answers it. */
const service = (
  currency: string,
  fields: Record<string, unknown> = {}
): Reply => ({ body: { ...haircut, currency, ...fields } });
const problem = (
  status: number,
  code: string,
  detail: string,
  errors: unknown[] = []
): Reply => ({ status, body: { status, code, detail, errors } });
const urls = (sent: ReadonlyArray<{ method: string; url: string }>) =>
  sent.map(({ method, url }) => `${method} ${decodeURIComponent(url)}`);

describe('services_list', () => {
  const tool = getServicesTool as DefinedTool;
  const read = (args: Record<string, unknown>, replies: Reply[]) =>
    callV3Tool(tool, { location_id: 1, ...args }, replies);

  it('returns prices in major units with the currency', async () => {
    const { result, sent } = await read({}, [list([haircut], 'abc')]);

    expect(urls(sent)).toEqual([`GET ${ORIGIN}/locations/1/services?limit=25`]);
    expect(result.structuredContent).toEqual({
      items: [
        {
          id: 100,
          type: 'simple',
          name: 'Haircut',
          online_booking_name: 'Haircut',
          online_booking_description: null,
          category_id: 205,
          chain_id: null,
          duration_seconds: 3600,
          weight: 2,
          price_min: 550.5,
          price_max: 550.5,
          currency: 'EUR',
          online_booking_enabled: true,
          team_member_ids: [321, 322],
        },
      ],
      pagination: {
        page_size: 25,
        returned: 1,
        has_more: true,
        next_cursor: 'abc',
      },
      next_step:
        'Call services_list with cursor=abc and the other arguments unchanged.',
    });
    expect(JSON.stringify(result)).not.toContain('_minor');
    const text = result.content[0]?.text ?? '';
    expect(text).toContain('1 service(s) on this page; more follow');
    expect(text).toContain(
      '- 100 · category 205 · price 550.5 EUR · 60 min · online booking on · team members 321, 322'
    );
    expect(text).toContain('service 100 name: Haircut');
    // The same name twice would only cost context.
    expect(text).not.toContain('online booking name');
  });

  it.each([
    ['EUR', 50000, 500],
    ['JPY', 500, 500],
    ['KWD', 1250, 1.25],
  ])('counts the decimals of %s', async (currency, minor, major) => {
    const { result } = await read({}, [
      list([
        {
          ...haircut,
          currency,
          price_min_minor: minor,
          price_max_minor: minor,
        },
      ]),
    ]);

    expect(result.structuredContent).toMatchObject({
      items: [{ price_min: major, price_max: major, currency }],
    });
    expect(result.content[0]?.text).toContain(`price ${major} ${currency}`);
  });

  it.each([
    [1000, 1000, 'price 10 EUR'],
    [1000, 2000, 'price 10–20 EUR'],
    [1000, null, 'price from 10 EUR'],
    [null, 1000, 'price up to 10 EUR'],
    [0, 0, 'free'],
    [null, null, 'price not set'],
  ])('tells %p–%p apart: %s', async (min, max, text) => {
    const { result } = await read({}, [
      list([{ ...haircut, price_min_minor: min, price_max_minor: max }]),
    ]);

    expect(result.content[0]?.text).toContain(`· ${text} ·`);
    expect(result.structuredContent).toMatchObject({
      items: [
        {
          price_min: min === null ? null : min / 100,
          price_max: max === null ? null : max / 100,
        },
      ],
    });
  });

  it('shows no price rather than one in a currency it does not know', async () => {
    const { result } = await read({}, [list([{ ...haircut, currency: '' }])]);

    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toContain('valid currency');
    expect(result.content[0]?.text).not.toContain('550');
  });

  it('shows a service without a listed category, team members or a duration', async () => {
    const { result } = await read({}, [
      list([
        {
          ...haircut,
          category_id: null,
          team_member_ids: [],
          duration_seconds: 0,
          online_booking_enabled: false,
        },
      ]),
    ]);

    expect(result.content[0]?.text).toContain(
      '- 100 · price 550.5 EUR · no duration · online booking off · no team members linked'
    );
    expect(result.structuredContent).toMatchObject({
      items: [{ category_id: null, team_member_ids: [], duration_seconds: 0 }],
    });
  });

  it('shows the online name of its own, the description and the chain', async () => {
    const { result } = await read({}, [
      list([
        {
          ...haircut,
          online_booking_name: 'Cut for men',
          online_booking_description: 'Wash and cut',
          chain_id: 9,
        },
      ]),
    ]);

    const [ours, theirs] = (result.content[0]?.text ?? '').split('\n\n');
    expect(ours).toContain('managed by chain 9');
    expect(ours).not.toContain('Cut for men');
    expect(theirs).toContain('service 100 online booking name: Cut for men');
    expect(theirs).toContain(
      'service 100 online booking description: Wash and cut'
    );
  });

  it('names at most ten linked team members in the text', async () => {
    const team_member_ids = Array.from({ length: 12 }, (_, i) => 301 + i);
    const { result } = await read({}, [
      list([{ ...haircut, team_member_ids }]),
    ]);

    expect(result.content[0]?.text).toContain('309, 310 +2 more');
    expect(result.structuredContent).toMatchObject({
      items: [{ team_member_ids }],
    });
  });

  it('continues by cursor', async () => {
    const { result, sent } = await read({ cursor: 'abc', page_size: 100 }, [
      list([haircut]),
    ]);

    expect(Object.fromEntries(new URL(sent[0]!.url).searchParams)).toEqual({
      cursor: 'abc',
      limit: '100',
    });
    expect(result.structuredContent).toMatchObject({ next_step: null });
  });

  it('answers an empty list in the same shape', async () => {
    const { result } = await read({}, [list([])]);

    expect(result.isError).toBeUndefined();
    expect(result.content[0]?.text).toBe(
      'No services found for this location.'
    );
    expect(result.structuredContent).toMatchObject({
      items: [],
      pagination: { returned: 0, has_more: false, next_cursor: null },
    });
  });

  it('reads one service with the price and duration of each team member', async () => {
    const { result, sent } = await read({ service_id: 100 }, [
      {
        body: {
          ...haircut,
          team_members: [
            {
              team_member_id: 321,
              duration_seconds: null,
              price_min_minor: null,
              price_max_minor: null,
              online_booking_enabled: true,
            },
            {
              team_member_id: 322,
              duration_seconds: 2700,
              price_min_minor: 60000,
              price_max_minor: 65050,
              online_booking_enabled: false,
            },
          ],
        },
      },
    ]);

    expect(urls(sent)).toEqual([
      `GET ${ORIGIN}/locations/1/services/100?include[]=team_members`,
    ]);
    expect(result.structuredContent).toMatchObject({
      items: [
        {
          id: 100,
          package: null,
          team_members: [
            {
              team_member_id: 321,
              duration_seconds: null,
              price_min: null,
              price_max: null,
              online_booking_enabled: true,
            },
            {
              team_member_id: 322,
              duration_seconds: 2700,
              price_min: 600,
              price_max: 650.5,
              online_booking_enabled: false,
            },
          ],
        },
      ],
      pagination: { returned: 1, has_more: false, next_cursor: null },
      next_step: null,
    });
    expect(JSON.stringify(result)).not.toContain('_minor');
    const text = result.content[0]?.text ?? '';
    expect(text).toContain(
      '  - team member 321 · no price of their own · service duration · online booking on'
    );
    expect(text).toContain(
      '  - team member 322 · price 600–650.5 EUR · 45 min · online booking off'
    );
  });

  it('shows what a package consists of', async () => {
    const { result } = await read({ service_id: 200 }, [
      {
        body: {
          ...haircut,
          id: 200,
          type: 'package',
          package: {
            exec_order: 'sequential',
            pricing_type: 'discount',
            price_discount_percent: 10,
            status: 'ready',
            components: [
              { id: 77, service_id: 1501, position: 1 },
              { id: 78, service_id: 1502, position: 2 },
            ],
          },
          team_members: [],
        },
      },
    ]);

    expect(result.structuredContent).toMatchObject({
      items: [
        {
          type: 'package',
          package: {
            exec_order: 'sequential',
            pricing_type: 'discount',
            price_discount_percent: 10,
            status: 'ready',
            components: [
              { service_id: 1501, position: 1 },
              { service_id: 1502, position: 2 },
            ],
          },
        },
      ],
    });
    const text = result.content[0]?.text ?? '';
    expect(text).toContain('- 200 · package ·');
    expect(text).toContain('  - package of services 1501, 1502');
  });

  it('refuses an id together with a cursor', async () => {
    const { result, sent } = await read({ service_id: 100, cursor: 'abc' }, []);

    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toContain('service_id or cursor');
    expect(sent).toEqual([]);
  });

  it('says what a 404 for an id means', async () => {
    const { result } = await read({ service_id: 100 }, [
      {
        status: 404,
        body: { status: 404, code: 'resource_not_found', detail: 'Not found' },
      },
    ]);

    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toContain('No such service');
    expect(result.structuredContent).toMatchObject({
      error: { http_status: 404, code: 'resource_not_found' },
    });
  });
});

/** Price → what goes to API v3, for every kind of currency. */
const PRICES: Array<[string, number | null, number | null]> = [
  ['EUR', 550.5, 55050],
  ['EUR', 1.15, 115],
  ['EUR', 500, 50000],
  ['EUR', 0, 0],
  ['EUR', null, null],
  ['JPY', 500, 500],
  ['JPY', 0, 0],
  ['JPY', null, null],
  ['KWD', 1.5, 1500],
  ['KWD', 1.25, 1250],
  ['KWD', 500, 500000],
  ['KWD', 0, 0],
  ['KWD', null, null],
];
/** Prices the currency cannot carry exactly. */
const INEXACT: Array<[string, number, string]> = [
  ['JPY', 10.5, 'JPY amounts are written in whole numbers'],
  ['KWD', 1.255, 'KWD amounts are written in at most 2 decimals'],
  ['EUR', 1.005, 'EUR amounts are written in at most 2 decimals'],
];
const REMOVED = 'Removed: change it in the service settings in Altegio.';
const RETIRED: Array<[string, unknown, string]> = [
  ['title', 'Cut', 'Pass name instead.'],
  [
    'comment',
    'Wash',
    'Pass online_booking_description instead; clients see it.',
  ],
  ['active', true, 'Pass online_booking_enabled instead.'],
  ['discount', 10, REMOVED],
  ['prepaid', 'required', REMOVED],
];

describe('services_create', () => {
  const tool = createServiceTool as DefinedTool;
  const args = {
    location_id: 1,
    name: 'Haircut',
    category_id: 205,
    duration_seconds: 3600,
    price_min: 500,
  };
  const create = (
    extra: Record<string, unknown>,
    replies: ReadonlyArray<Reply | Error>
  ) => callV3Tool(tool, { ...args, ...extra }, replies);

  it('reads the currency, then creates a simple service', async () => {
    const { result, sent } = await create({}, [
      location('EUR'),
      service('EUR', {
        price_min_minor: 50000,
        price_max_minor: 50000,
        team_member_ids: [],
      }),
    ]);

    expect(urls(sent)).toEqual([
      `GET ${ORIGIN}/locations/1`,
      `POST ${ORIGIN}/locations/1/services`,
    ]);
    expect(sent[1]!.body).toEqual({
      type: 'simple',
      name: 'Haircut',
      category_id: 205,
      duration_seconds: 3600,
      price_min_minor: 50000,
      online_booking_enabled: true,
    });
    expect(result.isError).toBeUndefined();
    expect(result.structuredContent).toMatchObject({
      id: 100,
      name: 'Haircut',
      price_min: 500,
      price_max: 500,
      currency: 'EUR',
      next_step: null,
    });
    expect(JSON.stringify(result)).not.toContain('_minor');
    expect(result.content[0]?.text).toContain('Created service 100');
    expect(result.content[0]?.text).toContain('price 500 EUR');
  });

  it.each(PRICES)('sends %s %p as %p', async (currency, price, minor) => {
    const { sent } = await create({ price_min: price, price_max: price }, [
      location(currency),
      service(currency),
    ]);

    expect(sent[1]).toMatchObject({
      method: 'POST',
      body: { price_min_minor: minor, price_max_minor: minor },
    });
  });

  it.each(INEXACT)(
    'does not send %s %d, which the currency cannot carry',
    async (currency, price, reason) => {
      const { result, sent } = await create({ price_min: price }, [
        location(currency),
      ]);

      expect(result.isError).toBe(true);
      expect(result.content[0]?.text).toContain(`price_min ${price}`);
      expect(result.content[0]?.text).toContain(reason);
      expect(urls(sent)).toEqual([`GET ${ORIGIN}/locations/1`]);
    }
  );

  it.each(['', 'euro', 'eur'])(
    'does not write when the currency reads "%s"',
    async (currency) => {
      const { result, sent } = await create({}, [location(currency)]);

      expect(result.isError).toBe(true);
      expect(result.content[0]?.text).toContain('valid currency');
      expect(sent).toHaveLength(1);
    }
  );

  it('does not write when the location cannot be read', async () => {
    const { result, sent } = await create({}, [
      problem(403, 'permission_denied', 'No right to the location'),
    ]);

    expect(result.isError).toBe(true);
    const text = result.content[0]?.text ?? '';
    expect(text).toContain('Nothing was changed');
    expect(text).toContain('currency');
    expect(text).toContain('No right to the location');
    expect(result.structuredContent).toMatchObject({
      error: {
        source: 'altegio',
        http_status: 403,
        code: 'permission_denied',
      },
    });
    expect(result.structuredContent).not.toHaveProperty('error.outcome');
    expect(sent).toHaveLength(1);
  });

  it('keeps the sign-in instruction when the session ended', async () => {
    const { result, sent } = await create({}, [
      problem(401, 'unauthenticated', 'Token expired'),
    ]);

    expect(result.content[0]?.text).toContain('Authentication required');
    expect(sent).toHaveLength(1);
  });

  it('keeps "up to" and "from" prices apart', async () => {
    const upTo = await create({ price_min: null, price_max: 20 }, [
      location('EUR'),
      service('EUR'),
    ]);
    expect(upTo.sent[1]!.body).toMatchObject({
      price_min_minor: null,
      price_max_minor: 2000,
    });
    const from = await create({ price_min: 10, price_max: null }, [
      location('EUR'),
      service('EUR'),
    ]);
    expect(from.sent[1]!.body).toMatchObject({
      price_min_minor: 1000,
      price_max_minor: null,
    });
  });

  it('creates a service clients do not see, and says how to show it', async () => {
    const { result, sent } = await create(
      {
        online_booking_enabled: false,
        online_booking_name: 'Cut',
        online_booking_description: 'Wash and cut',
      },
      [location('EUR'), service('EUR', { online_booking_enabled: false })]
    );

    expect(sent[1]!.body).toMatchObject({
      online_booking_enabled: false,
      online_booking_name: 'Cut',
      online_booking_description: 'Wash and cut',
    });
    expect(result.structuredContent).toMatchObject({
      next_step: expect.stringContaining(
        'Call services_update with location_id=1, service_id=100, and online_booking_enabled=true'
      ) as string,
    });
  });

  it.each([
    { price_min: undefined },
    { duration_seconds: undefined },
    { duration_seconds: 3500 },
    { duration_seconds: 86700 },
    { price_min: -1 },
    { name: '' },
  ])('refuses %p before any request', async (extra) => {
    const { result, sent } = await create(extra, []);

    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toContain(Object.keys(extra)[0]);
    expect(sent).toEqual([]);
  });

  it.each(RETIRED)('explains that %s is gone', async (name, value, hint) => {
    const { result, sent } = await create({ [name]: value }, []);

    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toContain(`"${name}" is retired: ${hint}`);
    expect(sent).toEqual([]);
  });

  it('says that a price named in minor units stays in major ones', async () => {
    const { result } = await create({ price_max: 0 }, [
      location('EUR'),
      problem(422, 'validation_failed', 'Validation failed', [
        {
          source: 'body',
          pointer: '/price_min_minor',
          code: 'invalid_value',
          message: 'Use two zero bounds for a free service.',
        },
      ]),
    ]);

    const text = result.content[0]?.text ?? '';
    expect(text).toContain('Use two zero bounds for a free service.');
    expect(text).toContain('without _minor');
    expect(text).toContain('not in minor units');
  });

  it('says the service may exist when the answer does not show it', async () => {
    const { result } = await create({}, [location('EUR'), { body: {} }]);

    expect(result.isError).toBe(true);
    expect(result.structuredContent).toMatchObject({
      error: { http_status: 200, outcome: 'unknown' },
    });
  });

  it('does not speak of price units when another field is refused', async () => {
    const { result } = await create({}, [
      location('EUR'),
      problem(422, 'validation_failed', 'Validation failed', [
        {
          source: 'body',
          pointer: '/online_booking_enabled',
          code: 'invalid_value',
          message: 'Not in the plan of the location.',
        },
      ]),
    ]);

    expect(result.content[0]?.text).toContain('Correct the fields');
    expect(result.content[0]?.text).not.toContain('minor units');
  });

  it('does not call a lost answer a failure', async () => {
    const { result, sent } = await create({}, [
      location('EUR'),
      new TypeError('fetch failed'),
    ]);

    expect(result.isError).toBe(true);
    expect(result.structuredContent).toMatchObject({
      next_step: expect.stringContaining('with services_list') as string,
      error: { outcome: 'unknown' },
    });
    expect(sent.filter(({ method }) => method === 'POST')).toHaveLength(1);
  });
});

describe('services_update', () => {
  const tool = updateServiceTool as DefinedTool;
  const update = (
    fields: Record<string, unknown>,
    replies: ReadonlyArray<Reply | Error>
  ) =>
    callV3Tool(tool, { location_id: 1, service_id: 100, ...fields }, replies);

  it('sends only what was passed, without a read', async () => {
    const { result, sent } = await update({ online_booking_enabled: false }, [
      service('EUR', { online_booking_enabled: false }),
    ]);

    expect(urls(sent)).toEqual([`PATCH ${ORIGIN}/locations/1/services/100`]);
    expect(sent[0]!.body).toEqual({ online_booking_enabled: false });
    expect(result.structuredContent).toMatchObject({
      id: 100,
      online_booking_enabled: false,
      price_min: 550.5,
      currency: 'EUR',
    });
    expect(JSON.stringify(result)).not.toContain('_minor');
    expect(result.content[0]?.text).toContain('Updated service 100');
  });

  it.each(PRICES)(
    'reads the currency and sends %s %p as %p',
    async (currency, price, minor) => {
      const { sent } = await update({ price_min: price, price_max: price }, [
        service(currency),
        service(currency),
      ]);

      expect(urls(sent)).toEqual([
        `GET ${ORIGIN}/locations/1/services/100`,
        `PATCH ${ORIGIN}/locations/1/services/100`,
      ]);
      expect(sent[1]!.body).toEqual({
        price_min_minor: minor,
        price_max_minor: minor,
      });
    }
  );

  it.each(INEXACT)(
    'does not send %s %d, which the currency cannot carry',
    async (currency, price, reason) => {
      const { result, sent } = await update({ price_max: price }, [
        service(currency),
      ]);

      expect(result.isError).toBe(true);
      expect(result.content[0]?.text).toContain(`price_max ${price}`);
      expect(result.content[0]?.text).toContain(reason);
      expect(urls(sent)).toEqual([`GET ${ORIGIN}/locations/1/services/100`]);
    }
  );

  it.each([
    ['EUR', 55050, 65000],
    ['EUR', 115, 115],
    ['JPY', 500, 1500],
    ['KWD', 1250, 1500],
    ['EUR', null, 1000],
    ['EUR', 1000, null],
    ['EUR', 0, 0],
  ])(
    'keeps a listed price unchanged: %s %p–%p',
    async (currency, price_min_minor, price_max_minor) => {
      const stored = { ...haircut, currency, price_min_minor, price_max_minor };
      const { result } = await callV3Tool(
        getServicesTool as DefinedTool,
        { location_id: 1 },
        [list([stored])]
      );
      const { items } = result.structuredContent as {
        items: Array<{ price_min: number | null; price_max: number | null }>;
      };

      const { sent } = await update(
        { price_min: items[0]!.price_min, price_max: items[0]!.price_max },
        [{ body: stored }, { body: stored }]
      );

      expect(sent[1]!.body).toEqual({ price_min_minor, price_max_minor });
    }
  );

  it('clears a bound with null and leaves an omitted one out', async () => {
    const { sent } = await update({ price_max: null }, [
      service('EUR'),
      service('EUR'),
    ]);
    expect(sent[1]!.body).toEqual({ price_max_minor: null });

    const { sent: one } = await update({ price_min: 5 }, [
      service('EUR'),
      service('EUR'),
    ]);
    expect(one[1]!.body).toEqual({ price_min_minor: 500 });
  });

  it.each([{ price_max: null }, { price_min: 5 }])(
    'does not write %p when the currency cannot be read',
    async (price) => {
      const { result, sent } = await update(price, [service('')]);

      expect(result.isError).toBe(true);
      expect(result.content[0]?.text).toContain('Nothing was changed');
      expect(sent).toHaveLength(1);
    }
  );

  it('does not write when the service cannot be read', async () => {
    const { result, sent } = await update({ price_min: 5 }, [
      problem(404, 'resource_not_found', 'Not found'),
    ]);

    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toContain('Nothing was changed');
    expect(result.content[0]?.text).toContain('No such service');
    expect(sent).toHaveLength(1);
  });

  it('clears the online name and description with null', async () => {
    const { sent } = await update(
      { online_booking_name: null, online_booking_description: null },
      [service('EUR')]
    );

    expect(sent[0]!.body).toEqual({
      online_booking_name: null,
      online_booking_description: null,
    });
  });

  it('says clients still see the online name after a rename', async () => {
    const own = { name: 'Cut B', online_booking_name: 'Cut A' };
    const { result } = await update({ name: 'Cut B' }, [service('EUR', own)]);
    expect(result.content[0]?.text).toContain(
      'Clients still see the online booking name'
    );
    expect(result.content[0]?.text).toContain('online_booking_name=null');

    // Both names were passed: nothing is left to say.
    const { result: both } = await update(own, [service('EUR', own)]);
    expect(both.content[0]?.text).not.toContain('Clients still see');
    const { result: follows } = await update({ name: 'Cut B' }, [
      service('EUR', { name: 'Cut B', online_booking_name: 'Cut B' }),
    ]);
    expect(follows.content[0]?.text).not.toContain('Clients still see');
  });

  describe('what the change did to team members', () => {
    const textAfter = async (
      fields: Record<string, unknown>,
      stored: Record<string, unknown>
    ) => {
      const priced = 'price_min' in fields || 'price_max' in fields;
      const answer = service('EUR', stored);
      const { result } = await update(
        fields,
        priced ? [answer, answer] : [answer]
      );
      expect(result.isError).toBeUndefined();
      return result.content[0]?.text ?? '';
    };
    const DURATION = 'If all linked team members had the same duration';
    const PACKAGE = 'rebuilds its links to team members';
    const ONLINE = 'for every linked team member';

    it('says whose duration may have changed, and where to see it', async () => {
      const text = await textAfter(
        { duration_seconds: 5400 },
        { duration_seconds: 5400, team_member_ids: [5, 6] }
      );

      expect(text).toContain(DURATION);
      expect(text).toContain(
        'Call services_list with location_id=1 and service_id=100.'
      );
      expect(text).not.toContain(PACKAGE);
      expect(text).not.toContain(ONLINE);
    });

    it('says that a new price of a package rebuilds its links', async () => {
      const bundle = { type: 'package', duration_seconds: 5400 };
      expect(
        await textAfter({ price_min: 5 }, { ...bundle, team_member_ids: [5] })
      ).toContain(PACKAGE);
      // The rebuild may have removed the last link: that is worth saying too.
      expect(
        await textAfter({ price_max: 5 }, { ...bundle, team_member_ids: [] })
      ).toContain(PACKAGE);
    });

    it('says that online booking was switched for them too', async () => {
      expect(
        await textAfter(
          { online_booking_enabled: false },
          { online_booking_enabled: false, team_member_ids: [5] }
        )
      ).toContain(ONLINE);
    });

    it.each<[string, Record<string, unknown>, Record<string, unknown>]>([
      ['nobody is linked', { duration_seconds: 5400 }, { team_member_ids: [] }],
      [
        'nobody is linked',
        { online_booking_enabled: false },
        { team_member_ids: [] },
      ],
      ['only the name changed', { name: 'B' }, { team_member_ids: [5] }],
      [
        'the price of a simple service changed',
        { price_min: 5 },
        { team_member_ids: [5] },
      ],
      [
        'the chain manages the package',
        { price_min: 5 },
        { type: 'package', chain_id: 9, team_member_ids: [5] },
      ],
      [
        'only the name of a package changed',
        { name: 'B' },
        { type: 'package', team_member_ids: [5] },
      ],
    ])('says nothing of them when %s: %p', async (_case, fields, stored) => {
      const text = await textAfter(fields, stored);

      for (const note of [DURATION, PACKAGE, ONLINE]) {
        expect(text).not.toContain(note);
      }
    });
  });

  it('refuses a call that changes nothing', async () => {
    const { result, sent } = await update({}, []);

    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toContain('at least one');
    expect(sent).toEqual([]);
  });

  it.each(RETIRED)('explains that %s is gone', async (name, value, hint) => {
    const { result, sent } = await update({ [name]: value }, []);

    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toContain(`"${name}" is retired: ${hint}`);
    expect(sent).toEqual([]);
  });

  it('does not ask to correct a field that cannot be changed', async () => {
    const { result } = await update({ name: 'B' }, [
      problem(422, 'validation_failed', 'Validation failed', [
        {
          source: 'body',
          pointer: '/name',
          code: 'field_immutable',
          message: 'The chain manages this field.',
        },
      ]),
    ]);

    const text = result.content[0]?.text ?? '';
    expect(text).toContain('cannot be changed here');
    expect(text).toContain('The chain manages this field.');
    expect(text).not.toContain('Correct the fields');
  });

  it('lists the fields the user may not change', async () => {
    const { result } = await update({ name: 'B', category_id: 7 }, [
      problem(403, 'permission_denied', 'Some fields may not be changed', [
        { source: 'body', pointer: '/name', code: 'permission_denied' },
        { source: 'body', pointer: '/category_id', code: 'permission_denied' },
      ]),
    ]);

    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toContain('/name');
    expect(result.content[0]?.text).toContain('/category_id');
    expect(result.structuredContent).toMatchObject({
      error: {
        http_status: 403,
        errors: [{ pointer: '/name' }, { pointer: '/category_id' }],
      },
    });
  });

  it('warns what else a change of online booking or duration touches', () => {
    const { description } = tool.toMcpTool();
    expect(description).toContain('online_booking_enabled');
    expect(description).toContain('every linked team member');
    expect(description).toContain('duration_seconds');
    expect(description).toContain('price of a package');
  });
});
