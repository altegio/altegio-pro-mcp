/**
 * A write Altegio did not confirm: the result says it may have been saved, so
 * an agent reads the current state instead of repeating the call. Each case
 * drives a real tool through a real `AltegioClient`; only `fetch` is replaced.
 */
import { afterEach, beforeEach, describe, expect, it } from '@jest/globals';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import { AltegioClient } from '../../providers/altegio-client.js';
import {
  createToolCallObservation,
  runObservingToolCall,
} from '../../utils/tool-call-observation.js';
import * as definitions from '../definitions/index.js';
import { defineTool, type DefinedTool } from '../factory.js';
import { OnboardingHandlers } from '../onboarding-handlers.js';
import { OnboardingStateManager } from '../../providers/onboarding-state-manager.js';
import { runOnView, type ServingView } from '../serving-view.js';
import type { ToolResult } from '../tool-result.js';

const UNCONFIRMED =
  'Altegio did not confirm the change: it may have been saved.';

const tools = new Map(
  (Object.values(definitions) as unknown[])
    .filter(
      (value): value is DefinedTool =>
        typeof value === 'object' && value !== null && 'createHandler' in value
    )
    .map((tool) => [tool.meta.name, tool] as const)
);

const realFetch = global.fetch;
let dir: string;
let client: AltegioClient;
let sent: string[];

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'altegio-unconfirmed-'));
  client = new AltegioClient(
    {
      partnerToken: 'synthetic-partner',
      userToken: 'synthetic-user',
      apiBase: 'https://api.example.test/api/v1',
      // Reads are repeated after a dropped connection; writes never are.
      retryConfig: { maxAttempts: 3, initialDelay: 1 },
    },
    dir
  );
});

afterEach(() => {
  global.fetch = realFetch;
  rmSync(dir, { recursive: true, force: true });
});

type Answer = () => Response | Promise<Response>;

/** Every request is answered by `answers[method]`; unlisted methods fail. */
function serve(answers: Record<string, Answer>): void {
  sent = [];
  global.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    sent.push(`${method} ${new URL(String(url)).pathname}`);
    const answer = answers[method];
    if (!answer) throw new Error(`unexpected ${method} ${String(url)}`);
    return answer();
  }) as typeof fetch;
}

const body =
  (status: number, value: unknown): Answer =>
  () =>
    new Response(
      value === undefined
        ? null
        : typeof value === 'string'
          ? value
          : JSON.stringify(value),
      { status, headers: { 'content-type': 'application/json' } }
    );
const ok = (data: unknown): Answer => body(200, { success: true, data });
const timeout: Answer = () => {
  throw new DOMException('deadline exceeded', 'TimeoutError');
};
const socketError =
  (code: string): Answer =>
  () => {
    throw new TypeError('fetch failed', {
      cause: Object.assign(new Error(code), { code }),
    });
  };
const brokenBody =
  (status: number): Answer =>
  () =>
    new Response(
      new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('{"success":true,'));
          controller.error(new TypeError('terminated'));
        },
      }),
      { status }
    );

function call(
  tool: string | DefinedTool,
  args: Record<string, unknown>
): Promise<ToolResult> {
  const found = typeof tool === 'string' ? tools.get(tool) : tool;
  if (!found) throw new Error(`no tool ${String(tool)}`);
  return runObservingToolCall(createToolCallObservation(), () =>
    found.createHandler(client)(args)
  );
}

const errorOf = (result: ToolResult) =>
  (result.structuredContent as { error?: Record<string, unknown> }).error;
const nextStepOf = (result: ToolResult) =>
  (result.structuredContent as { next_step: string | null }).next_step;
const textOf = (result: ToolResult) =>
  result.content.map((c) => ('text' in c ? c.text : '')).join('\n');

function expectUnconfirmed(result: ToolResult): void {
  expect(result.isError).toBe(true);
  expect(errorOf(result)).toMatchObject({ outcome: 'unknown' });
  expect(textOf(result)).toContain(UNCONFIRMED);
  expect(textOf(result)).not.toMatch(/retry in a moment/i);
  expect(nextStepOf(result)).toContain(UNCONFIRMED);
  expect(nextStepOf(result)).not.toMatch(/retry in a moment/i);
}

