/**
 * Request plumbing shared by the v1 clients adapter.
 *
 * The client endpoints answer with the `{success, data, meta}` envelope. `meta`
 * carries the counts the segmentation search needs (`total_count`) and the date
 * paginator the visit-history search needs (`from`, `to`), so it is returned
 * alongside `data`. Every failure is normalized by `mapClientsHttpError`.
 *
 * The transport already sends `Accept: application/vnd.api.v2+json`, which is
 * what these endpoints require, so only `Content-Type` is added to a request
 * with a body.
 */
import { requireUserToken, type AltegioHttp } from '../altegio-http.js';
import { failureOfResponse, withFailure } from '../failure.js';
import { mapClientsHttpError } from '../../capabilities/clients/errors.js';
import type { AltegioApiError } from '../../utils/errors.js';

export interface CallOptions {
  /** Verb phrase for error messages, e.g. `search the client base`. */
  context: string;
  method?: 'GET' | 'POST' | 'PUT';
  /** JSON request body: a search filter, or the fields a card edit changes. */
  body?: unknown;
  /**
   * The request changes the client base, so a refusal speaks of editing
   * rights and of the changed values, not of reading and of filters.
   */
  write?: boolean;
}

async function safeJson(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return undefined;
  }
}

interface ClientsAnswer {
  payload: unknown;
  /** The typed error for this answer read as `status`. */
  refused: (status: number) => AltegioApiError;
}

async function send(
  http: AltegioHttp,
  path: string,
  options: CallOptions
): Promise<ClientsAnswer> {
  requireUserToken(http, options.context);

  const headers: Record<string, string> = {};
  let payload: string | undefined;
  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
    payload = JSON.stringify(options.body);
  }

  const response = await http.request(path, {
    method: options.method ?? 'GET',
    headers,
    ...(payload !== undefined ? { body: payload } : {}),
  });

  const parsed = await safeJson(response);
  const refused = (status: number) =>
    withFailure(
      mapClientsHttpError(
        status,
        parsed,
        options.context,
        options.write === true
      ),
      failureOfResponse(response, parsed)
    );
  if (!response.ok) throw refused(response.status);
  return { payload: parsed, refused };
}

/** Perform one client request and return the parsed JSON payload. */
export async function callClients(
  http: AltegioHttp,
  path: string,
  options: CallOptions
): Promise<unknown> {
  return (await send(http, path, options)).payload;
}

/** Read an enveloped response, returning `data` and `meta`. */
export async function callEnveloped<T = unknown>(
  http: AltegioHttp,
  path: string,
  options: CallOptions
): Promise<{ data: T; meta: Record<string, unknown> }> {
  const { payload, refused } = await send(http, path, options);
  if (!payload || typeof payload !== 'object') throw refused(502);
  const envelope = payload as {
    success?: boolean;
    data?: unknown;
    meta?: unknown;
  };
  if (envelope.success === false) throw refused(422);
  const meta =
    envelope.meta && typeof envelope.meta === 'object'
      ? (envelope.meta as Record<string, unknown>)
      : {};
  return { data: (envelope.data ?? null) as T, meta };
}
