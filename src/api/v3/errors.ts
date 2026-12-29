/**
 * A refusal of API v3 as an error that says what to do next. v3 answers every
 * error as problem+json with a stable `code`; the advice follows the status
 * and that code, and Altegio's own text is quoted after it.
 */
import {
  AltegioApiError,
  KnownCauseError,
  ToolInputError,
  type AuthenticationError,
} from '../../utils/errors.js';
import {
  failureFromBody,
  failureText,
  withFailure,
  type ApiFailure,
} from '../failure.js';
import { rateLimitedMessage, sessionExpired } from '../http-failure.js';
import type { V3Operation } from './operations.js';

/** Next steps one call names instead of the general ones. */
export interface V3Hints {
  notFound?: string;
  conflict?: string;
  /** For `permission_denied` only: the other 403s have causes of their own. */
  forbidden?: string;
  /** For `missing_scope`, by the scope: when a new consent cannot grant it. */
  missingScope?: Readonly<Record<string, string>>;
  /** For a 400 or 422 the arguments cannot fix; undefined for any other. */
  invalid?: (failure: ApiFailure) => string | undefined;
}

/** `notFound` of a deletion: v3 answers 404 to a repeat too. */
export const DELETE_NOT_FOUND =
  'Not found: it may have been deleted earlier, or the id is wrong.';

/** Field codes of a cursor the list no longer accepts. */
const CURSOR_CODES: ReadonlySet<string | null> = new Set([
  'expired_cursor',
  'invalid_cursor',
  'foreign_cursor',
  'filter_changed',
]);

/** What to do about the fields a 400 or 422 names. */
function invalidFields({ errors }: ApiFailure): string {
  if (errors.some((e) => CURSOR_CODES.has(e.code))) {
    return 'The cursor is no longer valid. Start again without cursor.';
  }
  if (errors.length > 0 && errors.every((e) => e.code === 'field_immutable')) {
    return 'The fields listed below cannot be changed here: leave them out. The reason is given for each.';
  }
  const advice = 'Correct the fields listed below and retry.';
  // Altegio names its own fields; an agent would copy their unit.
  return errors.some((e) => e.pointer?.endsWith('_minor'))
    ? `${advice} A field named …_minor is the argument without _minor: pass it in the location currency, not in minor units.`
    : advice;
}

/** The hint for a scope the 403 asks for. Only its header names the scope. */
function missingScopeHint(
  headers: Headers,
  hints?: V3Hints
): string | undefined {
  const challenge = headers.get('www-authenticate') ?? '';
  const scopes = /\bscope="([^"]*)"/.exec(challenge)?.[1]?.split(' ') ?? [];
  return scopes.map((scope) => hints?.missingScope?.[scope]).find(Boolean);
}

/** A 403 has three causes, and each needs a different person to act. */
function forbidden(
  code: string | null,
  headers: Headers,
  hints?: V3Hints
): string {
  if (code === 'missing_scope') {
    const hint = missingScopeHint(headers, hints);
    if (hint) return hint;
    return 'This connection was not granted the access it needs. Reconnect Altegio in the app this connection runs in, approve the requested access, then retry.';
  }
  if (code === 'subscription_inactive') {
    return 'This location has no active Altegio licence, so the API does not serve it. Renew the licence in Altegio; reconnecting or more permissions do not help.';
  }
  const general =
    'The signed-in Altegio user has no permission for this. Ask a location owner to grant it in Altegio; reconnecting does not help.';
  return code === 'permission_denied' ? (hints?.forbidden ?? general) : general;
}

function guidanceFor(
  failure: ApiFailure,
  { status, headers }: { status: number; headers: Headers },
  call: { method: V3Operation['method']; context: string; hints?: V3Hints }
): string {
  if (status === 403) {
    return forbidden(failure.code, headers, call.hints);
  }
  if (status === 404) {
    return call.hints?.notFound ?? 'Not found. Check the ids.';
  }
  if (status === 409) {
    return (
      call.hints?.conflict ??
      'Altegio refused the change because of the current state. Resolve the reason below before retrying.'
    );
  }
  if (status === 400 || status === 422) return invalidFields(failure);
  if (status === 429) {
    return rateLimitedMessage(call.context, failure.retry_after ?? undefined);
  }
  if (status >= 500) {
    return `Altegio is temporarily unavailable.${call.method === 'get' ? ' Retry in a moment.' : ''}`;
  }
  return 'Altegio answered with an unexpected status; the request was not completed. Do not retry; report it.';
}

/** The error for an answer that is not a success. `body` is its parsed JSON. */
export function v3Error(
  response: { status: number; headers: Headers },
  body: unknown,
  call: { method: V3Operation['method']; context: string; hints?: V3Hints }
): AltegioApiError {
  const { status } = response;
  const failure = failureFromBody(status, body, response.headers);
  if (status === 401) {
    return withFailure<AuthenticationError>(
      sessionExpired(call.context),
      failure
    );
  }
  const invalid = status === 400 || status === 422;
  const hint = invalid ? call.hints?.invalid?.(failure) : undefined;
  const message = failureText(
    hint ?? guidanceFor(failure, response, call),
    failure
  );
  return withFailure(
    invalid
      ? new ToolInputError(message, hint === undefined)
      : failure.code === 'subscription_inactive'
        ? new KnownCauseError(message, status)
        : new AltegioApiError(message, status),
    failure
  );
}