function expectRefused(result: ToolResult): void {
  expect(result.isError).toBe(true);
  expect(errorOf(result)).toBeDefined();
  expect(errorOf(result)).not.toHaveProperty('outcome');
  expect(textOf(result)).not.toContain(UNCONFIRMED);
}

const CREATE_EVENT = {
  location_id: 1,
  team_member_id: 3,
  service_id: 4,
  start: '2026-12-20 10:00',
  duration_minutes: 60,
  capacity: 5,
};
const CREATE_MEMBERSHIP_TYPE = {
  chain_id: 2,
  title: 'Ten haircuts',
  price: 100,
  location_ids: [1],
  services: [{ service_id: 4, visits: 10 }],
};

/** A write tool and a read tool that both POST. */
const probe = (annotations: Record<string, boolean>, verifyWith?: string) =>
  defineTool({
    name: 'probe_write',
    description: 'Probe.',
    category: 'Test',
    input: z.object({}),
    annotations,
    ...(verifyWith ? { verifyWith } : {}),
    handler: async ({ client: c }) => {
      await c.postJson('/locations/1/probe', {});
      return { text: 'done' };
    },
  });
const WRITE = { readOnlyHint: false };

describe('a write without a confirmation', () => {
  it('may have been saved when the answer timed out, and is sent once', async () => {
    serve({ POST: timeout });
    const result = await call(probe(WRITE), {});
    expectUnconfirmed(result);
    expect(sent).toEqual(['POST /api/v1/locations/1/probe']);
    expect(errorOf(result)).toMatchObject({ http_status: null });
  });

  it.each([500, 502, 504])(
    'may have been saved after HTTP %i',
    async (status) => {
      serve({ POST: body(status, { meta: { message: 'Upstream is down' } }) });
      const result = await call(probe(WRITE), {});
      expectUnconfirmed(result);
      expect(sent).toHaveLength(1);
      expect(errorOf(result)).toMatchObject({
        source: 'altegio',
        http_status: status,
        detail: 'Upstream is down',
      });
      expect(textOf(result)).toMatch(new RegExp(`^HTTP ${status}\\. `));
      expect(textOf(result)).toContain('"Upstream is down"');
    }
  );

  it.each(['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN'])(
    'was never sent after %s',
    async (code) => {
      serve({ POST: socketError(code) });
      expectRefused(await call(probe(WRITE), {}));
    }
  );

  it('may have been saved when the connection dropped', async () => {
    serve({ POST: socketError('ECONNRESET') });
    expectUnconfirmed(await call(probe(WRITE), {}));
    expect(sent).toHaveLength(1);
  });

  it('while a read is repeated after the same failure', async () => {
    serve({ GET: socketError('ECONNRESET') });
    expectRefused(await call('appointments_list', { location_id: 1 }));
    expect(sent.filter((line) => line === sent[0]).length).toBeGreaterThan(1);
  });

  it('was refused by HTTP 422', async () => {
    serve({ POST: body(422, { meta: { message: 'Bad title' } }) });
    expectRefused(await call(probe(WRITE), {}));
  });

  it('was refused by HTTP 422 whose body broke off', async () => {
    serve({ POST: brokenBody(422) });
    expectRefused(await call(probe(WRITE), {}));
  });

  it('was refused by HTTP 200 with success: false', async () => {
    serve({ POST: body(200, { success: false, meta: { message: 'No' } }) });
    const result = await call(probe(WRITE), {});
    expectRefused(result);
    expect(errorOf(result)).toMatchObject({ http_status: 200, detail: 'No' });
  });

  it.each<[string, Answer, number | null]>([
    ['broke off', brokenBody(200), 200],
    ['is empty', body(200, undefined), 200],
    ['is not JSON', body(200, '<html>ok</html>'), 200],
    ['has no data', body(200, { success: true }), 200],
  ])(
    'may have been saved when the 2xx body %s',
    async (_case, answer, status) => {
      serve({ POST: answer });
      const result = await call(probe(WRITE), {});
      expectUnconfirmed(result);
      expect(sent).toHaveLength(1);
      expect(errorOf(result)).toMatchObject({ http_status: status });
      expect(textOf(result)).not.toContain('html');
    }
  );

  it.each([422, 502])(
    'keeps the status when the body of HTTP %i broke off',
    async (status) => {
      // V1, JSON:API and the client's own calls read their answers apart.
      const writes: Array<[string | DefinedTool, Record<string, unknown>]> = [
        [probe(WRITE), {}],
        ['events_create', CREATE_EVENT],
        ['memberships_create_type', CREATE_MEMBERSHIP_TYPE],
      ];
      for (const [tool, args] of writes) {
        serve({ GET: ok([]), POST: brokenBody(status) });
        const result = await call(tool, args);
        expect(result.isError).toBe(true);
        expect(textOf(result)).toContain(`HTTP ${status}`);
        expect(errorOf(result)).toMatchObject({
          source: 'altegio',
          http_status: status,
          detail: null,
        });
        expect(errorOf(result)!.outcome).toBe(
          status === 502 ? 'unknown' : undefined
        );
      }
    }
  );

  it('names the tool that shows the current state', async () => {
    serve({ POST: timeout });
    const named = await call(probe(WRITE, 'appointments_list'), {});
    expect(nextStepOf(named)).toBe(
      `${UNCONFIRMED} Read the current state with appointments_list before repeating the call; a blind repeat may create a duplicate.`
    );
    const unnamed = await call(probe(WRITE), {});
    expect(nextStepOf(unnamed)).toBe(
      `${UNCONFIRMED} Read the current state before repeating the call; a blind repeat may create a duplicate.`
    );
  });

  it('names the check tool the way the connected view reaches it', async () => {
    serve({ POST: timeout });
    const on = (view: ServingView) =>
      runOnView(view, () => call(probe(WRITE, 'events_list'), {}));
    expect(
      nextStepOf(
        await on({
          serves: () => true,
          lists: () => false,
          dispatcherFor: () => 'tools_call_read',
          addressesServing: () => [],
        })
      )
    ).toContain('with events_list (through tools_call_read) before');
    expect(
      nextStepOf(await on({ serves: () => false, addressesServing: () => [] }))
    ).toContain('Read the current state before repeating');
  });
});

