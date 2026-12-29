/**
 * Sessionless POSTs over the real SDK transport: a host that calls tools from
 * a cached list without `initialize` (one session per call, or none). The
 * request runs on a server built for it alone, with the caller's own context,
 * and a destructive call takes the confirmation-token path because no client
 * capabilities were ever declared.
 */
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  jest,
} from '@jest/globals';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { createApp } from '../http-server.js';
import { createLogger } from '../utils/logger.js';

const LOCATION = 4564;
const APPOINTMENT = 123;

describe('sessionless tool calls, end to end', () => {
  const nativeFetch = global.fetch;
  let credentialsDir: string;

  beforeAll(() => {
    credentialsDir = mkdtempSync(join(tmpdir(), 'altegio-stateless-'));
    process.env.CREDENTIALS_DIR = credentialsDir;
  });
  afterEach(() => {
    jest.restoreAllMocks();
  });
  afterAll(() => {
    rmSync(credentialsDir, { recursive: true, force: true });
    delete process.env.CREDENTIALS_DIR;
  });

  const rpcResult = async (res: Response) => {
    const text = await res.text();
    const data = text
      .split('\n')
      .find((line) => line.startsWith('data: '))
      ?.slice('data: '.length);
    return JSON.parse(data ?? text).result as {
      isError?: boolean;
      content: Array<{ type: string; text?: string }>;
    };
  };

  it('confirms a destructive call by token, across two separate requests', async () => {
    const deletes: string[] = [];
    jest.spyOn(global, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      if (!url.startsWith('https://api.alteg.io/')) {
        return nativeFetch(input, init);
      }
      if (init?.method === 'DELETE') {
        deletes.push(new URL(url).href);
        return Response.json({ success: true, data: null });
      }
      if (url.includes(`/locations/${LOCATION}/appointments`)) {
        return Response.json({
          success: true,
          data: { id: APPOINTMENT, client: { name: 'Ivan Petrov' } },
        });
      }
      return Response.json(
        { success: false, meta: { message: 'Not found' } },
        { status: 404 }
      );
    });
    const toolLog = jest.spyOn(createLogger('tool-calls'), 'info');

    const { app, transportsByFacet } = createApp();
    const server = app.listen(0);
    try {
      const { port } = server.address() as AddressInfo;
      const call = (args: Record<string, unknown>, id: number) =>
        nativeFetch(`http://127.0.0.1:${port}/mcp`, {
          method: 'POST',
          headers: {
            accept: 'application/json, text/event-stream',
            'content-type': 'application/json',
            'user-agent': 'openai-mcp/1.0.0 (test)',
            'x-altegio-plugin': 'altegio-ai-toolkit',
            'x-altegio-user-token': 'direct-user-token',
          },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id,
            method: 'tools/call',
            params: { name: 'appointments_delete', arguments: args },
          }),
        });
      const args = { location_id: LOCATION, appointment_id: APPOINTMENT };

      const first = await rpcResult(await call(args, 1));
      // Wherever the gate puts it (text or structured), the token is quoted.
      const token = /confirmation_token\\?"?[=:]\s*\\?"([^"\\]+)/.exec(
        JSON.stringify(first)
      )?.[1];
      expect(token).toBeTruthy();
      expect(deletes).toHaveLength(0);

      const second = await rpcResult(
        await call({ ...args, confirmation_token: token }, 2)
      );
      expect(second.isError).toBeFalsy();
      expect(deletes).toEqual([
        `https://api.alteg.io/api/v2/locations/${LOCATION}/appointments/${APPOINTMENT}`,
      ]);

      const logged = toolLog.mock.calls.map(
        ([fields]) => fields as unknown as Record<string, unknown>
      );
      expect(logged[0]).toMatchObject({
        tool: 'appointments_delete',
        outcome: 'confirmation_required',
        error_class: 'confirmation_required',
        transport: 'stateless',
        client_name: 'openai-mcp',
        client_version: '1.0.0',
        plugin: 'altegio-ai-toolkit',
      });
      expect(logged[0]).not.toHaveProperty('session');
      expect(logged[1]).toMatchObject({
        tool: 'appointments_delete',
        outcome: 'success',
        transport: 'stateless',
      });
      expect(typeof logged[1]!.response_bytes).toBe('number');
      for (const transports of Object.values(transportsByFacet)) {
        expect(Object.keys(transports)).toHaveLength(0);
      }
    } finally {
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve()))
      );
    }
  });

  it('reads again after a dropped connection and logs the retry', async () => {
    let upstreamCalls = 0;
    jest.spyOn(global, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      if (!url.startsWith('https://api.alteg.io/')) {
        return nativeFetch(input, init);
      }
      upstreamCalls += 1;
      if (upstreamCalls === 1) {
        throw Object.assign(new TypeError('fetch failed'), {
          cause: { code: 'UND_ERR_SOCKET' },
        });
      }
      return Response.json({ success: true, data: [] });
    });
    const toolLog = jest.spyOn(createLogger('tool-calls'), 'info');
    const { app } = createApp();
    const server = app.listen(0);
    try {
      const { port } = server.address() as AddressInfo;
      const result = await rpcResult(
        await nativeFetch(`http://127.0.0.1:${port}/mcp`, {
          method: 'POST',
          headers: {
            accept: 'application/json, text/event-stream',
            'content-type': 'application/json',
            'x-altegio-user-token': 'direct-user-token',
          },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            method: 'tools/call',
            params: {
              name: 'settings_get_appointment_calendar',
              arguments: { location_id: LOCATION },
            },
          }),
        })
      );
      expect(result.isError).toBeFalsy();
      expect(upstreamCalls).toBe(2);
      const [fields] = toolLog.mock.calls.at(-1)!;
      expect(fields).toMatchObject({
        tool: 'settings_get_appointment_calendar',
        outcome: 'success',
        upstream_retries: 1,
      });
    } finally {
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve()))
      );
    }
  });

  it('logs the class and upstream status of a failed call, never its arguments', async () => {
    jest.spyOn(global, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      if (!url.startsWith('https://api.alteg.io/')) {
        return nativeFetch(input, init);
      }
      return Response.json(
        { success: false, meta: { message: 'Upstream exploded' } },
        { status: 502 }
      );
    });
    const toolLog = jest.spyOn(createLogger('tool-calls'), 'info');
    const { app } = createApp();
    const server = app.listen(0);
    try {
      const { port } = server.address() as AddressInfo;
      const result = await rpcResult(
        await nativeFetch(`http://127.0.0.1:${port}/mcp`, {
          method: 'POST',
          headers: {
            accept: 'application/json, text/event-stream',
            'content-type': 'application/json',
            'x-altegio-user-token': 'direct-user-token',
          },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            method: 'tools/call',
            params: {
              name: 'get_appointments',
              arguments: { location_id: LOCATION, start_date: '2026-10-01' },
            },
          }),
        })
      );
      expect(result.isError).toBe(true);
      const [fields] = toolLog.mock.calls.at(-1)!;
      expect(fields).toMatchObject({
        tool: 'appointments_list',
        alias: 'get_appointments',
        outcome: 'error',
        error_class: 'upstream_5xx',
        upstream_status: 502,
      });
      expect(JSON.stringify(fields)).not.toContain('2026-10-01');
    } finally {
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve()))
      );
    }
  });

  /** One sessionless `tools/call` against a fresh app; returns result and log. */
  async function callOnce(
    path: string,
    name: string,
    args: Record<string, unknown>
  ) {
    const toolLog = jest.spyOn(createLogger('tool-calls'), 'info');
    const { app } = createApp();
    const server = app.listen(0);
    try {
      const { port } = server.address() as AddressInfo;
      const result = await rpcResult(
        await nativeFetch(`http://127.0.0.1:${port}${path}`, {
          method: 'POST',
          headers: {
            accept: 'application/json, text/event-stream',
            'content-type': 'application/json',
            'x-altegio-user-token': 'direct-user-token',
          },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            method: 'tools/call',
            params: { name, arguments: args },
          }),
        })
      );
      const [fields] = toolLog.mock.calls.at(-1)!;
      return { result, fields: fields as unknown as Record<string, unknown> };
    } finally {
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve()))
      );
    }
  }

  it('runs a former tool name with the arguments its cached schema had', async () => {
    const requested: URL[] = [];
    jest.spyOn(global, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      if (!url.startsWith('https://api.alteg.io/')) {
        return nativeFetch(input, init);
      }
      requested.push(new URL(url));
      return Response.json({
        success: true,
        data: [],
        meta: { page: 1, total_count: 0 },
      });
    });
    const { result, fields } = await callOnce('/mcp', 'get_appointments', {
      location_id: LOCATION,
      page: 1,
      count: 20,
      start_date: '2026-10-01',
      end_date: '2026-10-07',
    });
    expect(result.isError).toBeFalsy();
    expect(fields).toMatchObject({
      tool: 'appointments_list',
      alias: 'get_appointments',
      outcome: 'success',
    });
    expect(requested).toHaveLength(1);
    expect(requested[0]!.pathname).toContain(
      `/locations/${LOCATION}/appointments`
    );
    expect(requested[0]!.search).toContain('2026-10-01');
  });

  it('says how to page when a former page size is over the limit, and logs which argument failed', async () => {
    const fetchSpy = jest.spyOn(global, 'fetch');
    const { result, fields } = await callOnce('/mcp', 'get_appointments', {
      location_id: LOCATION,
      page: 2,
      count: 300,
      surprise_key: 'secret value',
    });
    expect(result.isError).toBe(true);
    const text = result.content[0]?.text ?? '';
    expect(text).toContain('former tool name for `appointments_list`');
    expect(text).toContain(
      'page_size is at most 100; follow pagination.next_page with pagination.page_size'
    );
    expect(text).toContain('1 argument it does not take');
    expect(text).not.toContain('surprise_key');
    expect(fields).toMatchObject({
      tool: 'appointments_list',
      alias: 'get_appointments',
      outcome: 'error',
      error_class: 'validation',
      validation_issues: expect.arrayContaining([
        { code: 'too_big', path: 'page_size' },
        { code: 'unrecognized_keys', path: '', keys: ['surprise_key'] },
      ]),
    });
    // A random correlation id may contain the digits "300". Assert the
    // value-free validation records exactly, and keep the whole-log sentinel.
    expect(fields.validation_issues).toEqual([
      { code: 'too_big', path: 'page_size' },
      { code: 'unrecognized_keys', path: '', keys: ['surprise_key'] },
    ]);
    expect(fields).not.toHaveProperty('arguments');
    expect(JSON.stringify(fields)).not.toContain('secret value');
    expect(
      fetchSpy.mock.calls.filter(([input]) =>
        String(input).startsWith('https://api.alteg.io/')
      )
    ).toHaveLength(0);
  });

  it('logs that a former argument name was used, never its value', async () => {
    const { result, fields } = await callOnce(
      '/mcp',
      'services_link_team_member',
      {
        location_id: LOCATION,
        service_id: 7,
        team_member_id: 5,
        session_length: 98765,
      }
    );
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toContain('session_length: ');
    expect(fields).toMatchObject({
      tool: 'services_link_team_member',
      error_class: 'validation',
      renamed_arguments: ['session_length'],
    });
    expect(fields.validation_issues).toContainEqual({
      code: 'not_multiple_of',
      path: 'session_length',
    });
    expect(JSON.stringify(fields.validation_issues)).not.toContain('98765');
  });

  it('serves an oversized first page at the maximum, says so and logs it without the size', async () => {
    jest.spyOn(global, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      if (!url.startsWith('https://api.alteg.io/')) {
        return nativeFetch(input, init);
      }
      return Response.json({ success: true, data: [] });
    });
    const { result, fields } = await callOnce(
      '/mcp/readonly',
      'appointments_list',
      {
        location_id: LOCATION,
        page_size: 300,
      }
    );
    expect(result.isError).toBeFalsy();
    expect(result.content.map((block) => block.text).join('\n')).toContain(
      "page_size 300 is above this tool's maximum of 100"
    );
    expect(fields).toMatchObject({
      tool: 'appointments_list',
      outcome: 'success',
      page_size_capped: true,
    });
    expect(
      JSON.stringify({
        ...fields,
        request_id: undefined,
        latency_ms: undefined,
      })
    ).not.toContain('300');
  });

  it('refuses an oversized later page on the read-only view with what to do', async () => {
    const { result, fields } = await callOnce(
      '/mcp/readonly',
      'appointments_list',
      {
        location_id: LOCATION,
        page: 2,
        page_size: 300,
      }
    );
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toContain(
      'page_size: at most 100. Pass page_size 100 or less, then follow pagination.next_page with pagination.page_size'
    );
    expect(fields).toMatchObject({
      tool: 'appointments_list',
      route: '/mcp/readonly',
      error_class: 'validation',
      validation_issues: [{ code: 'too_big', path: 'page_size' }],
    });
    // The request id and latency are random and may contain "300" by chance.
    expect(
      JSON.stringify({
        ...fields,
        request_id: undefined,
        latency_ms: undefined,
      })
    ).not.toContain('300');
  });
});
