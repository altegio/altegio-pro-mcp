/**
 * Tool factory.
 *
 * `defineTool` turns a single declarative definition — a Zod input schema, an
 * optional structured-output schema, MCP annotations, and a small handler — into
 * a `DefinedTool` that knows how to (a) render its MCP tool spec and (b) build a
 * client-bound call handler.
 *
 * Unlike the original factory this one preserves everything current `main`
 * relies on: structured output (`structuredContent` + `outputSchema`, PRO-4),
 * tool `annotations` (PRO-5), and the shared typed-error wrapper. The input
 * JSON Schema is generated from the Zod schema via zod 4's native
 * `z.toJSONSchema`, so the definition is the single source of truth.
 */
import { z, ZodError, type ZodType } from 'zod';
import type { AltegioClient } from '../providers/altegio-client.js';
import {
  prepareConfirmation,
  CONFIRMATION_TOKEN_ARG,
  CONFIRMATION_TOKEN_SCHEMA,
  type ConfirmationSpec,
  type ConfirmedCall,
  type PreparedConfirmation,
} from './confirmation.js';
import {
  withErrorHandling,
  withNextStepSchema,
  type NextStep,
  type PendingToolResult,
  type ToolContent,
  type ToolResult,
} from './tool-result.js';
import type { ApiFailure } from '../api/failure.js';
import { requiredScopesFor, type ToolScope } from './scopes.js';
import {
  withCountingRules,
  withCountingRulesSchema,
} from './counting-rules.js';
import {
  acceptedKeysAt,
  capPageSize,
  coerceIdStrings,
  FORMER_NAMES_UNTIL,
  issuesAsSent,
  renameFormer,
  compactJsonSchema,
  type PageSizeCap,
} from './input-normalization.js';
import {
  notePageSizeCapped,
  noteRenamedArguments,
} from '../utils/tool-call-observation.js';
import { REFRESH_TOOL_LIST } from './serving-view.js';
import { isV3Tool } from './v3-tools.js';

export interface ToolAnnotations {
  title?: string;
  readOnlyHint?: boolean;
  destructiveHint?: boolean;
  idempotentHint?: boolean;
  openWorldHint?: boolean;
}

/** What a tool handler returns: human-readable text plus optional structured payload. */
export interface HandlerOutput {
  text: string;
  structuredContent?: unknown;
  nextStep?: NextStep;
  /** A partial workflow or refused mutation did not finish its requested work. */
  isError?: boolean;
  /** With `isError`: what Altegio answered, when its answer ended the work. */
  failure?: ApiFailure;
  /**
   * Content blocks appended after the text summary — a `resource_link` to
   * output that does not fit in the result's size budget (ADR-001 D8).
   */
  extraContent?: ToolContent[];
}

export interface ToolContext<T> {
  input: T;
  client: AltegioClient;
  /**
   * Present when a person confirmed this call (`confirm`): the version they
   * were shown and the call's idempotency key (see `./confirmation.ts`).
   */
  confirmation?: ConfirmedCall;
}

export interface ToolDefinition<T extends ZodType> {
  name: string;
  category: string;
  description: string;
  annotations?: ToolAnnotations;
  input: T;
  outputSchema?: Record<string, unknown>;
  /**
   * Require a human to confirm this call before it runs (see
   * `./confirmation.ts`). Declaring it here adds the always-present
   * `confirmation_token` argument to `inputSchema` and registers the tool with
   * the gate in `./registry.ts`; the handler itself stays unchanged and never
   * sees the token.
   */
  confirm?: ConfirmationSpec<z.infer<T>>;
  /**
   * Arguments the tool no longer takes → what to do instead, as a sentence.
   * Hosts keep old tool lists, so such a call is refused with this hint before
   * anything is sent. A list read by cursor gets one for `page` by itself.
   */
  retired?: Readonly<Record<string, string>>;
  /**
   * Retired arguments → the one value that asks for what the tool does anyway.
   * A host that fills in the defaults of an old tool list sends it on every
   * call, so it is dropped, not refused; any other value gets its hint. A list
   * read by cursor does this with `page: 1` by itself.
   */
  harmless?: Readonly<Record<string, unknown>>;
  /**
   * Former argument names → the current ones, for an argument that takes the
   * same values as before. Taken until `FORMER_NAMES_UNTIL` and not published;
   * an argument whose meaning changed goes to `retired` instead.
   */
  renamed?: Readonly<Record<string, string>>;
  /**
   * For a write: the read-only tool that shows whether it was saved. Named to
   * the agent when Altegio did not confirm the write.
   */
  verifyWith?: string;
  /**
   * The argument of `verifyWith` without which its answer lacks what this tool
   * writes: named next to it.
   */
  verifyArgument?: string;
  /**
   * Token scopes this tool's execution requires (see `./scopes.ts`).
   *
   * A definition never authors this: `defineTool` fills it from the one map
   * in `./scopes.ts`, keyed by tool name, and a value written here is
   * overwritten. That indirection is the point — the scope vocabulary is a
   * placeholder awaiting the API team, so a rename has to be an edit in one
   * file rather than across seventy definitions. The field exists so a tool's
   * requirement is readable off `meta`, next to its annotations and its
   * confirmation spec, and so the registry enforces what the tool declares.
   */
  requiredScopes?: readonly ToolScope[];
  handler: (ctx: ToolContext<z.infer<T>>) => Promise<HandlerOutput>;
}

