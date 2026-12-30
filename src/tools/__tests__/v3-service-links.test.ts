/**
 * Links between services and team members over API v3: what is sent, that a
 * link that is there already keeps its settings, and what the agent is told.
 */
import type { DefinedTool } from '../factory.js';
import {
  linkServiceTeamMemberTool,
  linkTeamMemberServicesTool,
  updateServiceTeamMemberTool,
} from '../definitions/index.js';
import { callV3Tool, type Reply, type SentRequest } from './helpers/v3.js';

const FLAGS = {
  online_booking_enabled: true,
  digital_schedule_booking_enabled: true,
};
const service = (id: number, fields: Record<string, unknown> = {}) => ({
  id,
  object: 'service',
  type: 'simple',
  name: `Service ${id}`,
  team_member_ids: [],
  ...fields,
});
const list = (data: unknown[], next_cursor: string | null = null): Reply => ({
  body: { object: 'list', has_more: next_cursor !== null, next_cursor, data },
});
const link = (service_id: number, fields: Record<string, unknown> = {}) => ({
  object: 'team_member_service_link',
  service_id,
  duration_seconds: 3600,
  price_min_minor: null,
  price_max_minor: null,
  ...FLAGS,
  ...fields,
});
const saved = (...data: unknown[]): Reply => ({
  body: { object: 'list', data },
});
const problem = (
  status: number,
  code: string,
  errors: Array<[code: string, pointer: string, message: string]> = []
): Reply => ({
  status,
  body: {
    status,
    code,
    detail: 'Altegio says why.',
    errors: errors.map(([fieldCode, pointer, message]) => ({
      code: fieldCode,
      source: 'body',
      pointer,
      message,
    })),
  },
});
const NOT_LISTED = 'Not a service of this Location listed by listServices.';
const NOT_IN_SCHEDULE =
  'A Team Member with is_schedulable false can only be unlinked from services.';

const requests = (sent: readonly SentRequest[]) =>
  sent.map(({ method, url }) => {
    const { pathname, search } = new URL(url);
    return `${method} ${pathname.replace('/api/v3/locations/1', '')}${search}`;
  });
const WRITE = 'PATCH /team_members/5/services';

async function run(
  tool: unknown,
  args: Record<string, unknown>,
  replies: ReadonlyArray<Reply | Error>
) {
  const { result, sent } = await callV3Tool(
    tool as DefinedTool,
    { location_id: 1, team_member_id: 5, ...args },
    replies
  );
  const content = result.structuredContent as Record<string, unknown> & {
    next_step: string | null;
    error?: Record<string, unknown>;
  };
  return {
    result,
    sent: requests(sent),
    write: sent.find(({ method }) => method === 'PATCH')?.body,
    text: result.content.map((block) => block.text).join('\n'),
    content,
  };
}

