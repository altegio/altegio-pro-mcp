/**
 * One call to API v3: the path from the operation's own template, the JSON
 * answer, and an error that says what to do. Adapters in this folder are its
 * only callers, so no tool builds a v3 address itself.
 */
import type { AltegioClient } from '../../providers/altegio-client.js';
import { AltegioApiError, ToolInputError } from '../../utils/errors.js';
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

/** Send one operation; the answer is a success, its JSON still unchecked. */
async function exchange(
  client: V3Transport,
  operation: V3Operation,
  call: V3Call,
  context: string,
  hints?: V3Hints
): Promise<{ response: Response; body: unknown }> {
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
    // Another success, such as a page of a proxy, does not prove the change.
    if (response.status !== 204) throw unusable(response, context);
    return { response, body: undefined };
  }
  const body = await jsonOf(response);
  if (response.ok) return { response, body };
  throw v3Error(response, body, {
    method: operation.method,
    context,
    ...(hints ? { hints } : {}),
  });
}

/**
 * Whether the answer is the object the call was about. Every object of API v3
 * names its kind in `object`. One addressed by its id has that id, and a new
 * one has an id; an object below another, such as a schedule, has none.
 */
function isAnswerTo(
  operation: V3Operation,
  call: V3Call,
  body: unknown
): boolean {
  const { object, id } = (body ?? {}) as { object?: unknown; id?: unknown };
  if (typeof object !== 'string') return false;
  const target = /\{(\w+)\}$/.exec(operation.path)?.[1];
  if (target !== undefined) return id === call.path?.[target];
  return (
    operation.method !== 'post' || (Number.isSafeInteger(id) && Number(id) > 0)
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
  const { response, body } = await exchange(
    client,
    operation,
    call,
    context,
    hints
  );
  if (!operation.noContent && !isAnswerTo(operation, call, body)) {
    throw unusable(response, context);
  }
  return body as T;
}

/** Whether the rows and the way to the next page are both there. */
function isEnvelope(body: unknown): body is V3Envelope<unknown> {
  const page = body as Partial<V3Envelope<unknown>> | null | undefined;
  return (
    Array.isArray(page?.data) &&
    (page.has_more === false ||
      (page.has_more === true &&
        typeof page.next_cursor === 'string' &&
        page.next_cursor !== ''))
  );
}

/**
 * Read one page of a list. An answer without rows, or with more rows and no
 * cursor, is an error: read as an empty or a last page it would hide data.
 */
export async function listV3<T>(
  client: V3Transport,
  op: V3OperationId,
  call: V3Call,
  context: string,
  hints?: V3Hints
): Promise<V3Envelope<T>> {
  const { response, body } = await exchange(
    client,
    V3_OPERATIONS[op],
    call,
    context,
    hints
  );
  if (!isEnvelope(body)) throw unusable(response, context);
  return {
    data: body.data as T[],
    has_more: body.has_more,
    next_cursor: body.has_more ? body.next_cursor : null,
  };
}

/**
 * Read a list API v3 never pages: its answer has the rows and nothing else.
 * One without them is an error, as in `listV3`, and so is one `isComplete`
 * does not accept: a write is proved by the rows it answers with.
 */
export async function listUnpagedV3<T>(
  client: V3Transport,
  op: V3OperationId,
  call: V3Call,
  context: string,
  hints?: V3Hints,
  isComplete: (rows: T[]) => boolean = () => true
): Promise<T[]> {
  const { response, body } = await exchange(
    client,
    V3_OPERATIONS[op],
    call,
    context,
    hints
  );
  const rows = (body as { data?: unknown } | null | undefined)?.data;
  if (!Array.isArray(rows) || !isComplete(rows as T[])) {
    throw unusable(response, context);
  }
  return rows as T[];
}

const FULL_WALK_PAGE_SIZE = 100;
const FULL_WALK_MAX_PAGES = 50;

/**
 * Read a whole list, for a check that has to see every row (a category with
 * the same name), or up to the first page `isLast` accepts. A list too long
 * to read refuses the call: "not found" after a part of it would be a guess.
 */
export async function listAllV3<T>(
  client: V3Transport,
  op: V3OperationId,
  call: V3Call,
  context: string,
  isLast: (page: T[]) => boolean = () => false
): Promise<T[]> {
  const rows: T[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < FULL_WALK_MAX_PAGES; page += 1) {
    const { data, next_cursor } = await listV3<T>(
      client,
      op,
      { ...call, query: { ...call.query, limit: FULL_WALK_PAGE_SIZE, cursor } },
      context
    );
    rows.push(...data);
    if (next_cursor === null || isLast(data)) return rows;
    cursor = next_cursor;
  }
  throw new ToolInputError(
    `Could not ${context}: the list has more than ${FULL_WALK_PAGE_SIZE * FULL_WALK_MAX_PAGES} rows, too many to read in one call. Nothing was changed; do this in Altegio.`
  );
}