export interface McpToolSpec {
  name: string;
  description: string;
  annotations?: ToolAnnotations;
  inputSchema: Record<string, unknown>;
  outputSchema?: Record<string, unknown>;
}

export interface DefinedTool<T extends ZodType = ZodType> {
  toMcpTool: () => McpToolSpec;
  createHandler: (
    client: AltegioClient
  ) => (args: unknown, confirmation?: ConfirmedCall) => Promise<ToolResult>;
  /**
   * Present only when the definition declares `confirm`. Binds the declared
   * spec to one set of raw arguments with the input generic erased, so the
   * registry can hold the gates for every tool in one map. Returns `undefined`
   * for arguments the tool would reject anyway. The confirmation token binds
   * the parsed, canonical input (`./input-normalization.ts`), not the raw
   * arguments, so a cosmetic difference on the repeat does not void it.
   */
  prepareConfirmation?: (args: unknown) => PreparedConfirmation | undefined;
  /**
   * What the handler's own input validation finds wrong with `args` — the
   * same normalization and strictness — or `undefined` when they pass. The
   * registry uses it to resolve a former tool name and to classify failures.
   */
  inputIssues: (args: unknown) => ZodError['issues'] | undefined;
  meta: ToolDefinition<T>;
}

/**
 * Generate a plain JSON Schema for the MCP `inputSchema` (drops the `$schema`
 * key and the generator noise `compactJsonSchema` lists).
 *
 * `withConfirmationToken` adds the optional `confirmation_token` argument. It
 * is added unconditionally, never from the connected client's capabilities:
 * `tools/list` must be identical for every connection to one path (ADR-001 D7),
 * so the argument exists even on hosts that will never need it.
 */
function inputJsonSchema(
  schema: ZodType,
  withConfirmationToken: boolean
): Record<string, unknown> {
  const json = compactJsonSchema(
    z.toJSONSchema(schema, { io: 'input' })
  ) as Record<string, unknown>;
  delete json.$schema;
  if (!withConfirmationToken) return json;

  const properties = (json.properties ?? {}) as Record<string, unknown>;
  return {
    ...json,
    properties: {
      ...properties,
      [CONFIRMATION_TOKEN_ARG]: { ...CONFIRMATION_TOKEN_SCHEMA },
    },
  };
}

/** Says that a page was served smaller than asked, and how to read on. */
function pageSizeCapNotice(cap: PageSizeCap, byCursor: boolean): ToolContent {
  return {
    type: 'text',
    text:
      `page_size ${cap.requested} is above this tool's maximum of ${cap.served}, ` +
      `so this page holds up to ${cap.served} items. Read on with ` +
      (byCursor
        ? 'pagination.next_cursor from this result as cursor.'
        : 'pagination.next_page and pagination.page_size from this result.'),
  };
}

/**
 * Says that a former name was taken. It does not ask for the current one: the
 * caller's tool list may lack it, and then its value arrives as a string.
 */
function formerNamesNotice(
  used: readonly string[],
  renamed: Readonly<Record<string, string>>
): ToolContent {
  const names = used.map(
    (name) => `"${name}" is the former name of "${renamed[name]}"`
  );
  return {
    type: 'text',
    text:
      `${names.join('; ')}, taken at least until ${FORMER_NAMES_UNTIL}: your app holds a tool list ` +
      `from an older release of this server. When this task is done, ${REFRESH_TOOL_LIST}`,
  };
}

/** What replaced the page number of a list that now continues by cursor. */
const PAGE_RETIRED =
  'results are read by cursor. Pass pagination.next_cursor as cursor.';

/**
 * The tool to check an unconfirmed write with, unless it would refuse the
 * sign-in of this connection: a tool of API v3 takes an OAuth token only.
 */
function usableCheck(
  tool: string | undefined,
  client: AltegioClient
): string | undefined {
  return tool && isV3Tool(tool) && client.userTokenKind() !== 'oauth'
    ? undefined
    : tool;
}

