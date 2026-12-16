/**
 * `schedules_get` over API v3. A day Altegio leaves out of the answer is not a
 * day off: the signed-in user may be barred from the older days, and a
 * schedule read as free time gets a person booked on a day they work.
 */
import { addDays } from '../../capabilities/analytics/cash-flow.js';
import { getScheduleTool } from '../definitions/index.js';
import type { DefinedTool } from '../factory.js';
import { RESPONSE_BYTE_BUDGET } from '../pagination.js';
import { callV3Tool } from './helpers/v3.js';

const tool = getScheduleTool as DefinedTool;
const shift = [{ from: '09:00', to: '18:00' }];
const day = (date: string, intervals: unknown[] = shift) => ({
  date,
  intervals,
});
/** `count` days from `from`, as Altegio returns them. */
const days = (from: string, count: number, intervals: unknown[] = shift) =>
  Array.from({ length: count }, (_, i) => day(addDays(from, i), intervals));
const read = (
  range: { date_from: string; date_to: string },
  returned?: unknown[]
) =>
  callV3Tool(
    tool,
    { location_id: 1, team_member_id: 2, ...range },
    returned
      ? [
          {
            body: {
              object: 'team_member_schedule',
              team_member_id: 2,
              ...range,
              days: returned,
            },
          },
        ]
      : []
  );

it('reads the working hours of each day', async () => {
  const { result, sent } = await read(
    { date_from: '2026-12-01', date_to: '2026-12-02' },
    [
      day('2026-12-01', [
        { from: '09:00', to: '13:00' },
        { from: '14:00', to: '24:00' },
      ]),
      day('2026-12-02', []),
    ]
  );

  expect(sent.map(({ method, url }) => `${method} ${url}`)).toEqual([
    'GET https://api.example.test/api/v3/locations/1/team_members/2/schedule?date_from=2026-12-01&date_to=2026-12-02',
  ]);
  expect(result.structuredContent).toEqual({
    team_member_id: 2,
    date_from: '2026-12-01',
    date_to: '2026-12-02',
    items: [
      {
        date: '2026-12-01',
        intervals: [
          { from: '09:00', to: '13:00' },
          { from: '14:00', to: '24:00' },
        ],
      },
      { date: '2026-12-02', intervals: [] },
    ],
    not_shown: [],
    pagination: {
      returned: 2,
      has_more: false,
      next_date_from: null,
      next_date_to: null,
    },
    next_step: null,
  });
  expect(result.content[0]?.text).toContain(
    '2026-12-01: 09:00-13:00, 14:00-24:00'
  );
  expect(result.content[0]?.text).toContain('2026-12-02: day off');
  expect(result.content[0]?.text).toContain('local time of the location');
});

it('asks v3 for at most 92 days and continues by date', async () => {
  const { result, sent } = await read(
    { date_from: '2026-01-01', date_to: '2026-12-31' },
    days('2026-01-01', 92, [])
  );

  expect(sent).toHaveLength(1);
  expect(Object.fromEntries(new URL(sent[0]!.url).searchParams)).toEqual({
    date_from: '2026-01-01',
    date_to: '2026-04-02',
  });
  expect(result.structuredContent).toMatchObject({
    not_shown: [],
    pagination: {
      returned: 92,
      has_more: true,
      next_date_from: '2026-04-03',
      next_date_to: '2026-12-31',
    },
    next_step:
      'Call schedules_get with date_from=2026-04-03, date_to=2026-12-31 and the other arguments unchanged.',
  });
  expect(result.content[0]?.text).toContain(
    'continue with date_from=2026-04-03'
  );
});

it('reads exactly 92 days in one request', async () => {
  const { result } = await read(
    { date_from: '2026-01-01', date_to: '2026-04-02' },
    days('2026-01-01', 92, [])
  );

  expect(result.structuredContent).toMatchObject({
    pagination: { has_more: false, next_date_from: null },
    next_step: null,
  });
});

it('lists days Altegio did not return instead of calling them days off', async () => {
  const { result } = await read(
    { date_from: '2026-01-01', date_to: '2026-01-05' },
    [day('2026-01-04'), day('2026-01-05', [])]
  );

  expect(result.structuredContent).toMatchObject({
    items: [{ date: '2026-01-04' }, { date: '2026-01-05', intervals: [] }],
    not_shown: [{ date_from: '2026-01-01', date_to: '2026-01-03' }],
    pagination: { returned: 2, has_more: false },
  });
  expect(result.content[0]?.text).toContain(
    'Not shown by Altegio: 2026-01-01 to 2026-01-03.'
  );
});

