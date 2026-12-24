/**
 * Runs a tool through a real `AltegioClient` signed in with an Altegio OAuth
 * token and records every request it sends. Only `fetch` is replaced, so the
 * address, the headers and the number of requests are the real ones.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { V3_OPERATIONS } from '../../../api/v3/operations.js';
import type { OauthGrants } from '../../../auth/oauth-access.js';
import { AltegioClient } from '../../../providers/altegio-client.js';
import { runWithContext } from '../../../request-context.js';
import type { AltegioConfig } from '../../../types/altegio.types.js';
import {
  createToolCallObservation,
  runObservingToolCall,
} from '../../../utils/tool-call-observation.js';
import { allApiMappings, type ApiMapping } from '../../api-mapping.js';
import type { DefinedTool } from '../../factory.js';
import type { ToolResult } from '../../tool-result.js';

export interface Reply {
  status?: number;
  /** Sent as JSON; a string is sent as is; absent means an empty body. */
  body?: unknown;
  headers?: Record<string, string>;
}

export interface SentRequest {
  method: string;
  url: string;
  headers: Record<string, string>;
  body: unknown;
  redirect?: RequestInit['redirect'];
}

export interface V3ClientOptions {
  /** The user token of the connection; an OAuth access token by default. */
  token?: string | null;
  /** Serve the call as an HTTP request whose consent covers these locations. */
  locationIds?: number[];
  config?: Partial<AltegioConfig>;
  /** Stand-in for the bindings of a tool that exists in one test only. */
  mappings?: readonly ApiMapping[];
}

export const V3_TOKEN = 'ag_at_test';
const ORIGIN = 'https://api.example.test';

function responseOf({ status = 200, body, headers }: Reply): Response {
  const text =
    body === undefined
      ? null
      : typeof body === 'string'
        ? body
        : JSON.stringify(body);
  return new Response(text, {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

function parsedBody(body: RequestInit['body']): unknown {
  if (typeof body !== 'string') return body ?? undefined;
  try {
    return JSON.parse(body) as unknown;
  } catch {
    return body;
  }
}

function grantsFor(locationIds: readonly number[]): OauthGrants {
  return {
    userId: 1,
    resources: locationIds.map((id) => ({
      type: 'location' as const,
      id,
      mainChainId: null,
      scopes: new Set<string>(),
    })),
    locationIds: new Set(locationIds),
    chainIds: new Set(),
    scopes: new Set(),
    fetchedAt: Date.now(),
  };
}

/**
 * Run `fn` with such a client. Replies are served in order; an `Error` among
 * them is thrown by `fetch`, and a request without a reply fails the test.
 */
export async function withV3Client<T>(
  replies: ReadonlyArray<Reply | Error>,
  fn: (client: AltegioClient) => Promise<T>,
  options: V3ClientOptions = {}
): Promise<{ result: T; sent: SentRequest[] }> {
  const token = options.token === undefined ? V3_TOKEN : options.token;
  const dir = mkdtempSync(join(tmpdir(), 'altegio-v3-'));
  const client = new AltegioClient(
    {
      partnerToken: 'synthetic-partner',
      ...(token === null ? {} : { userToken: token }),
      apiBase: `${ORIGIN}/api/v1`,
      retryConfig: { maxAttempts: 0 },
      ...options.config,
    },
    dir
  );
  const sent: SentRequest[] = [];
  const realFetch = global.fetch;
  global.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    sent.push({
      method: init?.method ?? 'GET',
      url: String(url),
      headers: Object.fromEntries(
        Object.entries((init?.headers ?? {}) as Record<string, string>)
      ),
      body: parsedBody(init?.body),
      ...(init?.redirect ? { redirect: init.redirect } : {}),
    });
    const reply = replies[sent.length - 1];
    if (!reply) {
      throw new Error(`No reply for ${init?.method ?? 'GET'} ${String(url)}`);
    }
    // Under Jest a DOMException, such as a timeout, is no `Error` of this realm.
    if (reply instanceof Error || reply instanceof DOMException) throw reply;
    return responseOf(reply);
  }) as typeof fetch;
  const run = () =>
    runObservingToolCall(createToolCallObservation(), () => fn(client));
  try {
    const result = await (options.locationIds === undefined
      ? run()
      : runWithContext(
          {
            identity: null,
            ...(token === null ? {} : { userToken: token }),
            grants: grantsFor(options.locationIds),
            companyIds: new Set(options.locationIds),
          },
          run
        ));
    return { result, sent };
  } finally {
    global.fetch = realFetch;
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Bodies keyed by a service id or a date: the fields are those of a value. */
const KEYED_BODIES: ReadonlySet<string> = new Set([
  'updateTeamMemberSchedule',
  'updateTeamMemberServices',
]);

function bodyFields(operationId: string, body: unknown): string[] {
  if (!body || typeof body !== 'object') return [];
  const objects = KEYED_BODIES.has(operationId)
    ? Object.values(body).flat()
    : [body];
  return objects.flatMap((value) =>
    value && typeof value === 'object' ? Object.keys(value) : []
  );
}

/** Where a v3 binding sends its request, as a pattern. */
function addressOf({ operationId, path }: ApiMapping): RegExp {
  const root = Object.values(V3_OPERATIONS).some(
    (op) => op.operationId === operationId && 'root' in op
  );
  const escaped = `${ORIGIN}${root ? '' : '/api/v3'}${path}`
    .replace(/[.*+?^$()|[\]\\]/g, '\\$&')
    .replace(/\{[^}]+\}/g, '[^/]+');
  return new RegExp(`^${escaped}$`);
}

/** Fail when a request is not one the tool's v3 bindings declare. */
export function assertBound(
  tool: string,
  sent: readonly SentRequest[],
  mappings: readonly ApiMapping[]
): void {
  for (const { method, url, body } of sent) {
    const { origin, pathname, searchParams } = new URL(url);
    const mapping = mappings.find(
      (m) =>
        m.spec === 'v3' &&
        m.method === method.toLowerCase() &&
        addressOf(m).test(origin + pathname)
    );
    const request = `${tool} sent ${method} ${pathname.replace('/api/v3', '')}`;
    if (!mapping) {
      throw new Error(`${request}, which no v3 binding of it declares`);
    }
    const undeclared = [
      ...[...searchParams.keys()].filter(
        (key) => !mapping.queryParams?.includes(key)
      ),
      ...bodyFields(mapping.operationId, body).filter(
        (key) => !mapping.bodyParams?.includes(key)
      ),
    ];
    if (undeclared.length > 0) {
      throw new Error(
        `${request} with ${undeclared.join(', ')}, which its binding does not declare`
      );
    }
  }
}

/** Every binding the tool declares. */
export function bindingsOf(tool: string): ApiMapping[] {
  return allApiMappings()
    .filter(([bound]) => bound === tool)
    .map(([, mapping]) => mapping);
}

/**
 * Call `tool` as the registry does, answering its requests with `replies`.
 * Every request has to be one the tool's bindings declare.
 */
export async function callV3Tool(
  tool: DefinedTool,
  args: Record<string, unknown>,
  replies: ReadonlyArray<Reply | Error>,
  options: V3ClientOptions = {}
): Promise<{ result: ToolResult; sent: SentRequest[] }> {
  const { name } = tool.meta;
  const answer = await withV3Client(
    replies,
    (client) => tool.createHandler(client)(args),
    options
  );
  assertBound(name, answer.sent, options.mappings ?? bindingsOf(name));
  return answer;
}
