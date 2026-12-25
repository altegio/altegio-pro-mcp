/**
 * The destructive-confirmation gate, end to end over a real MCP session.
 *
 * Everything here goes through `Client` ↔ `Server` on a linked in-memory
 * transport pair, so the client capabilities the server reads are the ones a
 * real host negotiated at `initialize`, and `tools/call` takes the same path a
 * host takes. The two cases the feature exists for are the two hosts below:
 * one that declares `elicitation`, and one that does not.
 */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { Server } from '@modelcontextprotocol/server';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import {
  ElicitRequestSchema,
  type CallToolResult,
  type ElicitRequestFormParams,
  type ElicitResult,
} from '@modelcontextprotocol/sdk/types.js';
import { registerTools } from '../tools/registry.js';
import { CONFIRMATION_TOKEN_ARG } from '../tools/confirmation.js';
import type { AltegioClient } from '../providers/altegio-client.js';
import { createLogger } from '../utils/logger.js';

const LOCATION = 4564;
const TEAM_MEMBER = 123;
const SERVICE = 789;
const TEAM_MEMBER_PATH = `/locations/${LOCATION}/team_members/${TEAM_MEMBER}`;

type ElicitAnswer = 'accept' | 'decline' | 'cancel';

interface Harness {
  client: Client;
  /** The path of every deletion Altegio received. */
  deleted: jest.Mock;
  /** Every request to API v3: path, method, body. */
  v3: jest.Mock;
  elicitations: Array<{
    message: string;
    requestedSchema: ElicitRequestFormParams['requestedSchema'];
  }>;
  close: () => Promise<void>;
}

/** Stub the target reads and writes without touching real business data. */
function altegioStub(v3: jest.Mock): AltegioClient {
  return {
    isAuthenticated: () => true,
    userTokenKind: () => 'oauth',
    apiV3Request: v3,
  } as unknown as AltegioClient;
}

async function connect(options: {
  elicitation: boolean | 'form' | 'url';
  answer?: ElicitAnswer;
  content?: ElicitResult['content'];
  /** Reply with an error instead of an answer, like a host with a broken UI. */
  broken?: boolean;
  /**
   * Never answer, like a host that declares elicitation and shows no prompt;
   * the request ends only when the server cancels it.
   */
  silent?: boolean;
  /** Answer this many prompts as `answer` says, then fall silent. */
  silentAfter?: number;
  /** Declare elicitation without handling it, like a half-built host. */
  noHandler?: boolean;
  elicitationTimeoutMs?: number;
}): Promise<Harness> {
  const deleted = jest.fn();
  const v3 = jest.fn(async (path: string, init?: RequestInit) => {
    if (init?.method === 'DELETE') {
      deleted(path);
      return new Response(null, { status: 204 });
    }
    return Response.json(
      path.endsWith(`/services/${SERVICE}`)
        ? { object: 'service', id: SERVICE, name: 'Test service' }
        : path.endsWith(`/team_members/${TEAM_MEMBER}`)
          ? {
              object: 'team_member',
              id: TEAM_MEMBER,
              name: 'Ivan Petrov',
              specialization: 'Stylist',
            }
          : { object: 'list', data: [], has_more: false, next_cursor: null }
    );
  });
  const elicitations: Harness['elicitations'] = [];

  const server = new Server(
    { name: 'test-server', version: '0.0.0' },
    { capabilities: { tools: {} } }
  );
  registerTools(server, altegioStub(v3), {
    ...(options.elicitationTimeoutMs !== undefined
      ? { elicitationTimeoutMs: options.elicitationTimeoutMs }
      : {}),
  });

  const client = new Client(
    { name: 'test-host', version: '0.0.0' },
    {
      capabilities: options.elicitation
        ? {
            elicitation:
              options.elicitation === 'form'
                ? { form: {} }
                : options.elicitation === 'url'
                  ? { url: {} }
                  : {},
          }
        : {},
    }
  );

  if (options.elicitation && !options.noHandler) {
    client.setRequestHandler(ElicitRequestSchema, async (request, extra) => {
      const params = request.params;
      if (params.mode === 'url') throw new Error('Unexpected URL elicitation');
      elicitations.push({
        message: params.message,
        requestedSchema: params.requestedSchema,
      });
      if (options.broken) throw new Error('confirmation UI unavailable');
      if (
        options.silent ||
        (options.silentAfter !== undefined &&
          elicitations.length > options.silentAfter)
      ) {
        return new Promise<never>((_resolve, reject) => {
          extra.signal.addEventListener('abort', () =>
            reject(new Error('cancelled by the server'))
          );
        });
      }

      const answer = options.answer ?? 'accept';
      return answer === 'accept'
        ? {
            action: 'accept',
            ...(options.content !== undefined
              ? { content: options.content }
              : {}),
          }
        : { action: answer };
    });
  }

  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();
  await Promise.all([
    client.connect(clientTransport),
    server.connect(serverTransport),
  ]);

  return {
    client,
    deleted,
    v3,
    elicitations,
    close: async () => {
      await client.close();
      await server.close();
    },
  };
}

