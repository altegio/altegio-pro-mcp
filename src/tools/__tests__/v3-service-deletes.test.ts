/**
 * `services_delete` and `services_unlink_team_member` through API v3: the
 * question asked before the write, the exact request, and the refusals.
 */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { Server } from '@modelcontextprotocol/server';
import {
  deleteServiceTool,
  unlinkServiceTeamMemberTool,
} from '../definitions/index.js';
import type { DefinedTool } from '../factory.js';
import { registerTools } from '../registry.js';
import {
  callV3Tool,
  withV3Client,
  type Reply,
  type SentRequest,
} from './helpers/v3.js';

const ORIGIN = 'https://api.example.test/api/v3';
const SERVICE = `${ORIGIN}/locations/1/services/7`;
const MEMBER = `${ORIGIN}/locations/1/team_members/5`;

const haircut: Reply = {
  body: {
    id: 7,
    object: 'service',
    type: 'simple',
    name: 'Haircut',
    online_booking_name: 'Haircut',
    team_member_ids: [5, 6],
  },
};
const ann: Reply = { body: { id: 5, object: 'team_member', name: 'Ann' } };
const unlinked: Reply = { body: { object: 'list', data: [] } };
const problem = (status: number, code: string, detail: string): Reply => ({
  status,
  body: { status, code, detail },
});
const urls = (sent: readonly SentRequest[]) =>
  sent.map(({ method, url }) => `${method} ${url}`);

/**
 * Ask for the tool over a real session, then repeat the call with the token
 * the answer carries. `asked` is what was sent before the repeat.
 */
async function askThenRun(
  name: string,
  args: Record<string, unknown>,
  replies: ReadonlyArray<Reply | Error>
) {
  const { result, sent } = await withV3Client(replies, async (altegio) => {
    const requests = jest.spyOn(global, 'fetch');
    const server = new Server(
      { name: 'delete-test', version: '0.0.0' },
      { capabilities: { tools: {} } }
    );
    registerTools(server, altegio);
    const client = new Client({ name: 'delete-test', version: '0.0.0' });
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
    const call = (extra: Record<string, unknown> = {}) =>
      client.callTool({
        name,
        arguments: { ...args, ...extra },
      }) as Promise<CallToolResult>;
    try {
      const question = await call();
      const asked = requests.mock.calls.length;
      const token = (question.structuredContent as Record<string, unknown>)
        .confirmation_token;
      const answer = await call({ confirmation_token: token });
      return { question, answer, asked };
    } finally {
      await client.close();
      await server.close();
    }
  });
  const { question, answer, asked } = result;
  return {
    question: textOf(question),
    answer,
    asked: urls(sent.slice(0, asked)),
    written: sent.slice(asked),
  };
}

const textOf = (result: {
  content: ReadonlyArray<{ type: string; text?: unknown }>;
}) => result.content.map((block) => String(block.text ?? '')).join('\n');

describe('services_delete', () => {
  const tool = deleteServiceTool as DefinedTool;
  const args = { location_id: 1, service_id: 7 };

  it('names the service and the consequence, then deletes it', async () => {
    const { question, answer, asked, written } = await askThenRun(
      'services_delete',
      args,
      [haircut, { status: 204 }]
    );

    expect(asked).toEqual([`GET ${SERVICE}`]);
    expect(question).toContain(
      'service 7 at location 1, linked to 2 team member(s): "Haircut"'
    );
    expect(question).toContain(
      'The service is removed from the location with every team-member link, and it leaves the packages that include it; they keep their price until someone edits them. Altegio refuses to delete a service managed by the chain or included in a membership with active auto-renewal. Appointments already booked are kept. To only take it off online booking, cancel here and call services_update with online_booking_enabled=false.'
    );
    expect(urls(written)).toEqual([`DELETE ${SERVICE}`]);
    expect(written[0]!.body).toBeUndefined();
    expect(answer.isError).not.toBe(true);
    expect(textOf(answer)).toContain('Deleted service 7 from location 1.');
  });

  it('keeps the ids in the question when the name is very long', async () => {
    const { question } = await askThenRun('services_delete', args, [
      { body: { ...(haircut.body as object), name: 'x'.repeat(300) } },
      { status: 204 },
    ]);

    expect(question).toContain('service 7 at location 1');
  });

  it('asks by id when the service cannot be read', async () => {
    const { question, asked, written } = await askThenRun(
      'services_delete',
      args,
      [problem(403, 'permission_denied', 'No right'), { status: 204 }]
    );

    expect(asked).toEqual([`GET ${SERVICE}`]);
    expect(question).toContain('service 7 at location 1');
    expect(urls(written)).toEqual([`DELETE ${SERVICE}`]);
  });

  it('says a missing service may be gone already', async () => {
    const { result } = await callV3Tool(tool, args, [
      problem(404, 'resource_not_found', 'Not found'),
    ]);

    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain(
      'Not found: it may have been deleted earlier, or the id is wrong.'
    );
    expect(result.structuredContent).toMatchObject({
      error: { http_status: 404 },
    });
  });

  it('passes on why Altegio keeps the service', async () => {
    const { result, sent } = await callV3Tool(tool, args, [
      problem(409, 'conflict', 'The service is managed by the chain.'),
    ]);

    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain('The service is managed by the chain.');
    expect(sent).toHaveLength(1);
  });

  it.each<[string, Reply | Error]>([
    ['a lost answer', new TypeError('fetch failed')],
    ['a page instead of 204', { status: 200, body: '<html>' }],
  ])('does not call %s a failure', async (_case, reply) => {
    const { result, sent } = await callV3Tool(tool, args, [reply]);

    expect(result.isError).toBe(true);
    expect(result.structuredContent).toMatchObject({
      next_step: expect.stringContaining('with services_list') as string,
      error: { outcome: 'unknown' },
    });
    expect(sent).toHaveLength(1);
  });
});

