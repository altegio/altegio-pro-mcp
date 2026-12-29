/**
 * Creating a team member through API v3: what is sent, the choice only the
 * owner can make, and the refusals Altegio answers with.
 */
import { createStaffTool } from '../definitions/index.js';
import type { DefinedTool } from '../factory.js';
import { callV3Tool, type Reply } from './helpers/v3.js';

const member = (fields: Record<string, unknown> = {}): Reply => ({
  status: 201,
  body: {
    id: 7,
    object: 'team_member',
    name: 'Ann',
    specialization: 'Stylist',
    avatar_url: null,
    position_id: null,
    online_booking_enabled: true,
    is_schedulable: true,
    dismissal_date: null,
    created_at: '2026-12-25T10:00:00Z',
    ...fields,
  },
});
const problem = (
  status: number,
  code: string,
  detail: string,
  errors: unknown[] = []
): Reply => ({
  status,
  body: { type: 't', title: 'x', status, code, detail, errors },
});

async function create(
  replies: readonly Reply[],
  extra: Record<string, unknown> = {}
) {
  const { result, sent } = await callV3Tool(
    createStaffTool as DefinedTool,
    {
      location_id: 1,
      name: ' Ann ',
      specialization: 'Stylist',
      is_schedulable: true,
      ...extra,
    },
    replies
  );
  return {
    result,
    sent,
    text: result.content.map((block) => block.text).join('\n'),
    content: result.structuredContent as Record<string, unknown>,
  };
}