export function defineTool<T extends ZodType>(
  def: ToolDefinition<T>
): DefinedTool<T> {
  // Reject misspelled or obsolete top-level arguments instead of silently
  // dropping them before a mutation. Nested adapter payloads keep their schemas.
  const schema =
    def.input instanceof z.ZodObject ? def.input.strict() : def.input;
  const inputKeys = acceptedKeysAt(schema, []) ?? [];
  const byCursor = inputKeys.includes('cursor') && !inputKeys.includes('page');
  const renamed = def.renamed ?? {};
  const retired = {
    ...(byCursor ? { page: PAGE_RETIRED } : {}),
    ...Object.fromEntries(
      Object.entries(renamed).map(([former, current]) => [
        former,
        `Pass ${current} instead.`,
      ])
    ),
    ...def.retired,
  };
  const harmless = Object.entries({
    ...(byCursor ? { page: 1 } : {}),
    ...def.harmless,
  });
  /**
   * The arguments as the schema should judge them: the confirmation token
   * removed (the handler never sees it), what a cached schema adds without
   * asking for anything (`harmless`) dropped, former names replaced (`former`
   * lists them), id digit strings turned into ids and an oversized first page
   * lowered to the ceiling (`cap` says so).
   */
  const prepared = (
    args: unknown
  ): { value: unknown; cap?: PageSizeCap; former: string[] } => {
    let input: unknown = args ?? {};
    if (
      def.confirm &&
      input &&
      typeof input === 'object' &&
      !Array.isArray(input)
    ) {
      const rest = { ...(input as Record<string, unknown>) };
      delete rest[CONFIRMATION_TOKEN_ARG];
      input = rest;
    }
    if (
      harmless.length > 0 &&
      input &&
      typeof input === 'object' &&
      !Array.isArray(input)
    ) {
      const rest = { ...(input as Record<string, unknown>) };
      for (const [key, value] of harmless) {
        if (Object.hasOwn(rest, key) && rest[key] === value) delete rest[key];
      }
      input = rest;
    }
    const { value, used } = renameFormer(input, renamed);
    return {
      ...capPageSize(schema, coerceIdStrings(schema, value)),
      former: used,
    };
  };
  const normalized = (args: unknown): unknown => prepared(args).value;
  // An unknown top-level key is answered with the keys the tool does take.
  const acceptedKeys = (path: readonly PropertyKey[]) => {
    const keys = acceptedKeysAt(schema, path);
    return keys && path.length === 0 && def.confirm
      ? [...keys, CONFIRMATION_TOKEN_ARG]
      : keys;
  };
  return {
    toMcpTool: () => ({
      name: def.name,
      description: def.description,
      ...(def.annotations ? { annotations: def.annotations } : {}),
      inputSchema: inputJsonSchema(schema, def.confirm !== undefined),
      outputSchema: withNextStepSchema(
        withCountingRulesSchema(def.name, def.outputSchema),
        def.confirm !== undefined
      ),
    }),

    ...(def.confirm
      ? {
          prepareConfirmation: prepareConfirmation(def.confirm, (args) => {
            const parsed = schema.safeParse(normalized(args));
            return parsed.success ? (parsed.data as z.infer<T>) : undefined;
          }),
        }
      : {}),

    inputIssues: (args) => {
      const { value, former } = prepared(args);
      const parsed = schema.safeParse(value);
      return parsed.success
        ? undefined
        : issuesAsSent(parsed.error.issues, former, renamed);
    },

    createHandler:
      (client: AltegioClient) =>
      (args: unknown, confirmation?: ConfirmedCall) =>
        withErrorHandling(
          def.name,
          async () => {
            const { value, cap, former } = prepared(args);
            if (former.length > 0) noteRenamedArguments(former);
            const parsed = schema.safeParse(value);
            if (!parsed.success) {
              throw new ZodError(
                issuesAsSent(parsed.error.issues, former, renamed)
              );
            }
            const input = parsed.data as z.infer<T>;
            if (cap) notePageSizeCapped();
            const {
              text,
              structuredContent,
              nextStep,
              extraContent,
              isError,
              failure,
            } = await def.handler({
              input,
              client,
              ...(confirmation ? { confirmation } : {}),
            });
            const result: PendingToolResult = {
              content: [
                { type: 'text' as const, text },
                ...(cap ? [pageSizeCapNotice(cap, byCursor)] : []),
                ...(former.length > 0
                  ? [formerNamesNotice(former, renamed)]
                  : []),
                ...(extraContent ?? []),
              ],
            };
            if (structuredContent !== undefined) {
              // Only a finished result states what its numbers count.
              result.structuredContent =
                isError === true
                  ? structuredContent
                  : withCountingRules(def.name, structuredContent);
            }
            if (isError === true) result.isError = true;
            if (nextStep !== undefined) result.nextStep = nextStep;
            if (failure !== undefined) result.failure = failure;
            return result;
          },
          {
            acceptedKeysAt: acceptedKeys,
            retired,
            readOnly: def.annotations?.readOnlyHint === true,
            verifyWith: () => usableCheck(def.verifyWith, client),
            ...(def.verifyArgument === undefined
              ? {}
              : { verifyArgument: def.verifyArgument }),
          }
        ),

    meta: { ...def, retired, requiredScopes: requiredScopesFor(def.name) },
  };
}
