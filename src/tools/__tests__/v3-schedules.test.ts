/**
 * The work schedule over API v3. Reading: a day Altegio leaves out of the
 * answer is not a day off — the signed-in user may be barred from the older
 * days, and a schedule read as free time gets a person booked on a day they
 * work. Writing: the given hours replace the whole day, one date per key.
 */
import { addDays } from '../../capabilities/analytics/cash-flow.js';
import {
  createScheduleTool,
  deleteScheduleTool,
  getScheduleTool,
  updateScheduleTool,
} from '../definitions/index.js';
import type { DefinedTool } from '../factory.js';
import { RESPONSE_BYTE_BUDGET } from '../pagination.js';
import { callThroughGate, confirmCall } from './helpers/v3-gate.js';
import { callV3Tool, type Reply } from './helpers/v3.js';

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

const SCHEDULE = '/locations/1/team_members/2/schedule';
const problem = (
  status: number,
  code: string,
  detail: string,
  errors?: unknown[]
): Reply => ({
  status,
  body: {
    type: 't',
    title: 'x',
    status,
    code,
    detail,
    ...(errors ? { errors } : {}),
  },
});

describe.each([
  ['schedules_create', createScheduleTool],
  ['schedules_update', updateScheduleTool],
])('%s', (_, defined) => {
  const write = defined as unknown as DefinedTool;
  const args = {
    location_id: 1,
    team_member_id: 2,
    dates: ['2026-12-01', '2026-12-03'],
    intervals: [
      { from: '09:00', to: '13:00' },
      { from: '14:05', to: '24:00' },
    ],
  };

  it('sends the same hours for every date', async () => {
    const { result, sent } = await callV3Tool(write, args, [{ status: 204 }]);

    expect(sent.map(({ method, url }) => `${method} ${url}`)).toEqual([
      `PATCH https://api.example.test/api/v3${SCHEDULE}`,
    ]);
    expect(sent[0]?.body).toEqual({
      '2026-12-01': { intervals: args.intervals },
      '2026-12-03': { intervals: args.intervals },
    });
    // v3 answers without a body, so the result is what was sent.
    expect(result.isError).toBeUndefined();
    expect(result.structuredContent).toEqual({
      team_member_id: 2,
      dates: args.dates,
      intervals: args.intervals,
      next_step: null,
    });
    expect(result.content[0]?.text).toContain(
      '2026-12-01, 2026-12-03 to 09:00-13:00, 14:05-24:00'
    );
  });

  it('takes a date sent twice once', async () => {
    const { result } = await callV3Tool(
      write,
      { ...args, dates: ['2026-12-01', '2026-12-01'] },
      [{ status: 204 }]
    );

    expect(result.structuredContent).toMatchObject({ dates: ['2026-12-01'] });
  });

  it.each<[string, Record<string, unknown>, string]>([
    [
      '101 dates',
      {
        dates: Array.from({ length: 101 }, (_, i) => addDays('2026-12-01', i)),
      },
      'dates: Too big',
    ],
    ['no date', { dates: [] }, 'dates: Too small'],
    ['a day that does not exist', { dates: ['2026-02-31'] }, 'calendar date'],
    [
      'a start off the five-minute step',
      { intervals: [{ from: '09:03', to: '18:00' }] },
      'intervals.0.from: ',
    ],
    [
      'a start at 24:00',
      { intervals: [{ from: '24:00', to: '24:00' }] },
      'intervals.0.from: ',
    ],
    ['no interval', { intervals: [] }, 'intervals: Too small'],
    [
      'slots next to intervals',
      { slots: args.intervals },
      'Pass intervals instead.',
    ],
  ])('refuses %s without a request', async (_case, change, reason) => {
    const { result, sent } = await callV3Tool(
      write,
      { ...args, ...change },
      []
    );

    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toContain(reason);
    expect(sent).toEqual([]);
  });

  it('sends the same hours by their former name', async () => {
    const { intervals, ...rest } = args;
    const now = await callV3Tool(write, args, [problem(422, 'x', 'x', [])]);
    const before = await callV3Tool(write, { ...rest, slots: intervals }, [
      problem(422, 'x', 'x', []),
    ]);

    expect(now.sent).toHaveLength(1);
    expect(before.sent[0]?.body).toEqual(now.sent[0]?.body);
  });

  it('shows which date Altegio refused', async () => {
    const { result } = await callV3Tool(write, args, [
      problem(422, 'validation_failed', 'The request is not valid.', [
        {
          code: 'invalid_value',
          source: 'body',
          pointer: '/2026-12-03/intervals/1',
          message: 'Intervals must not touch.',
        },
      ]),
    ]);

    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toContain('/2026-12-03/intervals/1');
    expect(result.content[0]?.text).toContain('Intervals must not touch.');
    expect(result.structuredContent).toMatchObject({
      error: { http_status: 422 },
    });
  });

  it('may have saved the hours when the answer is lost', async () => {
    const { result, sent } = await callV3Tool(write, args, [{ status: 502 }]);

    expect(sent).toHaveLength(1);
    expect(result.structuredContent).toMatchObject({
      error: { outcome: 'unknown' },
      next_step: expect.stringContaining('schedules_get') as string,
    });
  });

  it('says in the schema that the hours may not touch', () => {
    const schema = JSON.stringify(write.toMcpTool().inputSchema);

    expect(schema).toContain('replace the whole day');
    expect(schema).toContain('may not overlap or touch');
  });
});

