/**
 * What an agent is told to do after each refusal of API v3. The status, the
 * code and Altegio's own words travel next to the advice, never instead of it.
 */
import { withV3Client } from '../../../tools/__tests__/helpers/v3.js';
import {
  AuthenticationError,
  ToolInputError,
  type AltegioApiError,
} from '../../../utils/errors.js';
import { v3Error, type V3Hints } from '../errors.js';
import { callV3 } from '../http.js';
import type { V3OperationId } from '../operations.js';

const problem = (code: string, errors?: unknown[]) => ({
  type: `https://developer.alteg.io/en/b2b-v3/problems#${code}`,
  title: 'Refused',
  status: 400,
  code,
  detail: 'Altegio says why.',
  instance: 'urn:altegio:request:req_1',
  ...(errors ? { errors } : {}),
});

function errorFor(
  status: number,
  body: unknown,
  options: {
    method?: 'get' | 'post' | 'patch' | 'delete';
    headers?: Record<string, string>;
    hints?: V3Hints;
  } = {}
): AltegioApiError {
  return v3Error({ status, headers: new Headers(options.headers) }, body, {
    method: options.method ?? 'get',
    context: 'list resources',
    ...(options.hints ? { hints: options.hints } : {}),
  });
}

describe('v3Error', () => {
  it.each([
    [403, 'missing_scope', 'Reconnect Altegio in the app'],
    [403, 'permission_denied', 'Ask a location owner to grant it'],
    [403, 'unsupported_token_subject', 'Ask a location owner to grant it'],
    [403, 'subscription_inactive', 'no active Altegio licence'],
    [404, 'resource_not_found', 'Not found. Check the ids.'],
    [409, 'conflict', 'because of the current state'],
    [400, 'bad_request', 'Correct the fields listed below and retry.'],
    [422, 'validation_failed', 'Correct the fields listed below and retry.'],
    [429, 'rate_limit_exceeded', 'Wait a few seconds before the next request'],
    [500, 'internal_error', 'temporarily unavailable. Retry in a moment.'],
    [503, 'dependency_unavailable', 'temporarily unavailable.'],
    [307, 'moved', 'unexpected status; the request was not completed'],
    [410, 'result_expired', 'unexpected status; the request was not completed'],
  ])('answers %i %s with what to do', (status, code, guidance) => {
    const error = errorFor(status, problem(code));

    expect(error.message).toContain(`HTTP ${status}`);
    expect(error.message).toContain(guidance);
    expect(error.message).toContain('"Altegio says why."');
    expect(error.message.indexOf(guidance)).toBeLessThan(
      error.message.indexOf('Altegio says why.')
    );
    expect(error.failure).toMatchObject({
      source: 'altegio',
      http_status: status,
      code,
      detail: 'Altegio says why.',
      request_id: 'urn:altegio:request:req_1',
    });
  });

  it('asks for a new sign-in after a 401', () => {
    const error = errorFor(401, problem('invalid_token'));

    expect(error).toBeInstanceOf(AuthenticationError);
    expect(error.failure).toMatchObject({
      http_status: 401,
      code: 'invalid_token',
    });
  });

  it('does not send the user for new access when the licence ended', () => {
    const { message } = errorFor(403, problem('subscription_inactive'));

    expect(message).not.toMatch(/approve/i);
    expect(message).toContain('reconnecting or more permissions do not help');
  });

  it('tells a missing right from a missing consent', () => {
    expect(errorFor(403, problem('permission_denied')).message).toContain(
      'reconnecting does not help'
    );
    expect(errorFor(403, problem('missing_scope')).message).toContain(
      'approve the requested access'
    );
  });

  it('gives the hint of a call only for a missing right', () => {
    const hints = { forbidden: 'The right of this call.' };

    expect(
      errorFor(403, problem('permission_denied'), { hints }).message
    ).toContain('The right of this call.');
    for (const code of ['unsupported_token_subject', 'something_new']) {
      expect(errorFor(403, problem(code), { hints }).message).not.toContain(
        'The right of this call.'
      );
    }
  });

  describe('the scope a 403 asks for', () => {
    const hints = {
      missingScope: { 'team_members:manage_access': 'Revoke the login first.' },
    };
    const challenge = (scope: string) => ({
      'www-authenticate': `Bearer error="insufficient_scope", scope="${scope}", resource_metadata="https://api.example.test/.well-known/oauth-protected-resource"`,
    });
    const refusal = (code: string, headers?: Record<string, string>) =>
      errorFor(403, problem(code), {
        method: 'delete',
        hints,
        ...(headers ? { headers } : {}),
      }).message;

    it('gets the hint of the call for that scope', () => {
      const message = refusal(
        'missing_scope',
        challenge('team_members:manage_access')
      );

      expect(message).toContain('Revoke the login first.');
      expect(message).not.toContain('Reconnect Altegio');
    });

    it.each([
      ['another scope', challenge('team_members:write')],
      ['no scope', undefined],
    ])('keeps the general advice for %s', (_case, headers) => {
      const message = refusal('missing_scope', headers);

      expect(message).toContain('Reconnect Altegio in the app');
      expect(message).not.toContain('Revoke the login first.');
    });

    it('is not looked at when a right is missing', () => {
      expect(
        refusal('permission_denied', challenge('team_members:manage_access'))
      ).toContain('Ask a location owner to grant it');
    });
  });

  it('lists the refused fields with their pointers', () => {
    const error = errorFor(
      422,
      problem('validation_failed', [
        {
          code: 'invalid_value',
          source: 'query',
          pointer: 'limit',
          message: 'Must be 1 to 100.',
        },
      ])
    );

    expect(error).toBeInstanceOf(ToolInputError);
    expect(error.failure?.errors).toEqual([
      {
        source: 'query',
        pointer: 'limit',
        code: 'invalid_value',
        message: 'Must be 1 to 100.',
      },
    ]);
    expect(error.message).toContain('limit invalid_value "Must be 1 to 100."');
  });

  it.each([
    'expired_cursor',
    'invalid_cursor',
    'foreign_cursor',
    'filter_changed',
  ])('starts over after %s', (code) => {
    const error = errorFor(
      422,
      problem('validation_failed', [
        { code, source: 'query', pointer: 'cursor', message: 'No.' },
      ])
    );

    expect(error.message).toContain(
      'The cursor is no longer valid. Start again without cursor.'
    );
    expect(error.message).not.toContain('Correct the fields');
  });

  it('prefers the hints of the call', () => {
    const hints = { notFound: 'No such client.', conflict: 'Still in use.' };

    expect(
      errorFor(404, problem('resource_not_found'), { hints }).message
    ).toContain('No such client.');
    expect(errorFor(409, problem('conflict'), { hints }).message).toContain(
      'Still in use.'
    );
  });

  it('names the wait Altegio asked for', () => {
    const error = errorFor(429, problem('rate_limit_exceeded'), {
      headers: { 'retry-after': '7' },
    });

    expect(error.message).toContain('Wait 7 seconds');
    expect(error.failure?.retry_after).toBe(7);
  });

  it('never advises to repeat a write after a 5xx', () => {
    const { message } = errorFor(503, problem('dependency_unavailable'), {
      method: 'post',
    });

    expect(message).not.toMatch(/retry/i);
  });

  it('does not quote a page that is not JSON', () => {
    const error = errorFor(502, undefined);

    expect(error.message).toContain('HTTP 502');
    expect(error.failure?.detail).toBeNull();
  });
});