describe('services_link_team_member', () => {
  const linkOne = (
    replies: ReadonlyArray<Reply | Error>,
    args: Record<string, unknown> = {}
  ) =>
    run(
      linkServiceTeamMemberTool,
      { service_id: 7, duration_seconds: 3600, ...args },
      replies
    );

  it('links with online booking on, after a look at the service', async () => {
    const { result, sent, write, content, text } = await linkOne([
      { body: service(7, { team_member_ids: [6] }) },
      saved(link(7)),
    ]);

    expect(sent).toEqual(['GET /services/7', WRITE]);
    expect(write).toEqual({ '7': { duration_seconds: 3600, ...FLAGS } });
    expect(result.isError).toBeUndefined();
    expect(content).toEqual({
      service_id: 7,
      team_member_id: 5,
      duration_seconds: 3600,
      online_booking_enabled: true,
      next_step: null,
    });
    expect(text).toBe(
      'Linked team member 5 to service 7: 60 min, online booking on.'
    );
  });

  it('reports what Altegio stored, not what was passed', async () => {
    const { content, text } = await linkOne([
      { body: service(7) },
      saved(link(7, { duration_seconds: 2700, online_booking_enabled: false })),
    ]);

    expect(content).toMatchObject({
      duration_seconds: 2700,
      online_booking_enabled: false,
    });
    expect(text).toContain('45 min, online booking off');
  });

  it('leaves a link that is there alone: the flags would overwrite it', async () => {
    const { result, sent, text, content } = await linkOne([
      { body: service(7, { team_member_ids: [5] }) },
    ]);

    expect(sent).toEqual(['GET /services/7']);
    expect(result.isError).toBe(true);
    expect(text).toContain(
      'Nothing was changed: team member 5 is already linked to service 7.'
    );
    expect(content.next_step).toContain('services_update_team_member_link');
  });

  it('suggests no other duration for a package that is linked', async () => {
    const { result, sent, text, content } = await linkOne([
      { body: service(7, { type: 'package', team_member_ids: [5] }) },
    ]);

    expect(sent).toEqual(['GET /services/7']);
    expect(result.isError).toBe(true);
    expect(text).toContain('is already linked to service 7');
    expect(text).toContain('A package has no duration of its own');
    expect(content.next_step).toBeNull();
  });

  it('sends no duration for a package, and says so', async () => {
    const { result, write, content, text } = await linkOne([
      { body: service(7, { type: 'package' }) },
      saved(link(7, { duration_seconds: null })),
    ]);

    expect(write).toEqual({ '7': FLAGS });
    expect(result.isError).toBeUndefined();
    expect(content.duration_seconds).toBeNull();
    expect(text).toContain('A package has no duration of its own');
  });

  it('links a service the read does not show yet', async () => {
    const { result, sent } = await linkOne([
      problem(404, 'resource_not_found'),
      saved(link(7)),
    ]);

    expect(sent).toEqual(['GET /services/7', WRITE]);
    expect(result.isError).toBeUndefined();
  });

  it.each([
    ['a service of another location', NOT_LISTED],
    ['a team member outside the work schedule', NOT_IN_SCHEDULE],
  ])('says nothing was changed for %s', async (_case, message) => {
    const { result, text, content } = await linkOne([
      problem(404, 'resource_not_found'),
      problem(422, 'validation_failed', [['invalid_value', '/7', message]]),
    ]);

    expect(result.isError).toBe(true);
    expect(text).toContain('Nothing was changed: Altegio refused the link');
    expect(text).toContain(message);
    expect(content.error).toMatchObject({ http_status: 422 });
    expect(content.error).not.toHaveProperty('outcome');
    // No argument of this tool can change the answer.
    expect(content.next_step).toBeNull();
  });

  it('writes nothing when the service cannot be read', async () => {
    const { result, sent, text, content } = await linkOne([
      problem(503, 'dependency_unavailable'),
    ]);

    expect(sent).toEqual(['GET /services/7']);
    expect(result.isError).toBe(true);
    expect(text).toContain('Nothing was changed');
    expect(content.error).toMatchObject({ http_status: 503 });
  });

  // Its links would say nothing about the service that was asked for.
  it('writes nothing after an answer about another service', async () => {
    const { result, sent, text } = await linkOne([{ body: service(8) }]);

    expect(sent).toEqual(['GET /services/7']);
    expect(result.isError).toBe(true);
    expect(text).toContain('Nothing was changed');
  });

  it('explains a position that fixes the services', async () => {
    const { text } = await linkOne([
      { body: service(7) },
      problem(403, 'permission_denied', [
        ['permission_denied', '/7', 'Forbidden.'],
      ]),
    ]);

    expect(text).toContain(
      'the position of the team member fixes their services'
    );
    expect(text).toContain('reconnecting does not help');
  });

  it.each([
    ['without the link', saved()],
    ['with another link', saved(link(8))],
    ['without the flags', saved({ service_id: 7, duration_seconds: 3600 })],
    ['without rows', { body: { object: 'list' } }],
  ])('does not pass an answer %s for done', async (_case, reply) => {
    const { result, content } = await linkOne([{ body: service(7) }, reply]);

    expect(result.isError).toBe(true);
    expect(content.error).toMatchObject({
      source: 'altegio',
      http_status: 200,
      outcome: 'unknown',
    });
    expect(content.next_step).toContain('services_list, passing service_id,');
  });

  it.each([299, 3500, 86700])('refuses a duration of %i', async (seconds) => {
    const { result, sent } = await linkOne([], { duration_seconds: seconds });

    expect(result.isError).toBe(true);
    expect(sent).toEqual([]);
  });

  it('names what replaced the former arguments', async () => {
    const { sent, text } = await linkOne([], {
      session_length: 3600,
      technological_card_id: 9,
    });

    expect(sent).toEqual([]);
    expect(text).toContain(
      '"session_length" is retired: Pass duration_seconds instead.'
    );
    expect(text).toContain(
      '"technological_card_id" is retired: Removed: set the Bill of Materials in Altegio.'
    );
  });

  it('links by the former name of the duration', async () => {
    const { result, sent, write, text } = await linkOne(
      [{ body: service(7) }, saved(link(7))],
      { duration_seconds: undefined, session_length: 3600 }
    );

    expect(result.isError).toBeUndefined();
    expect(sent).toEqual(['GET /services/7', WRITE]);
    expect(write).toEqual({ '7': { duration_seconds: 3600, ...FLAGS } });
    expect(text).toContain('former name of "duration_seconds"');
  });

  it('takes the empty Bill of Materials an older tool list sends', async () => {
    const { result, write } = await linkOne(
      [{ body: service(7) }, saved(link(7))],
      { technological_card_id: null }
    );

    expect(result.isError).toBeUndefined();
    expect(write).toEqual({ '7': { duration_seconds: 3600, ...FLAGS } });
  });
});