function firstText(result: CallToolResult): string {
  const block = result.content[0];
  return block && block.type === 'text' ? block.text : '';
}

function tokenOf(result: CallToolResult): string {
  return new RegExp(`${CONFIRMATION_TOKEN_ARG}="([^"]+)"`).exec(
    firstText(result)
  )![1]!;
}

/** The `tool_call` lines logged while `run` ran. */
async function toolCallLines(
  run: () => Promise<void>
): Promise<Array<Record<string, unknown>>> {
  const log = createLogger('tool-calls');
  const info = jest.spyOn(log, 'info');
  const error = jest.spyOn(log, 'error');
  try {
    await run();
    return [...info.mock.calls, ...error.mock.calls]
      .map(([fields]) => fields as unknown as Record<string, unknown>)
      .filter((fields) => fields.event === 'tool_call');
  } finally {
    info.mockRestore();
    error.mockRestore();
  }
}

async function callDeleteStaff(
  client: Client,
  args: Record<string, unknown> = {}
): Promise<CallToolResult> {
  return (await client.callTool({
    name: 'team_members_delete',
    arguments: {
      location_id: LOCATION,
      team_member_id: TEAM_MEMBER,
      ...args,
    },
  })) as CallToolResult;
}

describe('destructive confirmation — host WITH elicitation', () => {
  it('asks the operator before deleting, naming the person and the consequence', async () => {
    const h = await connect({ elicitation: true, answer: 'accept' });
    try {
      const result = await callDeleteStaff(h.client);

      expect(h.elicitations).toHaveLength(1);
      // The name comes from the API read, not from the raw ID.
      expect(h.elicitations[0]!.message).toContain('Ivan Petrov');
      expect(h.elicitations[0]!.message).toContain('Stylist');
      expect(h.elicitations[0]!.message).toContain(
        `team member ${TEAM_MEMBER}`
      );
      expect(h.elicitations[0]!.message).toContain('can no longer be booked');
      expect(h.elicitations[0]!.requestedSchema).toEqual({
        type: 'object',
        properties: {},
      });

      expect(h.deleted).toHaveBeenCalledWith(TEAM_MEMBER_PATH);
      expect(firstText(result)).toContain('Deleted team member');
    } finally {
      await h.close();
    }
  });

  it.each([
    [true, 'accept'],
    ['form', 'accept'],
    [true, 'decline'],
    [true, 'cancel'],
  ] as const)(
    'handles service unlink with capability %s and action %s',
    async (elicitation, answer) => {
      const h = await connect({ elicitation, answer });
      try {
        const result = await h.client.callTool({
          name: 'services_unlink_team_member',
          arguments: {
            location_id: LOCATION,
            service_id: SERVICE,
            team_member_id: TEAM_MEMBER,
          },
        });
        const writes = h.v3.mock.calls
          .map(([path, init]) => [path, init] as [string, RequestInit])
          .filter(([, init]) => init.method === 'PATCH');
        if (answer === 'accept') {
          expect(result.isError).not.toBe(true);
          expect(writes).toHaveLength(1);
          expect(writes[0]![0]).toBe(
            `/locations/${LOCATION}/team_members/${TEAM_MEMBER}/services`
          );
          expect(writes[0]![1].body).toBe(JSON.stringify({ [SERVICE]: null }));
        } else {
          expect(result.isError).toBe(true);
          expect(writes).toEqual([]);
        }
        expect(h.elicitations[0]!.message).toContain('Test service');
      } finally {
        await h.close();
      }
    }
  );

  it.each<NonNullable<ElicitResult['content']>>([{}, { decision: 'confirm' }])(
    'accepts submitted content %j without a second confirmation field',
    async (content) => {
      const h = await connect({ elicitation: true, content });
      try {
        const result = await callDeleteStaff(h.client);
        expect(result.isError).not.toBe(true);
        expect(h.deleted).toHaveBeenCalledTimes(1);
      } finally {
        await h.close();
      }
    }
  );

  it.each([
    ['decline', 'Confirmation declined'],
    ['cancel', 'Confirmation dismissed by the host'],
  ] as const)(
    'does not delete when the host answers %s',
    async (answer, message) => {
      const h = await connect({ elicitation: true, answer });
      try {
        const result = await callDeleteStaff(h.client);
        expect(h.elicitations).toHaveLength(1);
        expect(h.deleted).not.toHaveBeenCalled();
        expect(result.isError).toBe(true);
        expect(firstText(result)).toContain(message);
      } finally {
        await h.close();
      }
    }
  );

  it('logs a decline as a confirmation error, not as a confirmation request', async () => {
    const h = await connect({ elicitation: true, answer: 'decline' });
    try {
      const lines = await toolCallLines(async () => {
        await callDeleteStaff(h.client);
      });
      expect(lines).toEqual([
        expect.objectContaining({
          tool: 'team_members_delete',
          outcome: 'error',
          error_class: 'confirmation_declined',
          error_type: 'confirmation',
          confirmation: 'declined',
        }),
      ]);
    } finally {
      await h.close();
    }
  });

  it('does not delete, and issues no token, when the host answers with an error', async () => {
    const h = await connect({ elicitation: true, broken: true });
    try {
      let result: CallToolResult | undefined;
      const lines = await toolCallLines(async () => {
        result = await callDeleteStaff(h.client);
      });
      expect(h.deleted).not.toHaveBeenCalled();
      expect(result!.isError).toBe(true);
      expect(firstText(result!)).toContain('could not obtain confirmation');
      expect(firstText(result!)).not.toContain(CONFIRMATION_TOKEN_ARG);
      expect(lines).toEqual([
        expect.objectContaining({
          outcome: 'error',
          error_class: 'confirmation_failed',
          confirmation: 'elicitation_failed',
        }),
      ]);
    } finally {
      await h.close();
    }
  });

  it('falls back to the token when the host declares elicitation and has no handler', async () => {
    const h = await connect({ elicitation: true, noHandler: true });
    try {
      let result: CallToolResult | undefined;
      const lines = await toolCallLines(async () => {
        result = await callDeleteStaff(h.client);
      });
      expect(h.deleted).not.toHaveBeenCalled();
      expect(result!.isError).toBeFalsy();
      expect(result!.structuredContent).toMatchObject({
        status: 'confirmation_required',
        changed: false,
      });
      expect(firstText(result!)).toContain(
        'could not be sent the confirmation prompt'
      );
      expect(lines).toEqual([
        expect.objectContaining({
          outcome: 'error',
          error_class: 'confirmation_failed',
          confirmation: 'elicitation_undeliverable',
        }),
      ]);
    } finally {
      await h.close();
    }
  });

  it('leaves non-destructive tools alone', async () => {
    const h = await connect({ elicitation: true });
    try {
      const result = await h.client.callTool({
        name: 'team_members_list',
        arguments: { location_id: LOCATION },
      });
      expect(result.isError).toBeFalsy();
      expect(h.elicitations).toHaveLength(0);
    } finally {
      await h.close();
    }
  });
});