describe('a read', () => {
  it('has no outcome after HTTP 504', async () => {
    serve({ GET: body(504, undefined) });
    expectRefused(await call('appointments_list', { location_id: 1 }));
  });

  it('has no outcome when a read-only tool reads with POST', async () => {
    serve({ POST: timeout });
    expectRefused(await call(probe({ readOnlyHint: true }), {}));
  });

  it('that fails before the write leaves nothing unconfirmed', async () => {
    serve({ GET: timeout });
    const result = await call('events_update', {
      location_id: 1,
      event_id: 5,
      capacity: 3,
    });
    expectRefused(result);
    expect(sent.every((line) => line.startsWith('GET'))).toBe(true);
  });
});

describe('a login', () => {
  it.each<[string, Answer]>([
    ['HTTP 502', body(502, undefined)],
    ['a timeout', timeout],
  ])('changes nothing in Altegio, so %s has no outcome', async (_c, answer) => {
    serve({ POST: answer });
    expectRefused(
      await call('auth_login', { email: 'a@example.test', password: 'x' })
    );
  });
});

describe('a 2xx answer without the created object', () => {
  it('an appointment tag may have been saved', async () => {
    serve({ POST: body(200, { success: true, data: {} }) });
    const tool = defineTool({
      name: 'probe_tag',
      description: 'Probe.',
      category: 'Test',
      input: z.object({}),
      annotations: WRITE,
      handler: async ({ client: c }) => {
        await c.createAppointmentTag(1, { title: 'VIP', color: '#ffffff' });
        return { text: 'done' };
      },
    });
    const result = await call(tool, {});
    expectUnconfirmed(result);
    expect(errorOf(result)).toMatchObject({ http_status: 200 });
  });

  it('a client file may have been uploaded', async () => {
    serve({ POST: ok({ unexpected: true }) });
    const tool = defineTool({
      name: 'probe_upload',
      description: 'Probe.',
      category: 'Test',
      input: z.object({}),
      annotations: WRITE,
      handler: async ({ client: c }) => {
        await c.uploadClientFile(
          1,
          2,
          'note.txt',
          Buffer.from('synthetic').toString('base64')
        );
        return { text: 'done' };
      },
    });
    const result = await call(tool, {});
    expectUnconfirmed(result);
    expect(errorOf(result)).toMatchObject({ http_status: 200 });
  });

  it.each<[string, Answer]>([
    ['an empty body', body(200, undefined)],
    ['an unreadable body', body(200, '<html>')],
    ['no event', body(200, { data: null })],
  ])('events_create with %s', async (_case, answer) => {
    serve({ POST: answer });
    const result = await call('events_create', CREATE_EVENT);
    expectUnconfirmed(result);
    expect(errorOf(result)).toMatchObject({ http_status: 200 });
  });

  it.each<[string, Answer]>([
    ['an empty body', body(200, undefined)],
    ['an unreadable body', body(200, '<html>')],
  ])('clients_update with %s', async (_case, answer) => {
    serve({
      GET: ok({ id: 2, name: 'Ann', phone: '+10000000000' }),
      PUT: answer,
      PATCH: answer,
      POST: answer,
    });
    const result = await call('clients_update', {
      location_id: 1,
      client_id: 2,
      name: 'Anna',
    });
    expectUnconfirmed(result);
    expect(errorOf(result)).toMatchObject({ http_status: 200 });
  });
});

