/**
 * A refusal of API v3 as an error that says what to do next. v3 answers every
 * error as problem+json with a stable `code`; the advice follows the status
 * and that code, and Altegio's own text is quoted after it.
 */
import {
  AltegioApiError,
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
  /** For a 400 or 422: how the fields Altegio names relate to the arguments. */
  invalid?: string;
}

/** Field codes of a cursor the list no longer accepts. */
const CURSOR_CODES: ReadonlySet<string | null> = new Set([
  'expired_cursor',
  'invalid_cursor',
  'foreign_cursor',
  'filter_changed',
]);

/** A 403 has three causes, and each needs a different person to act. */
function forbidden(code: string | null): string {
  if (code === 'missing_scope') {
    return 'This connection was not granted the access it needs. Reconnect Altegio in the app this connection runs in, approve the requested access, then retry.';
  }
  if (code === 'subscription_inactive') {
    return 'This location has no active Altegio licence, so the API does not serve it. Renew the licence in Altegio; reconnecting or more permissions do not help.';
  }
  return 'The signed-in Altegio user has no permission for this. Ask a location owner to grant it in Altegio; reconnecting does not help.';
}

function guidanceFor(
  failure: ApiFailure,
  status: number,
  call: { method: V3Operation['method']; context: string; hints?: V3Hints }
): string {
  if (status === 403) return forbidden(failure.code);
  if (status === 404) {
    return call.hints?.notFound ?? 'Not found. Check the ids.';
  }
  if (status === 409) {
    return (
      call.hints?.conflict ??
      'Altegio refused the change because of the current state. Resolve the reason below before retrying.'
    );
  }
  if (status === 400 || status === 422) {
    return failure.errors.some((e) => CURSOR_CODES.has(e.code))
      ? 'The cursor is no longer valid. Start again without cursor.'
      : (call.hints?.invalid ?? 'Correct the fields listed below and retry.');
  }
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
  const message = failureText(guidanceFor(failure, status, call), failure);
  return withFailure(
    status === 400 || status === 422
      ? new ToolInputError(message)
      : new AltegioApiError(message, status),
    failure
  );
}
