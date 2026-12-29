/** `resources_list` over API v3: the request, the shape of the answer, errors. */
import { getResourcesTool } from '../definitions/index.js';
import { currentView, onServerToken, runOnView } from '../serving-view.js';
import { callV3Tool, V3_TOKEN } from './helpers/v3.js';

const room = {
  id: 5,
  object: 'resource',
  title: 'Room',
  instances: [
    { id: 9, object: 'resource_instance', title: 'A' },
    { id: 10, object: 'resource_instance', title: 'B' },
  ],
};
const list = (data: unknown[], next_cursor: string | null = null) => ({
  body: { object: 'list', has_more: next_cursor !== null, next_cursor, data },
});

it('lists resources with their instances', async () => {
  const { result, sent } = await callV3Tool(
    getResourcesTool,
    { location_id: 1 },
    [list([room], 'abc')]
  );

  expect(sent).toHaveLength(1);
  expect(sent[0]).toMatchObject({
    method: 'GET',
    url: 'https://api.example.test/api/v3/locations/1/resources?limit=25',
    headers: { Authorization: `Bearer ${V3_TOKEN}` },
  });
  expect(result.structuredContent).toEqual({
    items: [
      {
        id: 5,
        title: 'Room',
        instances: [
          { id: 9, title: 'A' },
          { id: 10, title: 'B' },
        ],
        instances_count: 2,
      },
    ],
    pagination: {
      page_size: 25,
      returned: 1,
      has_more: true,
      next_cursor: 'abc',
    },
    next_step:
      'Call resources_list with cursor=abc and the other arguments unchanged.',
  });
  const text = result.content[0]?.text ?? '';
  expect(text).toContain('1 resource(s) on this page; more follow');
  expect(text).toContain('Resource 5 · instances: 9, 10');
  expect(text).toContain('resource 5 title: Room');
  expect(text).toContain('instance 9 title: A');
});

it('sends the cursor and the page size', async () => {
  const { result, sent } = await callV3Tool(
    getResourcesTool,
    { location_id: 1, cursor: 'abc', page_size: 2 },
    [list([{ ...room, instances: [] }])]
  );

  expect(Object.fromEntries(new URL(sent[0]!.url).searchParams)).toEqual({
    cursor: 'abc',
    limit: '2',
  });
  expect(result.structuredContent).toMatchObject({
    items: [{ id: 5, instances: [] }],
    pagination: { has_more: false, next_cursor: null },
    next_step: null,
  });
  expect(result.content[0]?.text).not.toContain('more follow');
});

it('answers an empty list in the same shape', async () => {
  const { result } = await callV3Tool(getResourcesTool, { location_id: 1 }, [
    list([]),
  ]);

  expect(result.isError).toBeUndefined();
  expect(result.content[0]?.text).toBe('No resources found for this location.');
  expect(result.structuredContent).toEqual({
    items: [],
    pagination: {
      page_size: 25,
      returned: 0,
      has_more: false,
      next_cursor: null,
    },
    next_step: null,
  });
});

it.each([
  ['a person', currentView()],
  ["the server's own user", onServerToken(currentView(), true)],
])('tells %s that the licence of the location ended', async (_who, view) => {
  const { result } = await runOnView(view, () =>
    callV3Tool(getResourcesTool, { location_id: 1 }, [
      {
        status: 403,
        body: {
          type: 'about:blank',
          title: 'Forbidden',
          status: 403,
          code: 'subscription_inactive',
          detail: 'The Location has no active license.',
          instance: 'urn:altegio:request:req_1',
        },
      },
    ])
  );

  expect(result.isError).toBe(true);
  expect(result.content[0]?.text).toContain('no active Altegio licence');
  expect(result.structuredContent).toMatchObject({
    error: {
      source: 'altegio',
      http_status: 403,
      code: 'subscription_inactive',
      detail: 'The Location has no active license.',
    },
  });
});

it('shows at most 50 instances of one resource and says how many there are', async () => {
  const instances = Array.from({ length: 60 }, (_, index) => ({
    id: 100 + index,
    object: 'resource_instance',
    title: `Chair ${index}`,
  }));
  const { result } = await callV3Tool(getResourcesTool, { location_id: 1 }, [
    list([{ ...room, instances }, room]),
  ]);

  const { items } = result.structuredContent as {
    items: Array<{ instances: unknown[]; instances_count: number }>;
  };
  expect(items.map((r) => [r.instances.length, r.instances_count])).toEqual([
    [50, 60],
    [2, 2],
  ]);
  const text = result.content[0]?.text ?? '';
  expect(text).toContain('149 (first 50 of 60)');
  expect(text).not.toContain('instance 150');
});