describe('team_members_create', () => {
  it('sends the arguments and returns what Altegio stored', async () => {
    const { result, sent, text, content } = await create(
      [member({ position_id: 15 })],
      { position_id: 15 }
    );

    expect(sent.map(({ method, url }) => `${method} ${url}`)).toEqual([
      'POST https://api.example.test/api/v3/locations/1/team_members',
    ]);
    expect(sent[0]?.body).toEqual({
      name: 'Ann',
      specialization: 'Stylist',
      is_schedulable: true,
      position_id: 15,
    });
    expect(result.isError).toBeUndefined();
    expect(content).toEqual({
      id: 7,
      name: 'Ann',
      specialization: 'Stylist',
      position_id: 15,
      is_schedulable: true,
      online_booking_enabled: true,
      next_step: null,
    });
    expect(text).toContain(
      'Created team member 7: in the work schedule, online booking on.'
    );
  });

  it('creates one outside the work schedule', async () => {
    const { sent, text, content } = await create(
      [member({ is_schedulable: false, online_booking_enabled: false })],
      { is_schedulable: false }
    );

    expect(sent[0]?.body).toEqual({
      name: 'Ann',
      specialization: 'Stylist',
      is_schedulable: false,
    });
    expect(content).toMatchObject({
      is_schedulable: false,
      online_booking_enabled: false,
    });
    expect(text).toContain('not in the work schedule, online booking off');
  });

  it('reports what Altegio stored, not what was passed', async () => {
    const { text, content } = await create(
      [
        member({
          name: 'Ann L.',
          specialization: 'Colorist',
          position_id: null,
          is_schedulable: false,
          online_booking_enabled: false,
        }),
      ],
      { position_id: 15 }
    );

    expect(content).toMatchObject({
      name: 'Ann L.',
      specialization: 'Colorist',
      position_id: null,
      is_schedulable: false,
      online_booking_enabled: false,
    });
    expect(text).toContain('not in the work schedule, online booking off');
  });

  it('refuses a contact phone instead of pretending to store it', async () => {
    const { result, sent, text } = await create([], {
      phone_number: '15550001234',
    });

    expect(result.isError).toBe(true);
    expect(sent).toEqual([]);
    expect(text).toContain('phone_number');
  });

  // The former tool required position_id and took null for "none".
  it('leaves out an empty position, which API v3 refuses', async () => {
    const { result, sent } = await create([member()], { position_id: null });

    expect(result.isError).toBeUndefined();
    expect(sent[0]?.body).not.toHaveProperty('position_id');
  });

  it('refuses a position outside the work schedule before sending', async () => {
    const { result, sent, text } = await create([], {
      is_schedulable: false,
      position_id: 15,
    });

    expect(result.isError).toBe(true);
    expect(sent).toEqual([]);
    expect(text).toContain(
      'Nothing was created: a position needs is_schedulable=true.'
    );
  });

  it('asks the owner about the work schedule instead of choosing', async () => {
    const { result, sent, text } = await create([], {
      is_schedulable: undefined,
    });

    expect(result.isError).toBe(true);
    expect(sent).toEqual([]);
    expect(text).toContain('is_schedulable: Missing. Ask the location owner');
    expect(text).toContain('takes a paid seat in the license');
  });

  it('keeps the type error for a value that is not a boolean', async () => {
    const { result, text } = await create([], { is_schedulable: 'yes' });

    expect(result.isError).toBe(true);
    expect(text).toContain('is_schedulable');
    expect(text).not.toContain('Ask the location owner');
  });

  it.each([
    ['name', { name: 'a'.repeat(256) }],
    ['name', { name: '  ' }],
    ['specialization', { specialization: 'a'.repeat(256) }],
  ])('refuses a %s Altegio cannot store', async (field, extra) => {
    const { result, sent, text } = await create([], extra);

    expect(result.isError).toBe(true);
    expect(sent).toEqual([]);
    expect(text).toContain(field);
  });

  it.each([
    [
      'has_schedule_access',
      true,
      'Pass is_schedulable instead. true takes a paid seat in the license, so ask the location owner first.',
    ],
    [
      'has_paid_seat',
      true,
      'Removed: a team member in the work schedule takes a seat in the license, any other takes none.',
    ],
    [
      'user_email',
      'ann@example.test',
      'Removed: link or invite the user in Altegio.',
    ],
    [
      'user_phone',
      '15550001234',
      'Removed: link or invite the user in Altegio.',
    ],
    ['invite_user', true, 'Removed: link or invite the user in Altegio.'],
  ])('names what replaced %s', async (argument, value, hint) => {
    const { result, sent, text } = await create([], { [argument]: value });

    expect(result.isError).toBe(true);
    expect(sent).toEqual([]);
    expect(text).toContain(`"${argument}" is retired: ${hint}`);
  });

  it('takes the empty user an older tool list sends', async () => {
    const { result, sent } = await create([member()], {
      user_email: null,
      user_phone: null,
      invite_user: false,
    });

    expect(result.isError).toBeUndefined();
    expect(Object.keys(sent[0]?.body as object)).toEqual([
      'name',
      'specialization',
      'is_schedulable',
    ]);
  });

  // Two causes share the code, so only Altegio's own words tell them apart.
  it.each([
    'The subscription of this Location has no free seat for one more Team Member in the Work Schedule.',
    'Another Team Member is being created in this Location: repeat the request.',
  ])('passes on why Altegio refused: %s', async (detail) => {
    const { result, text, content } = await create([
      problem(409, 'conflict', detail),
    ]);

    expect(result.isError).toBe(true);
    expect(text).toContain(detail);
    expect(content.error).toMatchObject({ http_status: 409, detail });
    expect(content.error).not.toHaveProperty('outcome');
  });

  it('passes on that the location has everybody in the work schedule', async () => {
    const message =
      'Every Team Member of this Location is in the Work Schedule.';
    const { result, text, content } = await create(
      [
        problem(422, 'validation_failed', 'One or more fields are invalid.', [
          {
            source: 'body',
            pointer: '/is_schedulable',
            code: 'invalid_value',
            message,
          },
        ]),
      ],
      { is_schedulable: false }
    );

    expect(result.isError).toBe(true);
    expect(text).toContain(message);
    // The other value costs a seat the owner has just declined.
    expect(text).toContain('Nothing was created');
    expect(text).toContain('Ask the location owner before');
    expect(content.next_step).toBeNull();
  });

  it.each([
    ['the server fails', problem(502, 'bad_gateway', 'Bad gateway')],
    ['the answer is empty', { status: 201 }],
    [
      'the answer has no id',
      { status: 201, body: { object: 'team_member', name: 'Ann' } },
    ],
  ])('may have created the team member when %s', async (_case, reply) => {
    const { result, content } = await create([reply]);

    expect(result.isError).toBe(true);
    expect(content).toMatchObject({
      error: { outcome: 'unknown' },
      next_step: expect.stringContaining('team_members_list') as string,
    });
  });
});
