/**
 * Deleting a team member through API v3: what the person is told before they
 * agree, what is sent after it, and the refusals Altegio answers with.
 */
import { deleteStaffTool } from '../definitions/index.js';
import type { DefinedTool } from '../factory.js';
import { callThroughGate, confirmCall } from './helpers/v3-gate.js';
import { callV3Tool, type Reply } from './helpers/v3.js';

const TOOL = 'team_members_delete';
const args = { location_id: 1, team_member_id: 5 };
const READ = 'GET /locations/1/team_members/5';

const problem = (
  status: number,
  code: string,
  detail: string,
  headers?: Record<string, string>
): Reply => ({
  status,
  body: { type: 't', title: 'x', status, code, detail },
  ...(headers ? { headers } : {}),
});
const ann: Reply = {
  body: {
    id: 5,
    object: 'team_member',
    name: 'Ann Lee',
    specialization: 'Stylist',
    position_id: 15,
  },
};
const missingScope = (scope: string) =>
  problem(403, 'missing_scope', 'The token lacks a scope.', {
    'www-authenticate': `Bearer error="insufficient_scope", scope="${scope}"`,
  });

const ask = (reply: Reply) => callThroughGate(TOOL, args, [reply]);
/** The deletion after the person agreed, answered by `reply`. */
const deleteWith = async (reply: Reply | Error) =>
  confirmCall(TOOL, args, await ask(ann), [reply]);

it('names the team member, and deletes them only after the person agreed', async () => {
  const shown = await ask(ann);

  expect(shown.sent).toEqual([READ]);
  expect(shown.text).toContain(
    'Delete team member — team member 5 at location 1: "Ann Lee", Stylist.'
  );

  const done = await confirmCall(TOOL, args, shown, [{ status: 204 }]);
  expect(done.sent).toEqual(['DELETE /locations/1/team_members/5']);
  expect(done.requests[0]?.body).toBeUndefined();
  expect(done.result.isError).toBeUndefined();
  expect(done.text).toContain('Deleted team member 5 from location 1.');
});

it('says what stays behind and what only Altegio can do', async () => {
  const { text } = await ask(ann);

  expect(text).toContain(
    'Appointments, future ones too, stay assigned to them: move those first.'
  );
  expect(text).toContain(
    'They can be restored only in Altegio: within 24 hours, or usually only after 30 days.'
  );
  expect(text).toContain(
    'If they have a login, Altegio may refuse until their access is revoked.'
  );
});

it('names a team member without a specialization by the name alone', async () => {
  const { text } = await ask({
    body: { id: 5, object: 'team_member', name: 'Ann Lee', specialization: '' },
  });

  expect(text).toContain('team member 5 at location 1: "Ann Lee".');
});

it('asks by id when the team member cannot be read', async () => {
  const shown = await ask(problem(403, 'permission_denied', 'No access'));

  expect(shown.sent).toEqual([READ]);
  expect(shown.text).toContain(
    'Delete team member — team member 5 at location 1.'
  );
  expect(shown.result.structuredContent).toMatchObject({
    status: 'confirmation_required',
  });
});

it('does not name a person from an answer about someone else', async () => {
  const shown = await ask({
    body: { id: 6, object: 'team_member', name: 'Bob', specialization: '' },
  });

  expect(shown.text).toContain(
    'Delete team member — team member 5 at location 1.'
  );
  expect(shown.text).not.toContain('Bob');
});

it('says to revoke the access first when the team member has a login', async () => {
  const { result, text } = await deleteWith(
    missingScope('team_members:manage_access')
  );

  expect(result.isError).toBe(true);
  expect(text).toContain(
    "Ask the user to revoke the team member's access in Altegio first, then retry."
  );
  expect(text).not.toContain('Reconnect Altegio');
  expect(result.structuredContent).toMatchObject({
    error: { http_status: 403, code: 'missing_scope' },
  });
});

it.each([
  [
    'the consent lacks the write itself',
    missingScope('team_members:write'),
    'Reconnect Altegio in the app',
  ],
  [
    'the user may not delete',
    problem(403, 'permission_denied', 'Deleting users is not allowed.'),
    'Ask a location owner to grant it',
  ],
])('keeps the usual advice when %s', async (_case, reply, advice) => {
  const { result, text } = await deleteWith(reply);

  expect(result.isError).toBe(true);
  expect(text).toContain(advice);
  expect(text).not.toContain('revoke');
});

it('gives the reason when the last owner is linked to the team member', async () => {
  const { result, text } = await deleteWith(
    problem(409, 'last_location_owner', 'The last owner of the Location.')
  );

  expect(result.isError).toBe(true);
  expect(text).toContain('The last owner of the Location.');
});

it('does not report a team member who is already gone as deleted', async () => {
  const { result, text } = await deleteWith(
    problem(404, 'resource_not_found', 'Resource not found.')
  );

  expect(result.isError).toBe(true);
  expect(text).toContain(
    'Not found: it may have been deleted earlier, or the id is wrong.'
  );
});

it.each<[string, Reply | Error]>([
  ['a 502', { status: 502 }],
  ['a timeout', new DOMException('deadline exceeded', 'TimeoutError')],
])('does not take %s for a refusal, and does not repeat', async (_c, reply) => {
  const { result, sent } = await callV3Tool(
    deleteStaffTool as DefinedTool,
    args,
    [reply]
  );

  expect(sent).toHaveLength(1);
  expect(result.structuredContent).toMatchObject({
    error: { outcome: 'unknown' },
    // By id: the list leaves dismissed team members out, so one still there
    // would look deleted.
    next_step: expect.stringMatching(
      /team_members_list.*team_member_id/
    ) as string,
  });
});
