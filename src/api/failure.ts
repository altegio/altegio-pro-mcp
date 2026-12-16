/**
 * What Altegio answered when it refused a call, in one shape for every API.
 *
 * Two audiences read an error: the model, as text, and a program, as
 * `structuredContent.error`. Both need the same facts — the HTTP status, the
 * machine code and Altegio's own wording — and before this module each adapter
 * kept a different subset of them.
 *
 * The rule for attaching an `ApiFailure` to an error (`withFailure`): only the
 * code that holds the real `Response` does it, with that response's status.
 * The domain mappers (`map…HttpError`) are also called with a status nobody
 * answered — a missing sign-in, a document of the wrong kind — so they build
 * text only, through `failureText`.
 */
import type { AltegioApiError } from '../utils/errors.js';
import { sanitizeUntrusted } from '../tools/tool-result.js';
import { noteWriteRefused } from '../utils/tool-call-observation.js';

export { failureText } from '../tools/tool-result.js';

/** One refused field, as Altegio named it. */
export interface ApiFieldError {
  /** Where the field was sent: `body`, `query`, `path` or `header`. */
  source: string | null;
  pointer: string | null;
  code: string | null;
  message: string | null;
}

export interface ApiFailure {
  /** `altegio` answered, or this `server` refused before or without an answer. */
  source: 'altegio' | 'server';
  /** The status Altegio really answered with; null when it did not answer. */
  http_status: number | null;
  code: string | null;
  /** Altegio's own wording: sanitized, at most `FAILURE_DETAIL_MAX_CHARS`. */
  detail: string | null;
  errors: ApiFieldError[];
  request_id: string | null;
  /** Seconds Altegio asked to wait. */
  retry_after: number | null;
  /** A write Altegio did not confirm: it may have been saved. */
  outcome?: 'unknown';
}

export const FAILURE_DETAIL_MAX_CHARS = 2000;

/** Bounds on the field errors one answer may add to a result. */
const MAX_FIELD_ERRORS = 20;
const FIELD_MESSAGE_MAX_CHARS = 300;
const POINTER_MAX_CHARS = 120;
const MAX_FIELD_DEPTH = 4;
/** Room for the note `sanitizeUntrusted` adds to a text it cut. */
const TRUNCATION_NOTE_CHARS = 60;

/** A machine code stands outside the quotes, so it must look like one. */
const CODE = /^[A-Za-z0-9_.:-]{1,64}$/;

type Row = Record<string, unknown>;

function asObject(value: unknown): Row | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Row)
    : undefined;
}

function asText(value: unknown): string | undefined {
  return typeof value === 'string' && value ? value : undefined;
}

/** The first human-readable message in a V1 or JSON:API error body. */
export function backendMessage(body: unknown): string | undefined {
  const root = asObject(body);
  const message = asText(asObject(root?.meta)?.message);
  if (message) return message;
  if (!Array.isArray(root?.errors)) return undefined;
  const parts = root.errors
    .map((error) => {
      const row = asObject(error);
      return asText(row?.detail) ?? asText(row?.title);
    })
    .filter((part): part is string => part !== undefined);
  return parts.length > 0 ? parts.join('; ') : undefined;
}

interface FieldMessage {
  /** Empty when the API named no field. */
  field: string;
  message: string;
}

/**
 * `meta.errors` as a flat list. The API sends a string, a list, or an object
 * keyed by field (`{"[is_archived]": ["…invalid"]}`), nested for a list of
 * objects (`{"lines": {"0": {"amount": ["…"]}}}`).
 */
function metaFieldMessages(
  errors: unknown,
  path: readonly string[] = []
): FieldMessage[] {
  const field = path.join('.');
  if (errors === null || errors === undefined || errors === '') return [];
  if (typeof errors !== 'object') return [{ field, message: String(errors) }];
  if (path.length >= MAX_FIELD_DEPTH) return [];
  if (Array.isArray(errors)) {
    if (errors.every((item) => item === null || typeof item !== 'object')) {
      const messages = errors.map(String).filter(Boolean);
      return path.length > 0
        ? [{ field, message: messages.join('; ') }]
        : messages.map((message) => ({ field, message }));
    }
    return errors.flatMap((item, index) =>
      metaFieldMessages(item, [...path, String(index)])
    );
  }
  return Object.entries(errors).flatMap(([key, value]) => {
    const name = key.replace(/^\[|\]$/g, '');
    return metaFieldMessages(value, name ? [...path, name] : path);
  });
}

/**
 * The API's message plus its field errors. A validation failure may answer
 * with a generic message ("An error occurred") and put the cause in
 * `meta.errors`.
 */
export function apiMessage(body: unknown): string | undefined {
  const message = backendMessage(body);
  const fields = metaFieldMessages(asObject(asObject(body)?.meta)?.errors)
    .map(({ field, message: text }) => (field ? `${field}: ${text}` : text))
    .join('; ');
  if (!fields) return message;
  return message ? `${message} (${fields})` : fields;
}

