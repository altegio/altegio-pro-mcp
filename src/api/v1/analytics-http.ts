/**
 * Request plumbing shared by the v1 analytics adapters.
 *
 * Two response conventions coexist on the v1 analytics surface:
 *  - most endpoints answer with the `{success, data, meta}` envelope, and
 *  - the daily/pie chart endpoints answer with a **raw array**, no envelope.
 *
 * Both are read here, and every failure is normalized by
 * `mapAnalyticsHttpError` so no backend message in the legacy dialect reaches
 * the agent. `Accept-Language: en` is always sent: several series carry only a
 * localized label, and the English wording is what the vocabulary module maps
 * to canonical keys.
 */
import { requireUserToken, type AltegioHttp } from '../altegio-http.js';
import { failureOfResponse, withFailure } from '../failure.js';
import {
  mapAnalyticsHttpError,
  type AnalyticsEndpointKind,
} from '../../capabilities/analytics/errors.js';
import { AltegioApiError } from '../../utils/errors.js';
import { isTimeout } from '../../utils/tool-call-observation.js';

/** Language the label-only series must come back in. */
export const ANALYTICS_ACCEPT_LANGUAGE = 'en';

export interface CallOptions {
  /** Which endpoint family this is — decides how a 404 is read. */
  kind: AnalyticsEndpointKind;
  /** Verb phrase for error messages, e.g. `read key metrics`. */
  context: string;
  method?: 'GET' | 'POST' | 'DELETE';
  /** JSON request body, for the report builder's POST endpoints. */
  body?: unknown;
}

async function safeJson(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return undefined;
  }
}

interface AnalyticsAnswer {
  payload: unknown;
  /** The typed error for this answer read as `status`. */
  refused: (status: number) => AltegioApiError;
}

async function send(
  http: AltegioHttp,
  path: string,
  options: CallOptions
): Promise<AnalyticsAnswer> {
  requireUserToken(http, options.context);

  const headers: Record<string, string> = {
    'Accept-Language': ANALYTICS_ACCEPT_LANGUAGE,
  };
  let payload: string | undefined;
  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
    payload = JSON.stringify(options.body);
  }

  let response: Response;
  try {
    response = await http.request(path, {
      method: options.method ?? 'GET',
      headers,
      ...(payload !== undefined ? { body: payload } : {}),
    });
  } catch (error) {
    // The analytics service computes a period and the one before it per
    // call; at a large location a long period runs past the request
    // deadline (prod, 2026-11: 140 key-metric calls). Name the remedy
    // instead of a bare deadline error. Timeouts are never retried here.
    // A cancelled call (AbortError) is the caller's, not a slow service.
    if (isTimeout(error) && (error as { name?: unknown }).name !== 'AbortError')
      throw new AltegioApiError(
        `The Altegio analytics service did not answer in time to ${options.context}. Long periods take longest at a large location: retry with a shorter period, such as one month or a week.`,
        504
      );
    throw error;
  }

  const parsed = await safeJson(response);
  const refused = (status: number) =>
    withFailure(
      mapAnalyticsHttpError(status, parsed, options.kind, options.context),
      failureOfResponse(response, parsed)
    );
  if (!response.ok) throw refused(response.status);
  return { payload: parsed, refused };
}

/** Perform one analytics request and return the parsed JSON payload. */
export async function callAnalytics(
  http: AltegioHttp,
  path: string,
  options: CallOptions
): Promise<unknown> {
  return (await send(http, path, options)).payload;
}

/**
 * Read an enveloped response, returning `data`.
 * A `success: false` envelope is treated as a failure of the same kind.
 */
export async function callEnveloped<T = unknown>(
  http: AltegioHttp,
  path: string,
  options: CallOptions
): Promise<T> {
  const { payload, refused } = await send(http, path, options);
  if (!payload || typeof payload !== 'object') throw refused(502);
  const envelope = payload as { success?: boolean; data?: unknown };
  if (envelope.success === false) throw refused(422);
  return (envelope.data ?? {}) as T;
}

/** Read a raw-array response (the chart endpoints). */
export async function callRawArray<T = unknown>(
  http: AltegioHttp,
  path: string,
  options: CallOptions
): Promise<T[]> {
  const payload = await callAnalytics(http, path, options);
  if (Array.isArray(payload)) return payload as T[];
  // A few charts were observed wrapped after all; accept both shapes.
  if (payload && typeof payload === 'object') {
    const data = (payload as { data?: unknown }).data;
    if (Array.isArray(data)) return data as T[];
  }
  return [];
}