it('names every gap, a single day as one date', async () => {
  const { result } = await read(
    { date_from: '2026-01-01', date_to: '2026-01-05' },
    [day('2026-01-01'), day('2026-01-03')]
  );

  expect(result.structuredContent).toMatchObject({
    not_shown: [
      { date_from: '2026-01-02', date_to: '2026-01-02' },
      { date_from: '2026-01-04', date_to: '2026-01-05' },
    ],
  });
  expect(result.content[0]?.text).toContain(
    'Not shown by Altegio: 2026-01-02, 2026-01-04 to 2026-01-05.'
  );
});

it('says nothing is shown when every day is hidden', async () => {
  const { result } = await read(
    { date_from: '2026-01-01', date_to: '2026-01-05' },
    []
  );

  expect(result.isError).toBeUndefined();
  expect(result.structuredContent).toMatchObject({
    items: [],
    not_shown: [{ date_from: '2026-01-01', date_to: '2026-01-05' }],
    pagination: { returned: 0, has_more: false },
  });
  expect(result.content[0]?.text).toContain('2026-01-01 to 2026-01-05');
  expect(result.content[0]?.text).not.toContain('day off');
});

it('continues past a window with every day hidden', async () => {
  const { result } = await read(
    { date_from: '2026-01-01', date_to: '2026-06-30' },
    []
  );

  expect(result.structuredContent).toMatchObject({
    not_shown: [{ date_from: '2026-01-01', date_to: '2026-04-02' }],
    pagination: { has_more: true, next_date_from: '2026-04-03' },
  });
});

it('refuses date_to before date_from without a request', async () => {
  const { result, sent } = await read({
    date_from: '2026-01-05',
    date_to: '2026-01-01',
  });

  expect(result.isError).toBe(true);
  expect(result.content[0]?.text).toContain('date_to');
  expect(sent).toEqual([]);
});

it('refuses a date that is not in the calendar without a request', async () => {
  const { result, sent } = await read({
    date_from: '2026-02-01',
    date_to: '2026-02-31',
  });

  expect(result.isError).toBe(true);
  expect(result.content[0]?.text).toContain('date_to: Not a calendar date');
  expect(sent).toEqual([]);
});

it('keeps the response budget cut', async () => {
  const many = Array.from({ length: 90 }, (_, i) => ({
    from: `${String(Math.floor(i / 6)).padStart(2, '0')}:${i % 6}0`,
    to: `${String(Math.floor(i / 6)).padStart(2, '0')}:${i % 6}5`,
  }));
  // The first three days are hidden, so the cut falls by date, not by count.
  const { result } = await read(
    { date_from: '2026-01-01', date_to: '2026-12-31' },
    days('2026-01-04', 89, many)
  );
  const content = result.structuredContent as {
    items: Array<{ date: string }>;
    not_shown: unknown[];
    pagination: { returned: number; next_date_from: string };
  };

  expect(content.items.length).toBeLessThan(89);
  expect(content.pagination.next_date_from).toBe(
    addDays(content.items.at(-1)!.date, 1)
  );
  expect(content.not_shown).toEqual([
    { date_from: '2026-01-01', date_to: '2026-01-03' },
  ]);
  expect(
    Buffer.byteLength((result.content[0]?.text ?? '') + JSON.stringify(content))
  ).toBeLessThanOrEqual(RESPONSE_BYTE_BUDGET);
});

it('says what a 404 means', async () => {
  const { result } = await callV3Tool(
    tool,
    {
      location_id: 1,
      team_member_id: 2,
      date_from: '2026-01-01',
      date_to: '2026-01-02',
    },
    [{ status: 404, body: { status: 404, code: 'resource_not_found' } }]
  );

  expect(result.isError).toBe(true);
  expect(result.content[0]?.text).toContain(
    'or the signed-in user may not see their schedule'
  );
});

it('tells an empty day from a day without an answer in the schema', () => {
  const schema = JSON.stringify(tool.toMcpTool().outputSchema);

  expect(schema).toContain('empty is a day off');
  expect(schema).toContain('not days off');
});