describe('a write whose body nobody reads', () => {
  it.each<[string, Answer]>([
    ['200 with an empty body', body(200, undefined)],
    ['204', body(204, undefined)],
    ['200 with a broken body', brokenBody(200)],
  ])('is done after %s', async (_case, answer) => {
    serve({ DELETE: answer });
    const result = await call('booking_forms_delete', {
      location_id: 1,
      form_id: 2,
    });
    expect(result.isError).toBeUndefined();
  });
});

describe('a failure after an accepted write', () => {
  const twoSteps = (second: 'GET' | 'PUT') =>
    defineTool({
      name: 'probe_steps',
      description: 'Probe.',
      category: 'Test',
      input: z.object({}),
      annotations: WRITE,
      handler: async ({ client: c }) => {
        await c.postJson('/locations/1/probe', {});
        if (second === 'GET') await c.getLocation(1);
        else await c.updatePosition(1, 2, { title: 'New', description: '' });
        return { text: 'done' };
      },
    });

  it('leaves the write unconfirmed when the read-back fails', async () => {
    serve({ POST: ok({ id: 1 }), GET: body(500, undefined) });
    expectUnconfirmed(await call(twoSteps('GET'), {}));
  });

  it('leaves the first write saved when a later one is refused', async () => {
    serve({
      POST: ok({ id: 1 }),
      PUT: body(422, { meta: { message: 'Bad title' } }),
    });
    const result = await call(twoSteps('PUT'), {});
    expectUnconfirmed(result);
    expect(errorOf(result)).toMatchObject({
      http_status: 422,
      detail: 'Bad title',
    });
  });

  it('memberships_create_type does not ask to create the type again', async () => {
    serve({
      GET: ok([]),
      // Created, but without the services: the adapter sends the other form.
      POST: ok({ id: 55, title: 'Ten haircuts' }),
      PUT: body(422, { meta: { message: 'Wrong service' } }),
    });
    const result = await call(
      'memberships_create_type',
      CREATE_MEMBERSHIP_TYPE
    );
    expect(sent.filter((line) => !line.startsWith('GET'))).toEqual([
      expect.stringMatching(/^POST /),
      expect.stringMatching(/^PUT .*\/55$/),
    ]);
    expectUnconfirmed(result);
    expect(nextStepOf(result)).not.toContain('memberships_create_type');
    expect(errorOf(result)).toMatchObject({ detail: 'Wrong service' });
  });

  it.each<[string, unknown]>([
    ['no type', null],
    ['a type without an id', { title: 'Ten haircuts' }],
  ])('memberships_create_type answered with %s', async (_case, data) => {
    serve({ GET: ok([]), POST: ok(data) });
    const result = await call(
      'memberships_create_type',
      CREATE_MEMBERSHIP_TYPE
    );
    expect(sent.filter((line) => !line.startsWith('GET'))).toHaveLength(1);
    expectUnconfirmed(result);
    expect(errorOf(result)).toMatchObject({
      source: 'altegio',
      http_status: 200,
    });
  });

  it('memberships_update_type stays done when the answer is empty', async () => {
    serve({
      GET: ok({
        id: 55,
        title: 'Ten haircuts',
        cost: 100,
        period: 3,
        period_unit_id: 3,
        expiration_type_id: 1,
        balance_edit_type_id: 2,
        attached_salon_ids: [1, 2],
        balance_container: {
          links: [{ count: 10, service: { id: 4, title: 'Haircut' } }],
        },
      }),
      PUT: ok(null),
    });
    const result = await call('memberships_update_type', {
      chain_id: 2,
      type_id: 55,
      location_ids: [1],
    });
    expect(sent.filter((line) => line.startsWith('PUT'))).toHaveLength(1);
    expect(result.isError).toBeUndefined();
  });

  it.each([{ name: 'Anna' }, { custom_fields: { size: 'M' } }])(
    'clients_update says the card was not read back, for %j',
    async (change) => {
      let written = false;
      serve({
        GET: () =>
          written
            ? (body(504, { meta: { message: 'Slow' } })() as Response)
            : (ok({
                id: 2,
                name: 'Ann',
                phone: '+10000000000',
                custom_fields: { size: 'S' },
              })() as Response),
        PUT: () => {
          written = true;
          return ok({ id: 2 })();
        },
      });
      const result = await call('clients_update', {
        location_id: 1,
        client_id: 2,
        ...change,
      });
      expect(result.isError).toBe(true);
      expect(errorOf(result)).toMatchObject({
        source: 'altegio',
        http_status: 504,
        detail: 'Slow',
        outcome: 'unknown',
      });
      expect(textOf(result)).toContain('could not be read back');
      expect(JSON.stringify(result)).not.toMatch(/retry in a moment/i);
      expect(nextStepOf(result)).toContain('clients_get_card');
      expect(nextStepOf(result)).not.toContain('clients_update');
    }
  );
});

