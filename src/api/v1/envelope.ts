/**
 * One V1 request and the readers for its loosely typed values.
 *
 * V1 answers `{success, data, meta}`, and some refusals arrive as HTTP 200
 * with `success: false`. `v1Call` sends a request, reads the envelope and
 * turns a failure into the typed error of the calling domain (`mapError`),
 * so the finance, visit, inventory and memberships adapters share one request
 * path. The readers are those the finance and visit adapters share: V1 sends
 * numbers as numbers or numeric strings, and 0 for "no id".
 */
import { randomUUID } from 'node:crypto';
import { queryString, type AltegioHttp } from '../altegio-http.js';
import { failureOfResponse, withFailure } from '../failure.js';
import type { AltegioApiError } from '../../utils/errors.js';

export type Row = Record<string, unknown>;
export type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
export type QueryValue = string | number | boolean | undefined | null;

export function asRow(value: unknown): Row {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Row)
    : {};
}

export function rows(value: unknown): Row[] {
  return Array.isArray(value) ? value.map(asRow) : [];
}

export function num(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

/** A positive id, or null for 0, empty and missing (V1 writes 0 for "none"). */
export function id(value: unknown): number | null {
  const n = num(value);
  return n !== null && Number.isInteger(n) && n > 0 ? n : null;
}

export function text(value: unknown): string | null {
  if (typeof value === 'string') return value === '' ? null : value;
  if (typeof value === 'number') return String(value);
  return null;
}

export function flag(value: unknown): boolean | null {
  if (typeof value === 'boolean') return value;
  const n = num(value);
  return n === null ? null : n !== 0;
}

export async function safeJson(response: Response): Promise<unknown> {
  const raw = await response.text();
  if (!raw) return undefined;
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return undefined;
  }
}

/** A domain's mapping from a failed status to its typed error. */
export type FailureMapper<H> = (
  status: number,
  body: unknown,
  context: string,
  hints?: H
) => AltegioApiError;

/**
 * JSON with the named top-level fields written as floats: `10` becomes
 * `10.0`. Some V1 writes check the JSON token type, not the value, and refuse
 * an integer in a float field with 422 "The value type must be float"
 * (product create and update, verified live 2026-10-21).
 */
export function jsonWithFloats(
  body: Row,
  floatFields: readonly string[]
): string {
  const marks = new Map<string, string>();
  const marked: Row = { ...body };
  // A fresh nonce, so no string value of the body can spell a mark.
  const nonce = randomUUID();
  for (const field of floatFields) {
    const value = marked[field];
    if (typeof value !== 'number' || !Number.isFinite(value)) continue;
    const mark = `float:${nonce}:${marks.size}`;
    marks.set(
      JSON.stringify(mark),
      Number.isInteger(value) ? `${value}.0` : String(value)
    );
    marked[field] = mark;
  }
  let json = JSON.stringify(marked);
  for (const [mark, float] of marks) json = json.replace(mark, float);
  return json;
}

export interface V1CallOptions<H> {
  method?: Method;
  query?: Record<string, QueryValue>;
  body?: unknown;
  /** Top-level body fields sent as floats (`jsonWithFloats`). */
  floatFields?: readonly string[];
  hints?: H;
  /** The caller cannot go on without the object: an empty `data` is an error. */
  needsObject?: boolean;
  /** Statuses answered with `null` instead of an error. */
  tolerate?: readonly number[];
  /** The location a path that does not name one belongs to (`AltegioHttp.request`). */
  scopedCompany?: number | null;
}

export interface V1Envelope {
  data: unknown;
  meta: Row;
}

/**
 * Send one V1 request. A missing session is refused before anything is sent;
 * a failed status, or `success: false`, becomes `mapError`'s typed error.
 */
export async function v1Call<H>(
  http: AltegioHttp,
  path: string,
  context: string,
  mapError: FailureMapper<H>,
  options: V1CallOptions<H> = {}
): Promise<V1Envelope | null> {
  if (!http.isAuthenticated()) {
    throw mapError(401, undefined, context);
  }
  const headers: Record<string, string> = {};
  let body: string | undefined;
  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
    body = options.floatFields?.length
      ? jsonWithFloats(asRow(options.body), options.floatFields)
      : JSON.stringify(options.body);
  }
  const response = await http.request(
    `${path}${options.query ? queryString(options.query) : ''}`,
    {
      method: options.method ?? 'GET',
      headers,
      ...(body !== undefined ? { body } : {}),
    },
    options.scopedCompany
  );
  const payload = await safeJson(response);
  if (options.tolerate?.includes(response.status)) return null;
  const refused = (status: number) =>
    withFailure(
      mapError(status, payload, context, options.hints),
      failureOfResponse(response, payload)
    );
  if (!response.ok) throw refused(response.status);
  const envelope = asRow(payload);
  if (envelope.success === false) throw refused(422);
  if (options.needsObject && Object.keys(asRow(envelope.data)).length === 0) {
    throw refused(502);
  }
  return { data: envelope.data ?? null, meta: asRow(envelope.meta) };
}

/** `v1Call` where a tolerated status reads as no data. */
export async function v1Read<H>(
  http: AltegioHttp,
  path: string,
  context: string,
  mapError: FailureMapper<H>,
  options: V1CallOptions<H> = {}
): Promise<V1Envelope> {
  return (
    (await v1Call(http, path, context, mapError, options)) ?? {
      data: null,
      meta: {},
    }
  );
}
