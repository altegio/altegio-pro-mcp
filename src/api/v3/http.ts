/**
 * One call to API v3: the path from the operation's own template, the JSON
 * answer, and an error that says what to do. Adapters in this folder are its
 * only callers, so no tool builds a v3 address itself.
 */
import type { AltegioClient } from '../../providers/altegio-client.js';
import { AltegioApiError } from '../../utils/errors.js';
import { failureFromBody, failureText, withFailure } from '../failure.js';
import { v3Error, type V3Hints } from './errors.js';
import {
  V3_OPERATIONS,
  type V3Operation,
  type V3OperationId,
} from './operations.js';

/** What v3 adapters need from the client. */
export type V3Transport = Pick<AltegioClient, 'apiV3Request' | 'userTokenKind'>;

export interface V3Call {
  path?: Record<string, number>;
  /** Named as on the wire (`include[]`); a list repeats its parameter. */
  query?: Record<string, string | number | readonly string[] | undefined>;
  body?: unknown;
}

/** A page of a v3 list, as Altegio sends it. */
export interface V3Envelope<T> {
  data: T[];
  has_more: boolean;
  next_cursor: string | null;
}

function pathOf(operation: V3Operation, call: V3Call): string {
  const path = operation.path.replace(/\{(\w+)\}/g, (_, name: string) => {
    const id = call.path?.[name];
    if (id === undefined || !Number.isSafeInteger(id) || id <= 0) {
      throw new AltegioApiError(
        `${operation.operationId} needs a positive integer ${name}.`,
        500
      );
    }
    return String(id);
  });
  const query = new URLSearchParams();
  for (const [name, value] of Object.entries(call.query ?? {})) {
    if (value === undefined) continue;
    for (const item of Array.isArray(value) ? value : [value]) {
      query.append(name, String(item));
    }
  }
  const rendered = query.toString();
  return rendered ? `${path}?${rendered}` : path;
}

/** The JSON of an answer, or undefined when it has none. */
async function jsonOf(response: Response): Promise<unknown> {
  try {
    return (await response.json()) as unknown;
  } catch (error) {
    // A body that broke off keeps its transport error.
    if ((error as Error | undefined)?.name !== 'SyntaxError') throw error;
    return undefined;
  }
}

/** A success answer without the data the call was made for. */
function unusable(response: Response, context: string): AltegioApiError {
  const failure = failureFromBody(response.status, undefined, response.headers);
  return withFailure(
    new AltegioApiError(
      failureText(
        `Altegio answered without the data needed to ${context}.`,
        failure
      ),
      response.status
    ),
    failure
  );
}

/**
 * Call one operation and return its JSON; `undefined` for an operation whose
 * success has no body. `context` completes "while trying to …".
 */
export async function callV3<T>(
  client: V3Transport,
  op: V3OperationId,
  call: V3Call,
  context: string,
  hints?: V3Hints
): Promise<T> {
  const operation: V3Operation = V3_OPERATIONS[op];
  const response = await client.apiV3Request(
    pathOf(operation, call),
    {
      method: operation.method.toUpperCase(),
      ...(call.body === undefined
        ? {}
        : {
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(call.body),
          }),
    },
    operation.root === undefined ? {} : { root: operation.root }
  );
  if (response.ok && operation.noContent) {
    await response.body?.cancel().catch(() => undefined);
    return undefined as T;
  }
  const body = await jsonOf(response);
  if (!response.ok) {
    throw v3Error(response, body, {
      method: operation.method,
      context,
      ...(hints ? { hints } : {}),
    });
  }
  if (body === null || typeof body !== 'object') {
    throw unusable(response, context);
  }
  return body as T;
}