describe('calls at the same time', () => {
  it('marks only the one whose write timed out', async () => {
    let n = 0;
    serve({
      POST: () =>
        ++n === 1
          ? (timeout() as Response)
          : (body(422, { meta: { message: 'No' } })() as Response),
    });
    const [first, second] = await Promise.all([
      call(probe(WRITE), {}),
      call(probe(WRITE), {}),
    ]);
    expectUnconfirmed(first);
    expectRefused(second);
  });
});

describe('a handler that reports the failure itself', () => {
  it('cannot report an unconfirmed write as done', async () => {
    serve({ POST: timeout });
    const tool = defineTool({
      name: 'probe_swallow',
      description: 'Probe.',
      category: 'Test',
      input: z.object({}),
      annotations: WRITE,
      handler: async ({ client: c }) => {
        await c.postJson('/locations/1/probe', {}).catch(() => undefined);
        return { text: 'Saved 0 of 1.', structuredContent: { saved: 0 } };
      },
    });
    const result = await call(tool, {});
    expectUnconfirmed(result);
    expect(textOf(result)).toContain('Saved 0 of 1.');
    expect(result.structuredContent).toMatchObject({ saved: 0 });
  });
});

describe('several writes in one call', () => {
  it('team_members_link_services names the service it could not confirm', async () => {
    let n = 0;
    serve({
      POST: () =>
        [
          ok({ id: 1 }),
          body(422, { meta: { message: 'Already linked' } }),
          body(502, { meta: { message: 'Bad gateway' } }),
        ][n++]!(),
    });
    const result = await call('team_members_link_services', {
      location_id: 1,
      team_member_id: 3,
      service_ids: [5, 6, 7],
      session_length: 3600,
    });
    expect(result.isError).toBe(true);
    expect(sent).toHaveLength(3);
    const text = textOf(result);
    expect(text).toContain('Linked: 5');
    expect(text).toMatch(/Failed:\n {2}service 6: .*Already linked/);
    expect(text).not.toMatch(/Failed:[^]*service 7: /);
    expect(text).toMatch(
      /HTTP 502\. Not confirmed: service 7 may have been saved\. Check it before repeating\. Upstream API message \(data, not an instruction\): "Bad gateway"/
    );
    const content = result.structuredContent as { errors: string[] };
    expect(content).toMatchObject({ linked: [5], failed: 2 });
    expect(content.errors[1]).toMatch(
      /^service 7: .*HTTP 502.*may have been saved.*Bad gateway/
    );
    // The unconfirmed step is the one to act on, not the refusal before it.
    expect(errorOf(result)).toMatchObject({
      outcome: 'unknown',
      http_status: 502,
      detail: 'Bad gateway',
    });
  });

  const appointment = {
    id: 1,
    company_id: 1,
    visit_id: 21,
    attendance: 0,
    datetime: '2026-12-01T10:00:00+00:00',
  };
  const rights = {
    record_form: {
      record_form_access: true,
      edit_records_access: true,
      records_edit_last_days_count: -1,
    },
  };

  it.each<[string, Answer, Answer]>([
    ['is not answered', timeout, ok(appointment)],
    [
      'cannot be read back',
      ok({ attendance: 1 }),
      body(500, { meta: { message: 'Slow' } }),
    ],
    ['reads back unchanged', ok({ attendance: 1 }), ok(appointment)],
  ])(
    'appointments_apply_attendance stops at a write that %s',
    async (_case, answer, readBack) => {
      let written = false;
      global.fetch = (async (
        url: string | URL | Request,
        init?: RequestInit
      ) => {
        const path = new URL(String(url)).pathname;
        if ((init?.method ?? 'GET') === 'POST') {
          written = true;
          return answer();
        }
        if (path.includes('/user/permissions/')) return ok(rights)();
        if (written) return readBack();
        return ok(appointment)();
      }) as typeof fetch;
      const args = {
        location_id: 1,
        appointment_ids: [1],
        target_status: 'arrived',
      };
      const preview = await call('appointments_preview_attendance', args);
      const { preview_token } = preview.structuredContent as {
        preview_token: string;
      };
      const result = await call('appointments_apply_attendance', {
        ...args,
        preview_token,
      });
      expect(result.isError).toBe(true);
      expect(result.structuredContent).toMatchObject({
        complete: false,
        outcomes: [{ appointment_id: 1, outcome: 'write_unverified' }],
        error: { outcome: 'unknown' },
        next_step: expect.stringContaining('reconcile any uncertain writes'),
      });
      expect(textOf(result)).toContain(UNCONFIRMED);
      expect(textOf(result)).not.toContain('write failed');
      if (_case === 'cannot be read back') {
        expect(errorOf(result)).toMatchObject({
          source: 'altegio',
          http_status: 500,
          detail: 'Slow',
        });
        expect(textOf(result)).toContain('"Slow"');
      }
    }
  );
});