describe('services_update_team_member_link', () => {
  const update = (
    replies: ReadonlyArray<Reply | Error>,
    args: Record<string, unknown> = {}
  ) =>
    run(
      updateServiceTeamMemberTool,
      { service_id: 7, duration_seconds: 5400, ...args },
      replies
    );

  // It used to detach the Bill of Materials, or had to read and resend it.
  it('sends the duration and nothing else', async () => {
    const { result, sent, write, content, text } = await update([
      saved(link(7, { duration_seconds: 5400, online_booking_enabled: false })),
    ]);

    expect(sent).toEqual([WRITE]);
    expect(write).toEqual({ '7': { duration_seconds: 5400 } });
    expect(result.isError).toBeUndefined();
    expect(content).toEqual({
      service_id: 7,
      team_member_id: 5,
      duration_seconds: 5400,
      online_booking_enabled: false,
      next_step: null,
    });
    expect(text).toBe(
      'Updated the link of team member 5 to service 7: 90 min, online booking off.'
    );
  });

  it('changes the duration by its former name, not the Bill of Materials', async () => {
    const old = { duration_seconds: undefined, session_length: 5400 };
    const done = await update(
      [saved(link(7, { duration_seconds: 5400 }))],
      old
    );
    expect(done.write).toEqual({ '7': { duration_seconds: 5400 } });

    // null used to detach it: asked for, so it is refused, not dropped.
    const { result, sent } = await update([], {
      ...old,
      technological_card_id: null,
    });
    expect(result.isError).toBe(true);
    expect(sent).toEqual([]);
  });

  it('says how to create a link that is not there', async () => {
    const why =
      'online_booking_enabled and digital_schedule_booking_enabled are required to link a service.';
    const { result, sent, text, content } = await update([
      problem(422, 'validation_failed', [
        ['missing_field', '/7/online_booking_enabled', why],
        ['missing_field', '/7/digital_schedule_booking_enabled', why],
      ]),
    ]);

    expect(sent).toEqual([WRITE]);
    expect(result.isError).toBe(true);
    expect(text).toContain(
      'Nothing was changed: team member 5 is not linked to service 7.'
    );
    // Altegio asks for fields this tool does not have.
    expect(text).not.toContain('digital_schedule_booking_enabled');
    expect(content.next_step).toContain('services_link_team_member');
    expect(content.next_step).toContain('duration_seconds=5400');
    expect(content.error).toMatchObject({ http_status: 422 });
  });

  it('says that a package has no duration to change', async () => {
    const { result, text, content } = await update([
      problem(422, 'validation_failed', [
        [
          'invalid_value',
          '/7/duration_seconds',
          'A package link takes only online_booking_enabled and digital_schedule_booking_enabled.',
        ],
      ]),
    ]);

    expect(result.isError).toBe(true);
    expect(text).toContain('Nothing was changed');
    expect(text).toContain('A package has no duration of its own');
    expect(content.next_step).toBeNull();
  });

  it('asks to correct a value Altegio refuses', async () => {
    const { content } = await update([
      problem(422, 'validation_failed', [
        ['invalid_value', '/7/online_booking_enabled', 'Refused.'],
      ]),
    ]);

    expect(content.next_step).toContain('with the corrected arguments');
  });

  // null used to detach it, so dropping it here would hide a request.
  it.each([null, 9])(
    'refuses a Bill of Materials of %s',
    async (technological_card_id) => {
      const { result, sent, text } = await update([], {
        technological_card_id,
      });

      expect(result.isError).toBe(true);
      expect(sent).toEqual([]);
      expect(text).toContain('change the Bill of Materials in Altegio');
    }
  );
});