describe('destructive confirmation — host that declares elicitation and never answers', () => {
  // 2026-11-23: Claude Code and Desktop cloud sessions, Cursor, Codex and
  // claude.ai connectors declared elicitation and showed no prompt. Each write
  // waited out the SDK's 60 s and failed with nothing to continue with, and
  // the log called it `confirmation_required`, out of the error rate.
  it('answers with a token before the host gives up, and logs an error', async () => {
    const h = await connect({
      elicitation: true,
      silent: true,
      elicitationTimeoutMs: 50,
    });
    try {
      let result: CallToolResult | undefined;
      const lines = await toolCallLines(async () => {
        result = await callDeleteStaff(h.client);
      });

      expect(h.elicitations).toHaveLength(1);
      expect(h.deleted).not.toHaveBeenCalled();
      expect(result!.isError).toBeFalsy();
      expect(result!.structuredContent).toMatchObject({
        status: 'confirmation_required',
        changed: false,
      });
      const text = firstText(result!);
      expect(text).toContain('did not answer the confirmation prompt');
      expect(text).toContain('Ask the person in the conversation');
      expect(text).toContain('Ivan Petrov');
      expect(lines).toEqual([
        expect.objectContaining({
          tool: 'team_members_delete',
          outcome: 'error',
          error_class: 'confirmation_failed',
          error_type: 'confirmation',
          confirmation: 'elicitation_timeout',
        }),
      ]);
    } finally {
      await h.close();
    }
  });

  it('performs the deletion only on the repeat that carries the token', async () => {
    const h = await connect({
      elicitation: true,
      silent: true,
      elicitationTimeoutMs: 50,
    });
    try {
      const first = await callDeleteStaff(h.client);
      expect(h.deleted).not.toHaveBeenCalled();

      const second = await callDeleteStaff(h.client, {
        [CONFIRMATION_TOKEN_ARG]: tokenOf(first),
      });
      expect(second.isError).toBeFalsy();
      expect(h.deleted).toHaveBeenCalledTimes(1);
      expect(h.deleted).toHaveBeenCalledWith(TEAM_MEMBER_PATH);
      // The repeat does not ask the silent host again.
      expect(h.elicitations).toHaveLength(1);
    } finally {
      await h.close();
    }
  });

  it('still refuses the token for another target', async () => {
    const h = await connect({
      elicitation: true,
      silent: true,
      elicitationTimeoutMs: 50,
    });
    try {
      const first = await callDeleteStaff(h.client);
      let result: CallToolResult | undefined;
      const lines = await toolCallLines(async () => {
        result = await callDeleteStaff(h.client, {
          team_member_id: 999,
          [CONFIRMATION_TOKEN_ARG]: tokenOf(first),
        });
      });
      expect(h.deleted).not.toHaveBeenCalled();
      expect(result!.isError).toBe(true);
      expect(lines).toEqual([
        expect.objectContaining({
          outcome: 'error',
          error_class: 'confirmation_failed',
          confirmation: 'invalid_token',
        }),
      ]);
    } finally {
      await h.close();
    }
  });

  it('refuses, with no token, once the host has answered a prompt on this connection', async () => {
    // It shows prompts: a person who leaves one unanswered is not a yes.
    const h = await connect({
      elicitation: true,
      answer: 'decline',
      silentAfter: 1,
      elicitationTimeoutMs: 50,
    });
    try {
      const declined = await callDeleteStaff(h.client);
      expect(firstText(declined)).toContain('Confirmation declined');

      let result: CallToolResult | undefined;
      const lines = await toolCallLines(async () => {
        result = await callDeleteStaff(h.client);
      });
      expect(h.elicitations).toHaveLength(2);
      expect(h.deleted).not.toHaveBeenCalled();
      expect(result!.isError).toBe(true);
      expect(firstText(result!)).toContain('was not answered');
      expect(firstText(result!)).not.toContain(CONFIRMATION_TOKEN_ARG);
      expect(result!.structuredContent).toEqual({
        next_step: expect.stringMatching(
          /Ask the user.*tools_call_destructive.*team_members_delete/
        ),
        error: expect.objectContaining({ source: 'server', http_status: null }),
      });
      expect(lines).toEqual([
        expect.objectContaining({
          outcome: 'error',
          error_class: 'confirmation_failed',
          confirmation: 'elicitation_unanswered',
        }),
      ]);
    } finally {
      await h.close();
    }
  });
});

