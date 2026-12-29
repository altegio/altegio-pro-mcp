/**
 * One mapping from an HTTP failure to a typed error (ADR-001 D8).
 *
 * The finance, visit, inventory, events and memberships adapters answer a
 * failed call the same way: a sentence of ours naming the next action, with
 * the API's own wording quoted after it as data, never spliced into it. Each
 * domain brings its error classes and the next steps that fit it; the status
 * rules, the quoting and the sign-in wording live here once.
 *
 * The sign-in wording depends on the connection. Where the running view
 * serves password login (stdio, or a deployment that exposes it) the caller
 * signs in with `auth_login`. Every other HTTP view is signed in by the app
 * that opened the connection, so the text sends the user there instead of to
 * a tool the view does not have.
 */
import {
  AltegioApiError,
  AuthenticationError,
  LegacySignInError,
} from '../utils/errors.js';
import { failureFromBody, failureText } from './failure.js';
import {
  callToolInstruction,
  readsWithServerToken,
  servesPasswordLogin,
} from '../tools/serving-view.js';
import { V3_OLDER_READS } from '../tools/v3-tools.js';

export { apiMessage, backendMessage } from './failure.js';

/** The Altegio session of this connection ran out during `context`. */
export function sessionExpired(context: string): AuthenticationError {
  return new AuthenticationError(
    servesPasswordLogin()
      ? `Session expired while trying to ${context}. Call auth_login to re-authenticate.`
      : `The Altegio sign-in of this connection expired while trying to ${context}. Sign in again in your MCP client (reconnect Altegio in the app this connection runs in), then retry.`
  );
}

/** This connection has no Altegio session (to `action` with). */
export function notSignedIn(action?: string): AuthenticationError {
  return new AuthenticationError(
    servesPasswordLogin()
      ? `Not authenticated. Call auth_login ${action ? `before trying to ${action}` : 'first'}.`
      : `This connection has no Altegio sign-in${action ? ` to ${action}` : ''}. Sign in in your MCP client (connect Altegio in the app this connection runs in), then retry.`
  );
}

/**
 * Why a report of the ERP web part is not read with the server's own user
 * token: these pages do not go through `AltegioClient.send`, which holds its
 * limits.
 */
export function webReportRefused(): AltegioApiError {
  return new AltegioApiError(
    "This report comes from the Altegio web pages, which are not read with the server's own Altegio user. Use another tool for this data.",
    403
  );
}

/**
 * Why `subject` (a tool) refuses the old sign-in: API v3 takes an Altegio
 * OAuth token only. Password login gives the old one, so where it is served
 * the way out is another connection.
 */
export function legacySignInText(subject: string): string {
  if (readsWithServerToken()) {
    return (
      `${subject} works through Altegio API v3, which does not take the token this connection reads with. Nothing was sent to Altegio. ` +
      (V3_OLDER_READS[subject]
        ? callToolInstruction(subject, '')
        : 'This connection only reads, and only through the older API.')
    );
  }
  return (
    `${subject} works through Altegio API v3, and this connection uses the old Altegio sign-in. Nothing was sent to Altegio. ` +
    (servesPasswordLogin()
      ? 'auth_login gives the old sign-in too: connect to the hosted Altegio MCP server through your app instead.'
      : 'Reconnect Altegio in the app this connection runs in, sign in through the browser, then retry.')
  );
}

/** `legacySignInText` as the error the API client and the registry raise. */
export function legacySignIn(subject = 'This call'): LegacySignInError {
  return new LegacySignInError(legacySignInText(subject));
}

/** The error classes a domain throws for each kind of failure. */
export interface FailureClasses {
  input: new (message: string) => AltegioApiError;
  access: new (message: string) => AltegioApiError;
  notFound: new (message: string) => AltegioApiError;
}

/** A domain's wording for the failures it maps. */
export interface FailureWording {
  /** `finance` in "The finance service is temporarily unavailable". */
  service: string;
  /** Next step after a 403. */
  forbidden: string;
  /** Next step after a 404. */
  notFound: string;
  /** Statuses refused as bad input, besides 400 and 422. */
  alsoInvalid?: readonly number[];
}

/**
 * What a caller does about HTTP 429, which the client already waited out and
 * retried once (`AltegioClient.apiRequest`): pause, then send requests one at
 * a time. Agents that repeated the call at once kept failing — 2,456 calls
 * from three batch sessions in October 2026.
 */
export function rateLimitedMessage(
  context: string,
  retryAfterSeconds?: number
): string {
  const wait =
    retryAfterSeconds !== undefined && retryAfterSeconds > 0
      ? `${retryAfterSeconds} second${retryAfterSeconds === 1 ? '' : 's'}`
      : 'a few seconds';
  return (
    `Altegio is limiting the request rate while trying to ${context} (HTTP 429). ` +
    `Wait ${wait} before the next request, and send requests one at a time rather than in parallel.`
  );
}

/** Next steps a single call names instead of the domain's own. */
export interface FailureHints {
  /** Extra next step for a refused input. */
  invalid?: string;
  /** Extra next step for a 403. */
  forbidden?: string;
  /** Extra next step for a 404. */
  notFound?: string;
}

/** Map an HTTP failure to an actionable typed error of the domain. */
export function mapHttpFailure(
  status: number,
  body: unknown,
  context: string,
  classes: FailureClasses,
  wording: FailureWording,
  hints: FailureHints = {}
): AltegioApiError {
  if (status === 401) return sessionExpired(context);
  const failure = failureFromBody(status, body);
  const text = (guidance: string) => failureText(guidance, failure);
  if (status === 403) {
    return new classes.access(
      text(
        `The signed-in user may not ${context}. ${hints.forbidden ?? wording.forbidden}`
      )
    );
  }
  if (status === 404) {
    return new classes.notFound(
      text(
        `Not found while trying to ${context}. ${hints.notFound ?? wording.notFound}`
      )
    );
  }
  if (
    status === 400 ||
    status === 422 ||
    wording.alsoInvalid?.includes(status)
  ) {
    return new classes.input(
      text(
        `The API refused to ${context}. ${hints.invalid ?? 'Check the values and retry.'}`
      )
    );
  }
  if (status === 429) {
    return new AltegioApiError(text(rateLimitedMessage(context)), status, body);
  }
  if (status >= 500) {
    return new AltegioApiError(
      text(
        `The ${wording.service} service is temporarily unavailable while trying to ${context} (HTTP ${status}). Retry in a moment.`
      ),
      status,
      body
    );
  }
  return new AltegioApiError(
    text(`Could not ${context} (HTTP ${status}).`),
    status,
    body
  );
}