describe('schedules_delete', () => {
  const args = {
    location_id: 1,
    team_member_id: 2,
    dates: ['2026-12-01', '2026-12-03'],
  };
  const member: Reply = {
    body: {
      id: 2,
      object: 'team_member',
      name: 'Ann',
      specialization: 'Stylist',
      position_id: 3,
      online_booking_enabled: true,
      is_schedulable: true,
      dismissal_date: null,
    },
  };

  it('names the team member and the days, and clears them only after the person agreed', async () => {
    const shown = await callThroughGate('schedules_delete', args, [member]);

    expect(shown.sent).toEqual(['GET /locations/1/team_members/2']);
    expect(shown.text).toContain(
      'Delete work schedule — 2 day(s) of team member 2 at location 1: "Ann".'
    );
    expect(shown.text).toContain('Dates: 2026-12-01, 2026-12-03');

    const done = await confirmCall('schedules_delete', args, shown, [
      { status: 204 },
    ]);
    expect(done.sent).toEqual([`PATCH ${SCHEDULE}`]);
    expect(done.requests[0]?.body).toEqual({
      '2026-12-01': null,
      '2026-12-03': null,
    });
    expect(done.result.isError).toBeUndefined();
    expect(done.text).toContain('2026-12-01, 2026-12-03');
  });

  it('shows the team member and every day of a long list', async () => {
    const dates = Array.from({ length: 100 }, (_, i) =>
      addDays('2026-12-01', i)
    );

    const { text } = await callThroughGate(
      'schedules_delete',
      { ...args, dates },
      [member]
    );

    expect(text).toContain('100 day(s) of team member 2 at location 1: "Ann".');
    for (const date of dates) expect(text).toContain(date);
  });

  it('asks by id when the name cannot be read', async () => {
    const shown = await callThroughGate('schedules_delete', args, [
      problem(403, 'missing_scope', 'team_members:read is required.'),
    ]);

    expect(shown.text).toContain(
      'Delete work schedule — 2 day(s) of team member 2 at location 1.'
    );
    expect(shown.text).toContain('Dates: 2026-12-01, 2026-12-03');
    expect(shown.result.structuredContent).toMatchObject({
      status: 'confirmation_required',
    });
  });

  it('says the team member is gone when they disappeared before the person agreed', async () => {
    const shown = await callThroughGate('schedules_delete', args, [member]);

    const done = await confirmCall('schedules_delete', args, shown, [
      problem(404, 'resource_not_found', 'Resource not found.'),
    ]);

    expect(done.result.isError).toBe(true);
    expect(done.text).toContain(
      'No such team member at this location, or the signed-in user may not see their schedule.'
    );
    expect(done.result.structuredContent).toMatchObject({
      error: { http_status: 404 },
    });
  });

  it('refuses 101 dates before anyone is asked', async () => {
    const dates = Array.from({ length: 101 }, (_, i) =>
      addDays('2026-12-01', i)
    );

    const asked = await callThroughGate(
      'schedules_delete',
      { ...args, dates },
      []
    );

    expect(asked.result.isError).toBe(true);
    expect(asked.sent).toEqual([]);
  });

  it('does not take a lost answer for a refusal', async () => {
    const { result, sent } = await callV3Tool(
      deleteScheduleTool as unknown as DefinedTool,
      args,
      [{ status: 504 }]
    );

    expect(sent).toHaveLength(1);
    expect(result.structuredContent).toMatchObject({
      error: { outcome: 'unknown' },
    });
  });
});