describe('team_members_link_services', () => {
  const linkMany = (
    service_ids: number[],
    replies: ReadonlyArray<Reply | Error>,
    args: Record<string, unknown> = {}
  ) =>
    run(
      linkTeamMemberServicesTool,
      { service_ids, duration_seconds: 3600, ...args },
      replies
    );
  const LIST = 'GET /services?limit=100';
  const ids = (count: number, from = 1) =>
    Array.from({ length: count }, (_, i) => from + i);

  it('links every new service with one request', async () => {
    const { result, sent, write, content, text } = await linkMany(
      [8, 7, 8],
      [
        list([service(7), service(8, { team_member_ids: [6] })]),
        saved(link(7), link(8)),
      ]
    );

    expect(sent).toEqual([LIST, WRITE]);
    expect(write).toEqual({
      '7': { duration_seconds: 3600, ...FLAGS },
      '8': { duration_seconds: 3600, ...FLAGS },
    });
    expect(result.isError).toBeUndefined();
    expect(content).toEqual({
      team_member_id: 5,
      linked: [8, 7],
      already_linked: [],
      failed: 0,
      errors: [],
      next_step: null,
    });
    expect(text).toBe('Linked team member 5 to 2/2 service(s).\nLinked: 8, 7');
  });

  it('leaves the links that are there alone and names them', async () => {
    const { result, write, content, text } = await linkMany(
      [7, 8, 9],
      [
        list([
          service(7, { team_member_ids: [5] }),
          service(8),
          service(9, { team_member_ids: [5, 6] }),
        ]),
        saved(link(8)),
      ]
    );

    expect(write).toEqual({ '8': { duration_seconds: 3600, ...FLAGS } });
    expect(result.isError).toBeUndefined();
    expect(content).toMatchObject({
      linked: [8],
      already_linked: [7, 9],
      failed: 0,
    });
    expect(text).toContain(
      'Already linked, left unchanged: 7, 9. To change the duration, use services_update_team_member_link.'
    );
  });

  it.each([
    ['only packages', [9], ''],
    [
      'a package among others',
      [7, 9],
      ' To change the duration of 7, use services_update_team_member_link.',
    ],
  ])('suggests no other duration for %s', async (_case, wanted, advice) => {
    const { text } = await linkMany(wanted, [
      list([
        service(7, { team_member_ids: [5] }),
        service(9, { type: 'package', team_member_ids: [5] }),
      ]),
    ]);

    expect(text).toMatch(
      new RegExp(`left unchanged: ${wanted.join(', ')}\\.${advice}$`)
    );
  });

  it('writes nothing when every service is linked already', async () => {
    const { result, sent, content } = await linkMany(
      [7],
      [list([service(7, { team_member_ids: [5] })])]
    );

    expect(sent).toEqual([LIST]);
    expect(result.isError).toBeUndefined();
    expect(content).toMatchObject({ linked: [], already_linked: [7] });
  });

  it('links the rest when a service is not at the location', async () => {
    const { result, write, content, text } = await linkMany(
      [7, 9999],
      [list([service(7)]), saved(link(7))]
    );

    expect(write).toEqual({ '7': { duration_seconds: 3600, ...FLAGS } });
    expect(result.isError).toBe(true);
    expect(content).toMatchObject({ linked: [7], failed: 1 });
    expect(content.errors).toEqual([
      'service 9999: not listed at this location; if it was just created, retry in a few seconds',
    ]);
    expect(text).toContain('Linked: 7');
    expect(text).toContain('Failed:\n  service 9999: not listed');
  });

  it('names every service it did not find', async () => {
    const { sent, content, text } = await linkMany(ids(25), [list([])]);

    expect(sent).toEqual([LIST]);
    expect(content).toMatchObject({ linked: [], failed: 25 });
    expect(text).toContain(`services ${ids(25).join(', ')}: not listed`);
  });

  it('sends a package without a duration', async () => {
    const { result, write, text } = await linkMany(
      [7, 8],
      [
        list([service(7), service(8, { type: 'package' })]),
        saved(link(7), link(8, { duration_seconds: null })),
      ]
    );

    expect(write).toEqual({
      '7': { duration_seconds: 3600, ...FLAGS },
      '8': FLAGS,
    });
    expect(result.isError).toBeUndefined();
    expect(text).toContain(
      'Without a duration, a package has none of its own: 8.'
    );
  });

  it('fails every service of a refused request with the one reason', async () => {
    const all = ids(25);
    const { result, sent, content, text } = await linkMany(all, [
      list(all.map((id) => service(id))),
      problem(
        422,
        'validation_failed',
        all.map((id) => ['invalid_value', `/${id}`, NOT_IN_SCHEDULE])
      ),
    ]);

    expect(sent).toEqual([LIST, WRITE]);
    expect(result.isError).toBe(true);
    expect(content).toMatchObject({ linked: [], failed: 25 });
    expect(content.errors).toHaveLength(1);
    expect(text).toContain(`services ${all.join(', ')}: `);
    expect(text).toContain(NOT_IN_SCHEDULE);
    expect(content.error).toMatchObject({ http_status: 422 });
    expect(content.error).not.toHaveProperty('outcome');
  });

  it.each([
    ['is refused by the server', problem(502, 'bad_gateway')],
    ['has an answer without one of them', saved(link(7))],
  ])('confirms none when the write %s', async (_case, reply) => {
    const { result, sent, content, text } = await linkMany(
      [7, 8, 9999],
      [list([service(7), service(8)]), reply]
    );

    expect(sent).toEqual([LIST, WRITE]);
    expect(result.isError).toBe(true);
    expect(content).toMatchObject({
      linked: [],
      failed: 3,
      error: { outcome: 'unknown' },
    });
    expect(text).toContain('Not confirmed: services 7, 8 may have been saved.');
    expect(text).toContain('Failed:\n  service 9999: not listed');
    expect(content.next_step).toContain('services_list');
  });

  it('asks for a new sign-in instead of reporting services', async () => {
    const { result, text, content } = await linkMany(
      [7],
      [list([service(7)]), problem(401, 'invalid_token')]
    );

    expect(result.isError).toBe(true);
    expect(content.error).toMatchObject({ http_status: 401 });
    expect(text).not.toContain('service 7');
  });

  it('writes nothing when the services cannot be read', async () => {
    const { result, sent, text } = await linkMany(
      [7],
      [problem(503, 'dependency_unavailable')]
    );

    expect(sent).toEqual([LIST]);
    expect(result.isError).toBe(true);
    expect(text).toContain('Nothing was changed');
  });

  describe('reads no more pages than it needs', () => {
    const NEXT = `${LIST}&cursor=abc`;

    it.each<[string, number[], Reply[], string[], number[]]>([
      [
        'all on the first page',
        [7],
        [list([service(7), service(8)], 'abc')],
        [LIST],
        [7],
      ],
      [
        'one on the second page',
        [7, 12],
        [list([service(7), service(8)], 'abc'), list([service(12)], 'def')],
        [LIST, NEXT],
        [7, 12],
      ],
      [
        'a missing id the page has passed',
        [6, 7],
        [list([service(7), service(8)], 'abc')],
        [LIST],
        [7],
      ],
      [
        'a missing id after the end',
        [7, 99],
        [list([service(7)], 'abc'), list([service(8)])],
        [LIST, NEXT],
        [7],
      ],
    ])('%s', async (_case, wanted, pages, reads, found) => {
      const { sent, write, content } = await linkMany(wanted, [
        ...pages,
        saved(...found.map((id) => link(id))),
      ]);

      expect(sent).toEqual([...reads, WRITE]);
      expect(Object.keys(write as object).map(Number)).toEqual(found);
      expect(content).toMatchObject({
        linked: found,
        failed: wanted.length - found.length,
      });
    });
  });

  it('takes at most 100 services', async () => {
    const { result, sent } = await linkMany(ids(101), []);

    expect(result.isError).toBe(true);
    expect(sent).toEqual([]);
  });

  it('links by the former name of the duration', async () => {
    const { result, write } = await linkMany(
      [7],
      [list([service(7)]), saved(link(7))],
      { duration_seconds: undefined, session_length: 3600 }
    );

    expect(result.isError).toBeUndefined();
    expect(write).toEqual({ '7': { duration_seconds: 3600, ...FLAGS } });
  });

  it('names what replaced the former arguments', async () => {
    const { sent, text } = await linkMany([7], [], { session_length: 3600 });

    expect(sent).toEqual([]);
    expect(text).toContain('Pass duration_seconds instead.');
  });
});
