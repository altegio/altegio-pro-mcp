/**
 * Runs a tool through a real `AltegioClient` signed in with an Altegio OAuth
 * token and records every request it sends. Only `fetch` is replaced, so the
 * address, the headers and the number of requests are the real ones.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { OauthGrants } from '../../../auth/oauth-access.js';
import { AltegioClient } from '../../../providers/altegio-client.js';
import { runWithContext } from '../../../request-context.js';
import type { AltegioConfig } from '../../../types/altegio.types.js';
import {
  createToolCallObservation,
  runObservingToolCall,
} from '../../../utils/tool-call-observation.js';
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
}

export const V3_TOKEN = 'ag_at_test';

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
      apiBase: 'https://api.example.test/api/v1',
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
    if (reply instanceof Error) throw reply;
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

/** Call `tool` as the registry does, answering its requests with `replies`. */
export function callV3Tool(
  tool: DefinedTool,
  args: Record<string, unknown>,
  replies: ReadonlyArray<Reply | Error>,
  options: V3ClientOptions = {}
): Promise<{ result: ToolResult; sent: SentRequest[] }> {
  return withV3Client(
    replies,
    (client) => tool.createHandler(client)(args),
    options
  );
}
