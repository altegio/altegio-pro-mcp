/**
 * The service tools over API v3: the requests, prices in major units with the
 * currency, and what the agent is told.
 */
import type { DefinedTool } from '../factory.js';
import { getServicesTool } from '../definitions/index.js';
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