describe('destructive confirmation — host WITHOUT form elicitation', () => {
  it.each([false, 'url'] as const)(
    'performs nothing and explains the consequence with capability %s',
    async (elicitation) => {
      const h = await connect({ elicitation });
      try {
        const result = await callDeleteStaff(h.client);

        expect(h.deleted).not.toHaveBeenCalled();
        expect(h.elicitations).toHaveLength(0);
        // Waiting for a person, not a failure; the status says so.
        expect(result.isError).toBeFalsy();
        expect(result.structuredContent).toMatchObject({
          status: 'confirmation_required',
          changed: false,
        });
        const text = firstText(result);
        expect(text).toContain('nothing was changed');
        expect(text).toContain('Ivan Petrov');
        expect(text).toContain('can no longer be booked');
        expect(text).toContain(`${CONFIRMATION_TOKEN_ARG}="`);
      } finally {
        await h.close();
      }
    }
  );

  it('performs the deletion on the repeated call that carries the token', async () => {
    const h = await connect({ elicitation: false });
    try {
      const first = await callDeleteStaff(h.client);
      const token = new RegExp(`${CONFIRMATION_TOKEN_ARG}="([^"]+)"`).exec(
        firstText(first)
      )![1]!;

      const second = await callDeleteStaff(h.client, {
        [CONFIRMATION_TOKEN_ARG]: token,
      });

      expect(h.deleted).toHaveBeenCalledTimes(1);
      expect(h.deleted).toHaveBeenCalledWith(TEAM_MEMBER_PATH);
      expect(firstText(second)).toContain('Deleted team member');
    } finally {
      await h.close();
    }
  });

  it('accepts the repeat when it spells the ids as strings', async () => {
    const h = await connect({ elicitation: false });
    try {
      const first = await callDeleteStaff(h.client);
      const token = new RegExp(`${CONFIRMATION_TOKEN_ARG}="([^"]+)"`).exec(
        firstText(first)
      )![1]!;

      const second = await callDeleteStaff(h.client, {
        location_id: String(LOCATION),
        team_member_id: String(TEAM_MEMBER),
        [CONFIRMATION_TOKEN_ARG]: token,
      });

      expect(second.isError).toBeFalsy();
      expect(h.deleted).toHaveBeenCalledWith(TEAM_MEMBER_PATH);
    } finally {
      await h.close();
    }
  });

  it('refuses a token minted for a different team member', async () => {
    const h = await connect({ elicitation: false });
    try {
      const first = await callDeleteStaff(h.client);
      const token = new RegExp(`${CONFIRMATION_TOKEN_ARG}="([^"]+)"`).exec(
        firstText(first)
      )![1]!;

      const result = await callDeleteStaff(h.client, {
        team_member_id: 999,
        [CONFIRMATION_TOKEN_ARG]: token,
      });

      expect(h.deleted).not.toHaveBeenCalled();
      expect(result.isError).toBe(true);
      expect(firstText(result)).toContain('is not valid for these arguments');
    } finally {
      await h.close();
    }
  });

  it('refuses a made-up token', async () => {
    const h = await connect({ elicitation: false });
    try {
      const result = await callDeleteStaff(h.client, {
        [CONFIRMATION_TOKEN_ARG]: 'confirmed',
      });
      expect(h.deleted).not.toHaveBeenCalled();
      expect(result.isError).toBe(true);
    } finally {
      await h.close();
    }
  });
});

describe('tools/list stays identical for both hosts (ADR-001 D7)', () => {
  it('serves the same list and the same schemas either way', async () => {
    const withElicitation = await connect({ elicitation: true });
    const without = await connect({ elicitation: false });
    try {
      const a = await withElicitation.client.listTools();
      const b = await without.client.listTools();
      expect(a.tools).toEqual(b.tools);

      // A destructive tool the default view lists.
      const deleteAppointment = a.tools.find(
        (tool) => tool.name === 'appointments_delete'
      );
      const properties = deleteAppointment?.inputSchema.properties as
        Record<string, unknown> | undefined;
      // Present on every connection, never negotiated per client.
      expect(properties).toHaveProperty(CONFIRMATION_TOKEN_ARG);
      expect(deleteAppointment?.inputSchema.required).not.toContain(
        CONFIRMATION_TOKEN_ARG
      );
    } finally {
      await withElicitation.close();
      await without.close();
    }
  });
});