/** Seconds a response asks to wait (`Retry-After`, seconds or a date). */
export function retryAfterSeconds(
  headers: Headers | undefined
): number | undefined {
  const raw = headers?.get?.('retry-after')?.trim();
  if (!raw) return undefined;
  if (/^\d+$/.test(raw)) return Number(raw);
  const at = Date.parse(raw);
  if (Number.isNaN(at)) return undefined;
  return Math.max(0, Math.ceil((at - Date.now()) / 1000));
}

function machineCode(value: unknown): string | null {
  return typeof value === 'string' && CODE.test(value) ? value : null;
}

function fieldError(
  source: unknown,
  pointer: unknown,
  code: unknown,
  message: unknown
): ApiFieldError {
  return {
    source: machineCode(source),
    pointer: sanitizeUntrusted(pointer, { maxChars: POINTER_MAX_CHARS }),
    code: machineCode(code),
    message: sanitizeUntrusted(message, { maxChars: FIELD_MESSAGE_MAX_CHARS }),
  };
}

function fieldErrors(body: Row | undefined): ApiFieldError[] {
  const listed = Array.isArray(body?.errors) ? body.errors : [];
  const fromList = listed
    .slice(0, MAX_FIELD_ERRORS)
    .map(asObject)
    .filter((row): row is Row => row !== undefined)
    .map((row) => {
      // JSON:API puts the pointer inside `source`; V3 names the part of the
      // request there and gives the pointer next to it.
      const source = asObject(row.source);
      return fieldError(
        row.source,
        row.pointer ?? source?.pointer ?? source?.parameter,
        row.code,
        row.message ?? row.detail ?? row.title
      );
    });
  const fromMeta = metaFieldMessages(asObject(body?.meta)?.errors)
    .slice(0, MAX_FIELD_ERRORS)
    .map(({ field, message }) => fieldError(null, field, null, message));
  return [...fromList, ...fromMeta]
    .filter((e) => e.pointer !== null || e.code !== null || e.message !== null)
    .slice(0, MAX_FIELD_ERRORS);
}

/**
 * Read an error body of V1, V2 (JSON:API) or V3 (problem+json). `body` is the
 * parsed JSON, or anything else when the answer was not JSON: that text is
 * never shown, a proxy's HTML page says nothing about the call.
 */
export function failureFromBody(
  status: number,
  body: unknown,
  headers?: Headers
): ApiFailure {
  const root = asObject(body);
  return {
    source: 'altegio',
    http_status: status,
    code: machineCode(root?.code),
    detail: sanitizeUntrusted(
      asText(root?.detail) ?? apiMessage(root) ?? asText(root?.title),
      { maxChars: FAILURE_DETAIL_MAX_CHARS - TRUNCATION_NOTE_CHARS }
    ),
    errors: fieldErrors(root),
    request_id: sanitizeUntrusted(root?.instance, {
      maxChars: POINTER_MAX_CHARS,
    }),
    retry_after: retryAfterSeconds(headers) ?? null,
  };
}

/** The credential a request carried in its address, by its response. */
const addressCredentials = new WeakMap<Response, string>();

/**
 * Note that the request behind `response` carried `credential` in its query:
 * an answer that echoes the address must not pass it on.
 */
export function withholdCredential(
  response: Response,
  credential: string
): void {
  addressCredentials.set(response, credential);
}

function withoutCredential(response: Response, body: unknown): unknown {
  const credential = addressCredentials.get(response);
  if (!credential || body === undefined) return body;
  // As it is, and as either way to write an address spells it.
  const spellings = [
    credential,
    encodeURIComponent(credential),
    new URLSearchParams([['', credential]]).toString().slice(1),
  ];
  return JSON.parse(
    spellings.reduce(
      (json, spelling) => json.replaceAll(spelling, '[redacted]'),
      JSON.stringify(body)
    )
  ) as unknown;
}

/**
 * `failureFromBody` for a response in hand; `body` is its parsed JSON. Only
 * for an answer that ends in an error: a 2xx that says `success: false` is
 * noted as a refusal here, so the write it answers is not taken for saved.
 */
export function failureOfResponse(
  response: Response,
  body: unknown
): ApiFailure {
  if (asObject(body)?.success === false) noteWriteRefused(response);
  return failureFromBody(
    response.status,
    withoutCredential(response, body),
    response.headers
  );
}

/**
 * Attach what Altegio answered to the error thrown for it.
 *
 * An error made for a 2xx answer that cannot be used carries a stand-in
 * `statusCode` (502, 422) that handlers branch on; its text names the status
 * Altegio really sent.
 *
 * The field is not enumerable: the logger prints every enumerable field of an
 * error, and `detail` may quote client data.
 */
export function withFailure<E extends AltegioApiError>(
  error: E,
  failure: ApiFailure
): E {
  Object.defineProperty(error, 'failure', {
    value: failure,
    enumerable: false,
    configurable: true,
    writable: false,
  });
  const { statusCode } = error;
  if (
    failure.http_status !== null &&
    statusCode !== undefined &&
    statusCode !== failure.http_status
  ) {
    error.message = error.message.replace(
      new RegExp(`\\bHTTP ${statusCode}\\b`),
      `HTTP ${failure.http_status}`
    );
  }
  return error;
}