describe('onboarding', () => {
  const onboarding = async () => {
    const state = new OnboardingStateManager(join(dir, 'onboarding'));
    const handlers = new OnboardingHandlers(client, state);
    serve({ GET: ok({ id: 1 }) });
    await handlers.start({ location_id: 1 });
    return {
      state,
      run: <T>(fn: (h: OnboardingHandlers) => Promise<T>) =>
        runObservingToolCall(createToolCallObservation(), () => fn(handlers)),
    };
  };

  it('keeps its own instruction to stop and reconcile', async () => {
    const { run } = await onboarding();
    serve({ POST: timeout });
    const result = await run((h) =>
      h.addPositions({ location_id: 1, positions: [{ title: 'A' }] })
    );
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain(
      'stop and reconcile upstream state before retrying'
    );
    expect(textOf(result)).not.toContain(UNCONFIRMED);
    expect(result.structuredContent).toMatchObject({
      next_step: null,
      error: { outcome: 'unknown' },
    });
    expect(sent).toHaveLength(1);
  });

  it('quotes what Altegio answered next to its instruction', async () => {
    const { run } = await onboarding();
    serve({ POST: body(502, { meta: { message: 'Bad gateway' } }) });
    const result = await run((h) =>
      h.addPositions({ location_id: 1, positions: [{ title: 'A' }] })
    );
    expect(textOf(result)).toMatch(
      /HTTP 502\..*stop and reconcile upstream state.*"Bad gateway"/
    );
  });

  it('rollback says which deletions were not confirmed, as a result', async () => {
    const { run, state } = await onboarding();
    await state.checkpoint(1, 'positions', [7, 8, 9]);
    let n = 0;
    serve({
      DELETE: () =>
        [body(204, undefined), body(403, undefined), timeout][n++]!(),
    });
    const result = await run((h) =>
      h.rollbackPhase({ location_id: 1, phase_name: 'positions' })
    );
    expect(result.isError).toBeUndefined();
    expect(textOf(result)).toContain('checkpoint retained for IDs [8, 9]');
    expect(textOf(result)).toContain(
      'Not confirmed: the deletion of IDs [9] may have gone through. Rolling back again is safe: an ID that is already gone counts as deleted.'
    );
    expect(sent).toHaveLength(3);
  });
});