describe('services_unlink_team_member', () => {
  const tool = unlinkServiceTeamMemberTool as DefinedTool;
  const args = { location_id: 1, service_id: 7, team_member_id: 5 };

  it('names both, then sends null for the service', async () => {
    const { question, answer, asked, written } = await askThenRun(
      'services_unlink_team_member',
      args,
      [haircut, ann, unlinked]
    );

    expect([...asked].sort()).toEqual([`GET ${SERVICE}`, `GET ${MEMBER}`]);
    expect(question).toContain(
      'team member 5 from service 7 at location 1: Ann, "Haircut"'
    );
    expect(question).toContain('They stop offering this service');
    expect(urls(written)).toEqual([`PATCH ${MEMBER}/services`]);
    expect(written[0]!.body).toEqual({ '7': null });
    expect(answer.isError).not.toBe(true);
    // The same answer whether or not there was a link.
    expect(textOf(answer)).toContain(
      'Team member 5 is not linked to service 7 now.'
    );
  });

  it.each<[string, Reply[]]>([
    ['the service', [problem(403, 'permission_denied', 'No right'), ann]],
    ['the team member', [haircut, problem(404, 'resource_not_found', 'No')]],
  ])('asks by id when %s cannot be read', async (_case, reads) => {
    const { question, written } = await askThenRun(
      'services_unlink_team_member',
      args,
      [...reads, unlinked]
    );

    expect(question).toContain('team member 5 from service 7 at location 1');
    expect(urls(written)).toEqual([`PATCH ${MEMBER}/services`]);
  });

  it('sends only what its binding declares', async () => {
    const { result, sent } = await callV3Tool(tool, args, [unlinked]);

    expect(result.isError).toBeUndefined();
    expect(sent[0]!.body).toEqual({ '7': null });
  });

  it('says which of the two is missing', async () => {
    const { result } = await callV3Tool(tool, args, [
      problem(404, 'resource_not_found', 'Not found'),
    ]);

    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain('No such team member at this location');
  });

  it('names the position when the refusal may come from it', async () => {
    // What Altegio answers when the position fixes the services: the same for
    // an owner, and without a word about the position.
    const { result } = await callV3Tool(tool, args, [
      {
        status: 403,
        body: {
          status: 403,
          code: 'permission_denied',
          detail: 'Permission denied.',
          errors: [
            {
              source: 'body',
              pointer: '/7',
              code: 'permission_denied',
              message: 'The token subject is not allowed to change /7.',
            },
          ],
        },
      },
    ]);

    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain(
      'the position of the team member fixes their services'
    );
    expect(textOf(result)).not.toContain('Ask a location owner to grant it');
  });

  it('keeps the advice for an access that was not granted', async () => {
    const { result } = await callV3Tool(tool, args, [
      problem(403, 'missing_scope', 'Missing scope'),
    ]);

    expect(textOf(result)).toContain('Reconnect Altegio');
    expect(textOf(result)).not.toContain('position');
  });

  it('does not call a lost answer a failure', async () => {
    const { result, sent } = await callV3Tool(tool, args, [
      new TypeError('fetch failed'),
    ]);

    expect(result.structuredContent).toMatchObject({
      next_step: expect.stringContaining('with services_list') as string,
      error: { outcome: 'unknown' },
    });
    expect(sent).toHaveLength(1);
  });
});