describe('callV3', () => {
  it('raises that error, with the hints of the call', async () => {
    const { result } = await withV3Client(
      [{ status: 404, body: problem('resource_not_found') }],
      (client) =>
        callV3(
          client,
          'getPosition',
          { path: { location_id: 1, position_id: 2 } },
          'read a position',
          { notFound: 'No such position.' }
        ).then(
          () => undefined,
          (error: unknown) => error as AltegioApiError
        )
    );

    expect(result?.message).toContain('No such position.');
    expect(result?.failure).toMatchObject({ http_status: 404 });
  });

  it('names a success answer it cannot use', async () => {
    const { result } = await withV3Client([{ body: '<html>' }], (client) =>
      callV3(
        client,
        'listResources',
        { path: { location_id: 1 } },
        'list resources'
      ).then(
        () => undefined,
        (error: unknown) => error as AltegioApiError
      )
    );

    expect(result?.message).toContain('HTTP 200');
    expect(result?.message).toContain('without the data needed');
    expect(result?.failure).toMatchObject({ http_status: 200 });
  });

  const positionAt1 = { path: { location_id: 1, position_id: 2 } };

  it.each([{}, [], { id: 2 }])(
    'does not take %j for the object it asked for',
    async (body) => {
      const { result } = await withV3Client([{ status: 200, body }], (client) =>
        callV3(client, 'getPosition', positionAt1, 'read a position').then(
          () => undefined,
          (error: unknown) => error as AltegioApiError
        )
      );

      expect(result?.message).toContain('without the data needed');
    }
  );

  // The confirmation of a deletion names what was read, and a create reports
  // the new id: neither may come from an answer about something else.
  it.each<
    [string, V3OperationId, Record<string, number>, Record<string, unknown>]
  >([
    [
      'another object',
      'getTeamMember',
      { location_id: 1, team_member_id: 5 },
      { id: 6 },
    ],
    [
      'an object without an id',
      'getTeamMember',
      { location_id: 1, team_member_id: 5 },
      {},
    ],
    ['a new object without an id', 'createPosition', { location_id: 1 }, {}],
    [
      'a new object with an unusable id',
      'createPosition',
      { location_id: 1 },
      { id: '7' },
    ],
  ])('does not take %s for the answer', async (_case, op, path, fields) => {
    const { result } = await withV3Client(
      [{ status: 200, body: { object: 'thing', name: 'Ann', ...fields } }],
      (client) =>
        callV3(client, op, { path }, 'do it').then(
          () => undefined,
          (error: unknown) => error as AltegioApiError
        )
    );

    expect(result?.message).toContain('without the data needed to do it');
    expect(result?.failure).toMatchObject({
      source: 'altegio',
      http_status: 200,
    });
  });

  it('asks for no id where the object has none', async () => {
    const schedule = { object: 'team_member_schedule', days: [] };
    const { result } = await withV3Client([{ body: schedule }], (client) =>
      callV3(
        client,
        'getTeamMemberSchedule',
        { path: { location_id: 1, team_member_id: 5 } },
        'read the schedule'
      )
    );

    expect(result).toEqual(schedule);
  });

  it.each([
    [204, undefined, undefined],
    [200, '<html>Please wait</html>', 'without the data needed'],
    [202, undefined, 'without the data needed'],
  ])(
    'takes only 204 for a deletion: HTTP %i',
    async (status, body, message) => {
      const { result } = await withV3Client([{ status, body }], (client) =>
        callV3(client, 'deletePosition', positionAt1, 'delete a position').then(
          () => undefined,
          (error: unknown) => (error as AltegioApiError).message
        )
      );

      if (message === undefined) expect(result).toBeUndefined();
      else expect(result).toContain(message);
    }
  );
});