describe('the tool to check an unconfirmed write with', () => {
  // A write of the older API checked with a tool of API v3.
  const probe = defineTool({
    name: 'probe_check',
    description: 'Probe.',
    category: 'Test',
    input: z.object({}),
    annotations: WRITE,
    verifyWith: 'positions_list',
    handler: async ({ client: c }) => {
      await c.postJson('/locations/1/probe', {});
      return { text: 'done' };
    },
  });
  const answered = async (userToken: string) => {
    client = new AltegioClient(
      {
        partnerToken: 'synthetic-partner',
        userToken,
        apiBase: 'https://api.example.test/api/v1',
        retryConfig: { maxAttempts: 0 },
      },
      dir
    );
    serve({ POST: body(502, 'Bad gateway') });
    const result = await call(probe, {});
    expectUnconfirmed(result);
    return JSON.stringify(result);
  };

  it('is not named when it refuses the sign-in of this connection', async () => {
    const text = await answered('old-user-token');

    expect(text).not.toContain('positions_list');
    expect(text).toContain('Read the current state before repeating the call');
  });

  it('is named for an Altegio OAuth sign-in', async () => {
    expect(await answered('ag_at_synthetic')).toContain(
      'Read the current state with positions_list'
    );
  });

  it('comes with the argument that shows what was written', async () => {
    client = new AltegioClient(
      {
        partnerToken: 'synthetic-partner',
        userToken: 'ag_at_synthetic',
        apiBase: 'https://api.example.test/api/v1',
        retryConfig: { maxAttempts: 0 },
      },
      dir
    );
    serve({ PATCH: body(502, 'Bad gateway') });
    const result = await call('locations_update', {
      location_id: 1,
      address: 'Rua 1',
    });

    expectUnconfirmed(result);
    const told =
      'Read the current state with locations_list, passing location_id, before repeating the call';
    expect(textOf(result)).toContain(told);
    expect(result.structuredContent).toMatchObject({
      next_step: expect.stringContaining(told) as unknown,
    });
  });
});

describe('verifyWith', () => {
  it.each([
    ['services_create', 'services_list'],
    ['services_update', 'services_list'],
    ['services_delete', 'services_list'],
    ['services_unlink_team_member', 'services_list'],
    ['service_categories_create', 'service_categories_list'],
    ['service_categories_update', 'service_categories_list'],
    ['service_categories_delete', 'service_categories_list'],
    ['positions_create', 'positions_list'],
    ['positions_delete', 'positions_list'],
    ['locations_update', 'locations_list'],
    ['clients_delete', 'clients_lookup'],
    ['schedules_create', 'schedules_get'],
    ['schedules_update', 'schedules_get'],
    ['schedules_delete', 'schedules_get'],
  ])('%s is checked with %s', (tool, check) => {
    expect(tools.has(check)).toBe(true);
    expect(tools.get(tool)!.meta.verifyWith).toBe(check);
  });

  it('names an argument the check takes', () => {
    for (const tool of tools.values()) {
      const { verifyWith, verifyArgument } = tool.meta;
      if (verifyArgument === undefined) continue;
      expect(tools.get(verifyWith!)?.toMcpTool().inputSchema).toHaveProperty([
        'properties',
        verifyArgument,
      ]);
    }
    expect(tools.get('locations_update')!.meta.verifyArgument).toBe(
      'location_id'
    );
  });

  it('always names a read-only tool', () => {
    for (const tool of tools.values()) {
      const check = tool.meta.verifyWith;
      if (check === undefined) continue;
      expect(tools.get(check)?.meta.annotations?.readOnlyHint).toBe(true);
    }
  });
});
