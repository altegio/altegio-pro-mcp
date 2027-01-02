import { RequestActivity } from '../utils/request-lifecycle.js';
import { ZodError } from 'zod';
import { createLogger, logSafeToken, sessionLogId } from '../utils/logger.js';
import { Server, type ServerContext } from '@modelcontextprotocol/server';
import {
  ProtocolError as McpError,
  ProtocolErrorCode as ErrorCode,
  SdkError,
  SdkErrorCode,
} from '@modelcontextprotocol/server';
import { AltegioClient } from '../providers/altegio-client.js';
import { OnboardingHandlers } from './onboarding-handlers.js';
import { OnboardingStateManager } from '../providers/onboarding-state-manager.js';
import { orderedToolEntries, servedDefinedTools } from './inventory.js';
import {
  dispatcherFor,
  isDispatchCall,
  resolveDispatch,
  staleListNudge,
  type Dispatcher,
  type DispatchTargets,
} from './dispatch.js';
import { createCallerQuota, quotaCaller } from './caller-quota.js';
import {
  readOnlyRefusalMessage,
  DEFAULT_FACET,
  READONLY_VIEW,
  type DefaultViewListing,
  type FacetKey,
  type FacetIndex,
} from './facets.js';
import { addressesServing, listView } from './listing.js';
import {
  splitRetired,
  withErrorHandling,
  withNextStep,
  type ToolResult,
} from './tool-result.js';
import { isV3Tool } from './v3-tools.js';
import { legacySignIn } from '../api/http-failure.js';
import {
  ELICITATION_TIMEOUT_MS,
  ElicitationTimeout,
  ElicitationUndeliverable,
  requireConfirmation,
  type ConfirmationAnswer,
  type ConfirmationRuntime,
  type ConfirmedCall,
  type GateStop,
  type PreparedConfirmation,
} from './confirmation.js';
import {
  onboardingConfirmations,
  onboardingTools,
} from './onboarding-registry.js';
import {
  assertChainAllowed,
  assertCompanyAllowed,
  getRequestGrants,
  getRequestScopes,
  requestContextFromHeaders,
  requestPrincipalKey,
  runWithContext,
  runWithRequiredScopes,
} from '../request-context.js';
import { DEFAULT_PUBLIC_BASE_URL } from '../config/schema.js';
import {
  checkToolScopes,
  requiredScopesFor,
  requiredScopesForCall,
  type ToolScope,
} from './scopes.js';
import {
  callToolInstruction,
  onServerToken,
  runOnView,
  type ServingView,
} from './serving-view.js';
import {
  legacyAliasTargets,
  translateLegacyArguments,
} from './legacy-aliases.js';
import { getOperation } from './executor/catalog.js';
import {
  FEEDBACK_NUDGE,
  submitFeedbackTool,
} from './definitions/feedback.tools.js';
import {
  AltegioApiError,
  AuthenticationError,
  ExecutorRefusalError,
  InvalidParamsError,
  LegacySignInError,
} from '../utils/errors.js';
import {
  createToolCallObservation,
  isTimeout,
  runObservingToolCall,
  summarizeIssues,
  type ToolCallObservation,
  type ValidationIssue,
} from '../utils/tool-call-observation.js';

type CallHandler = (
  args: unknown,
  confirmation?: ConfirmedCall
) => Promise<ToolResult>;

/** A tool's confirmation spec bound to raw arguments (see `./confirmation.ts`). */
type PrepareConfirmation = (args: unknown) => PreparedConfirmation | undefined;

export interface RegisterToolsOptions {
  readonly activity?: RequestActivity;
  /** Which static view to serve. Defaults to the full default view. */
  readonly facet?: FacetKey;
  /**
   * Admit the email + password login tools to the HTTP views (config switch).
   * Off by default; the unfiltered `all` view stdio uses always has them.
   */
  readonly exposePasswordLogin?: boolean;
  /** What `/mcp` lists (config switch `MCP_DEFAULT_VIEW`); compact by default. */
  readonly defaultListing?: DefaultViewListing;
  /**
   * Public base URL this deployment is reached at, used to name the complete
   * surface in the read-only view's refusal. Defaults to the published public
   * endpoint (`MCP_PUBLIC_BASE_URL`).
   */
  readonly publicBaseUrl?: string;
  /**
   * How long a confirmation prompt may wait for the host's answer before the
   * gate falls back to the token path. Defaults to `ELICITATION_TIMEOUT_MS`;
   * tests shorten it.
   */
  readonly elicitationTimeoutMs?: number;
}

/**
 * The tool inventory and its `tools/list` order live in `./inventory.ts`, the
 * one module that enumerates the surface; re-exported here because that is
 * where callers have always imported it from.
 */
export { orderedToolEntries, type ToolEntry } from './inventory.js';

function outOfFacetError(
  name: string,
  facet: FacetKey,
  index: FacetIndex,
  publicBaseUrl: string
): McpError {
  // The read-only view refuses on policy, not on context budget, so it gets a
  // message a model can act on rather than a pointer to a sibling facet.
  if (facet === READONLY_VIEW) {
    return new McpError(
      ErrorCode.MethodNotFound,
      readOnlyRefusalMessage(name, publicBaseUrl)
    );
  }

  const paths = addressesServing(name, index, publicBaseUrl);
  const where =
    paths.length > 0
      ? ` Reach it on ${paths.join(' or ')}.`
      : ' This deployment does not serve it.';
  return new McpError(
    ErrorCode.MethodNotFound,
    `Tool "${name}" is not served by the "${facet}" view of this endpoint.${where}`
  );
}

/** The id an argument names as the schema reads it: a positive integer or its digits. */
function idArgument(args: unknown, key: string): number | undefined {
  if (!args || typeof args !== 'object' || Array.isArray(args)) {
    return undefined;
  }
  const value = (args as Record<string, unknown>)[key];
  const id =
    typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value;
  return typeof id === 'number' && Number.isSafeInteger(id) && id > 0
    ? id
    : undefined;
}

/**
 * The refusal the API client would give the location or chain a call names,
 * checked against the scopes this call needs. The scope gate knows only the
 * union across the consent, so a deletion in a location granted without the
 * write would otherwise prompt a person and then fail.
 */
function reachRefusal(
  args: unknown,
  required: readonly ToolScope[]
): AltegioApiError | undefined {
  const location = idArgument(args, 'location_id');
  const chain = idArgument(args, 'chain_id');
  try {
    runWithRequiredScopes(required, () => {
      if (location !== undefined) assertCompanyAllowed(location);
      if (chain !== undefined) assertChainAllowed(chain);
    });
  } catch (error) {
    if (error instanceof AltegioApiError && error.statusCode === 403) {
      return error;
    }
    throw error;
  }
  return undefined;
}

/**
 * Bind the confirmation gate to one MCP request.
 *
 * The prompt is related to the tool call that triggered it
 * (`relatedRequestId`), so Streamable HTTP sends it on that call's own
 * response stream, which the host is reading. `context.mcpReq.elicitInput`
 * does not relate it by itself: until 2026-11-23 the prompt went to the
 * standalone GET stream, which many hosts behind the proxy never open, and
 * the transport dropped it there silently. Modern calls use the same
 * confirmation-token fallback as old hosts.
 *
 * The capability check is the point of this function: `elicitInput` throws
 * synchronously on a client that never declared elicitation, and a host that
 * silently ignores the request would otherwise leave the tool call hanging.
 * The timeout bounds the host that declared it and still ignores it, before
 * the host's own tool timeout ends the call. `prompts` is per connection:
 * whether this host has answered a prompt (`ConfirmationRuntime.hasAnswered`).
 */
function confirmationRuntime(
  server: Server,
  context: ServerContext,
  timeoutMs: number,
  prompts: { answered: boolean }
): ConfirmationRuntime {
  return {
    supportsElicitation: () =>
      // Modern requests use the existing argument-bound confirmation token.
      // Push elicitation is legal only on a negotiated legacy connection.
      !context.mcpReq.envelope &&
      Boolean(server.getClientCapabilities()?.elicitation?.form),

    hasAnswered: () => prompts.answered,

    elicit: async (message): Promise<ConfirmationAnswer> => {
      try {
        const result = await context.mcpReq.elicitInput(
          {
            mode: 'form',
            message,
            // This is a confirmation, with no data to collect. MCP's action
            // already expresses consent; a second decision field makes hosts
            // reject an otherwise explicit accept or display two choices.
            requestedSchema: { type: 'object', properties: {} },
          },
          {
            timeout: timeoutMs,
            relatedRequestId: context.mcpReq.id,
            signal: context.mcpReq.signal,
          }
        );
        prompts.answered = true;
        return result.action;
      } catch (error) {
        // A cancelled tool call: the SDK reports the abort as a timeout.
        if (context.mcpReq.signal.aborted) throw error;
        if (error instanceof SdkError) {
          if (error.code === SdkErrorCode.RequestTimeout) {
            throw new ElicitationTimeout(timeoutMs);
          }
          if (UNDELIVERABLE.has(error.code)) {
            throw new ElicitationUndeliverable(error.message);
          }
        }
        // Declared the capability, has no handler for it.
        if (
          error instanceof McpError &&
          error.code === ErrorCode.MethodNotFound
        ) {
          throw new ElicitationUndeliverable(error.message);
        }
        throw error;
      }
    },
  };
}

/** SDK failures that mean the prompt never reached the host. */
const UNDELIVERABLE: ReadonlySet<SdkErrorCode> = new Set([
  SdkErrorCode.NotConnected,
  SdkErrorCode.ConnectionClosed,
  SdkErrorCode.SendFailed,
  SdkErrorCode.CapabilityNotSupported,
]);

/**
 * How a gate stop is classified in the `tool_call` log. A token issued to a
 * host without elicitation is `confirmation_required`, the call waiting for a
 * person; every other stop is an error, so a prompt that never reached anyone
 * shows in the error rate instead of passing for a confirmation request.
 */
const GATE_STOP_ERROR_CLASS: Readonly<
  Record<Exclude<GateStop, 'confirmation_required'>, ToolErrorClass>
> = {
  elicitation_timeout: 'confirmation_failed',
  elicitation_undeliverable: 'confirmation_failed',
  elicitation_unanswered: 'confirmation_failed',
  elicitation_failed: 'confirmation_failed',
  invalid_token: 'confirmation_failed',
  declined: 'confirmation_declined',
  cancelled: 'confirmation_declined',
  refused: 'validation',
};

/** Why a tool call did not succeed, as the `tool_call` log reports it. */
export type ToolErrorClass =
  | 'validation'
  | 'upstream_4xx'
  | 'upstream_5xx'
  | 'auth'
  /** A tool of API v3 called with the old Altegio sign-in. */
  | 'legacy_sign_in'
  | 'scope_denied'
  | 'out_of_view'
  | 'confirmation_required'
  /** The prompt was not answered or not delivered, or the token is invalid. */
  | 'confirmation_failed'
  /** The host answered the prompt with a decline or a cancel. */
  | 'confirmation_declined'
  | 'unknown_tool'
  | 'timeout'
  | 'cancelled'
  | 'rate_limited'
  | 'internal';

/** A name a reply or a log line may repeat: nothing else a caller sent is. */
const SAFE_TOOL_NAME = /^[A-Za-z0-9_.-]{1,64}$/;

/** The answer to a tool name this server does not define. */
function unknownToolResult(
  requested: string,
  targets: readonly string[] | undefined,
  servingView: ServingView
): ToolResult {
  let text: string;
  if (targets) {
    const named = targets.map((target) => {
      if (servingView.serves(target)) return `\`${target}\``;
      const where = servingView.addressesServing(target);
      return where.length > 0
        ? `\`${target}\` (served on ${where.join(' or ')})`
        : `\`${target}\``;
    });
    text =
      `\`${requested}\` is a former tool name. Call ${named.join(' or ')} ` +
      'instead, with the arguments its current input schema defines ' +
      '(refresh the tool list with tools/list).';
  } else {
    const name = SAFE_TOOL_NAME.test(requested) ? ` "${requested}"` : '';
    text =
      `This server has no tool${name}. Refresh the tool list with ` +
      'tools/list and call one of the tools it returns.';
  }
  return {
    content: [{ type: 'text', text }],
    structuredContent: { next_step: text },
    isError: true,
  };
}

/**
 * The answer to a former tool name whose arguments, translated to its
 * replacement's names, still do not fit: what to change, in the replacement's
 * argument names only. An argument the replacement does not take is counted,
 * never named — it is caller text, not one of our fixed strings — unless the
 * replacement retired it: then its hint says what to pass instead.
 */
function legacyArgumentsResult(
  requested: string,
  target: string,
  issues: ZodError['issues'],
  retired?: Readonly<Record<string, string>>
): ToolResult {
  const hints: string[] = [];
  const problems: string[] = [];
  let unknown = 0;
  for (const issue of issues) {
    if (issue.code === 'unrecognized_keys') {
      const keys = splitRetired(
        issue.keys,
        issue.path.length === 0 ? retired : undefined
      );
      hints.push(...keys.hints);
      unknown += keys.unknown.length;
    } else if (
      issue.code === 'too_big' &&
      issue.path.length === 1 &&
      issue.path[0] === 'page_size' &&
      typeof issue.maximum === 'number'
    ) {
      problems.push(
        `page_size is at most ${issue.maximum}; follow pagination.next_page with pagination.page_size to read the rest`
      );
    } else {
      const [key] = issue.path;
      problems.push(
        typeof key === 'string' && SAFE_TOOL_NAME.test(key)
          ? `\`${key}\`: ${issue.message}`
          : issue.message
      );
    }
  }
  if (unknown > 0) {
    problems.push(
      `${unknown} argument${unknown === 1 ? '' : 's'} it does not take`
    );
  }
  // Every hint is ours and says what replaced an argument; none is cut.
  const listed = [...hints, ...problems.slice(0, 5)].join('; ');
  const text =
    `\`${requested}\` is a former tool name for \`${target}\`, and its ` +
    `arguments do not fit \`${target}\`: ${listed}. ` +
    `Call \`${target}\` with the arguments its current input schema defines ` +
    '(refresh the tool list with tools/list).';
  return {
    content: [{ type: 'text', text }],
    structuredContent: {
      next_step: `Correct the arguments (${listed}). ${callToolInstruction(target, 'with the arguments in its current input schema')}`,
    },
    isError: true,
  };
}

/**
 * Whether a failed call should point the agent at `feedback_submit`: the API
 * answered 5xx, or an error no typed class describes ended it — the failures
 * that look like a defect. Validation, access and transient failures do not:
 * the agent recovers from those itself, and a nudge on every error would
 * flood the reports with its own mistakes.
 */
function invitesFeedback(
  tool: string,
  observation: ToolCallObservation,
  failed: { error_class: ToolErrorClass; upstream_status?: number }
): boolean {
  if (tool === submitFeedbackTool.meta.name) return false;
  if (failed.error_class === 'upstream_5xx') {
    return failed.upstream_status !== undefined;
  }
  return (
    failed.error_class === 'internal' && observation.unexpectedError === true
  );
}

/**
 * How often one caller reads the stale-list nudge: a reminder, not a line on
 * every call of a host that cannot refresh its list by itself. Process-local,
 * so a redeploy starts it over.
 */
export const STALE_LIST_NUDGE_LIMIT = {
  nudges: 2,
  windowMs: 7 * 24 * 60 * 60_000,
};
const staleListQuota = createCallerQuota({
  limit: STALE_LIST_NUDGE_LIMIT.nudges,
  windowMs: STALE_LIST_NUDGE_LIMIT.windowMs,
});

/** Forget whom the stale-list nudge has reached. */
export function clearStaleListNudges(): void {
  staleListQuota.clear();
}

/** UTF-8 bytes of what a result carries: text blocks plus structured content. */
function resultBytes(result: ToolResult): number {
  let bytes = 0;
  try {
    for (const block of result.content ?? []) {
      bytes += Buffer.byteLength(
        block.type === 'text' ? block.text : JSON.stringify(block)
      );
    }
    if (result.structuredContent !== undefined) {
      bytes += Buffer.byteLength(
        JSON.stringify(result.structuredContent) ?? ''
      );
    }
  } catch {
    // A result that cannot be serialized fails in the SDK, not in the log.
  }
  return bytes;
}

/**
 * Classify a failed call from what it did: the upstream statuses and the
 * typed errors noted while it ran (`../utils/tool-call-observation.ts`), the
 * thrown error if there was one, and — only when nothing upstream explains
 * it — whether the arguments validate and whether the caller is signed in.
 */
function classifyFailure(
  observation: ToolCallObservation,
  thrown: unknown,
  argsInvalid: () => boolean,
  unauthenticated: () => boolean
): { error_class: ToolErrorClass; upstream_status?: number } {
  if (observation.rateLimited) return { error_class: 'rate_limited' };
  if (observation.upstreamFailure === 'cancelled')
    return { error_class: 'cancelled' };
  const cause = thrown ?? observation.lastError;
  const status = observation.upstreamErrorStatus;
  if (cause instanceof LegacySignInError) {
    return { error_class: 'legacy_sign_in' };
  }
  if (observation.upstreamFailure === 'timeout' || isTimeout(cause)) {
    return { error_class: 'timeout' };
  }
  if (status !== undefined) {
    return {
      error_class:
        status === 401
          ? 'auth'
          : status >= 500
            ? 'upstream_5xx'
            : 'upstream_4xx',
      upstream_status: status,
    };
  }
  if (cause instanceof AuthenticationError) return { error_class: 'auth' };
  // The API was unreachable: no status, but the failure is upstream's.
  if (observation.upstreamFailure === 'network') {
    return { error_class: 'upstream_5xx' };
  }
  if (
    cause instanceof ZodError ||
    cause instanceof ExecutorRefusalError ||
    cause instanceof InvalidParamsError ||
    (cause instanceof McpError && cause.code === ErrorCode.InvalidParams) ||
    argsInvalid()
  ) {
    return { error_class: 'validation' };
  }
  // Raised locally, before any request: the declared company scope (403), or
  // a precondition the arguments did not meet.
  if (cause instanceof AltegioApiError && cause.statusCode !== undefined) {
    if (cause.statusCode === 403) return { error_class: 'scope_denied' };
    if (cause.statusCode >= 400 && cause.statusCode < 500) {
      return { error_class: 'validation' };
    }
  }
  if (unauthenticated()) return { error_class: 'auth' };
  return { error_class: 'internal' };
}

/**
 * Which arguments failed validation, for the `tool_call` log: the issues the
 * handler noted, the thrown schema error's, an executor refusal's reason and
 * parameter names, or — when nothing was noted — the tool's own validation
 * re-run. Codes, paths and argument names only, never values.
 */
function validationIssuesOf(
  observation: ToolCallObservation,
  thrown: unknown,
  inputIssues: () => ZodError['issues'] | undefined
): ValidationIssue[] | undefined {
  if (observation.validationIssues) return observation.validationIssues;
  if (thrown instanceof ZodError) return summarizeIssues(thrown.issues);
  const cause = thrown ?? observation.lastError;
  if (cause instanceof ExecutorRefusalError) {
    const data = (cause.data ?? {}) as Record<string, unknown>;
    const keys = [data.fields, data.missing].find(Array.isArray);
    return summarizeIssues([
      {
        code: typeof data.reason === 'string' ? data.reason : 'refused',
        path: [],
        ...(keys ? { keys } : {}),
      },
    ]);
  }
  const issues = inputIssues();
  return issues ? summarizeIssues(issues) : undefined;
}

/** `name/version` from the first product of a User-Agent header. */
function userAgentProduct(value: unknown): {
  name?: string;
  version?: string;
} {
  if (typeof value !== 'string') return {};
  const [product = ''] = value.trim().split(/\s+/, 1);
  const [name, version] = product.split('/', 2);
  return { name: logSafeToken(name), version: logSafeToken(version) };
}

export function registerTools(
  server: Server,
  client: AltegioClient,
  options: RegisterToolsOptions = {}
): string[] {
  // Factory-defined CRUD tools (auth, location, team members, positions,
  // services, categories, schedules, appointments) — discovered from
  // ./definitions.
  const factoryTools = servedDefinedTools();
  const handlers = new Map<string, CallHandler>(
    factoryTools.map((tool) => [tool.meta.name, tool.createHandler(client)])
  );
  // Input validation as each handler runs it, for resolving a legacy alias and
  // for telling a validation failure from other failures in the tool_call log.
  const inputIssuesOf = new Map(
    factoryTools.map((tool) => [tool.meta.name, tool.inputIssues])
  );

  const retiredOf = new Map(
    factoryTools.map((tool) => [tool.meta.name, tool.meta.retired])
  );

  // Destructive tools that require a human confirmation before they run. The
  // gate is enforced here and nowhere else: this is the only code path that
  // has both the MCP `Server` (to send `elicitation/create`) and the id of the
  // request the prompt has to be related to. Factory tools declare it as
  // `confirm` on the definition; the onboarding wizard keeps hand-written
  // specs and declares it alongside them.
  const confirmations = new Map<string, PrepareConfirmation>(
    Object.entries(onboardingConfirmations)
  );
  for (const tool of factoryTools) {
    if (tool.prepareConfirmation) {
      confirmations.set(tool.meta.name, tool.prepareConfirmation);
    }
  }

  // What each tool's execution requires of the caller's token (ADR-001 D7
  // keeps this out of `tools/list` — see ./scopes.ts). Factory tools carry the
  // requirement on their definition, where the factory filled it in from the
  // map; the hand-written onboarding specs are looked up by name in the same
  // map, so both come from one source.
  const requiredScopes = new Map<string, readonly ToolScope[]>(
    onboardingTools.map((spec) => [spec.name, requiredScopesFor(spec.name)])
  );
  for (const tool of factoryTools) {
    requiredScopes.set(tool.meta.name, tool.meta.requiredScopes ?? []);
  }

  // Onboarding wizard — stateful subsystem kept in its own registry/handlers.
  const stateManager = new OnboardingStateManager();
  const onboarding = new OnboardingHandlers(client, stateManager);
  const onboardingDispatch: Record<string, CallHandler> = {
    onboarding_start: (args) => onboarding.start(args),
    onboarding_resume: (args) => onboarding.resume(args),
    onboarding_status: (args) => onboarding.status(args),
    onboarding_add_positions: (args) => onboarding.addPositions(args),
    onboarding_set_schedules: (args) => onboarding.setSchedules(args),
    onboarding_add_team_members_batch: (args) => onboarding.addStaffBatch(args),
    onboarding_add_services_batch: (args) => onboarding.addServicesBatch(args),
    onboarding_add_categories: (args) => onboarding.addCategories(args),
    onboarding_import_clients: (args) => onboarding.importClients(args),
    onboarding_create_test_appointments: (args) =>
      onboarding.createTestBookings(args),
    onboarding_preview_data: (args) => onboarding.previewData(args),
    onboarding_rollback_phase: (args) => onboarding.rollbackPhase(args),
  };

  // One deterministic list per view, built once and shared by all sessions
  // (`./listing.ts`, which the byte budget measures too).
  const facet = options.facet ?? DEFAULT_FACET;
  const publicBaseUrl = options.publicBaseUrl ?? DEFAULT_PUBLIC_BASE_URL;
  const listing = listView(facet, {
    exposePasswordLogin: options.exposePasswordLogin,
    defaultListing: options.defaultListing,
    publicBaseUrl,
  });
  const { facetIndex, servingView } = listing;
  const visible = new Set(facetIndex.members(facet));
  // What this view's dispatcher runs (`./dispatch.ts`): on the compact
  // listing, the tools it does not list; nothing on a view without it. A
  // listed tool is called directly.
  const reachable = new Set(facetIndex.reachable(facet));
  const tiers = new Map<string, Dispatcher>(
    orderedToolEntries().map((entry) => [
      entry.spec.name,
      dispatcherFor(entry.spec),
    ])
  );
  const replyView: ServingView = {
    ...servingView,
    dispatcherFor: (name) => (visible.has(name) ? undefined : tiers.get(name)),
  };
  const dispatchTargets: DispatchTargets = {
    lists: (name) => visible.has(name),
    reaches: (name) => reachable.has(name),
    dispatcherOf: (name) => tiers.get(name),
    addressesServing: (name) => servingView.addressesServing(name),
  };

  // list handler — the same list for every connection to this facet
  server.setRequestHandler('tools/list', async () => ({
    tools: listing.tools.map((tool) => ({
      ...tool,
      inputSchema: { ...tool.inputSchema, type: 'object' as const },
    })),
  }));

  // Own keys only: a name such as `constructor` is not a tool.
  const handlerFor = (name: string): CallHandler | undefined =>
    handlers.get(name) ??
    (Object.hasOwn(onboardingDispatch, name)
      ? onboardingDispatch[name]
      : undefined);

  // call handler
  const activity = options.activity ?? new RequestActivity();
  // Whether this connection's host has answered a confirmation prompt. One
  // `Server` serves one HTTP session (or the stdio process), so this is per
  // connection; the gate reads it before falling back to the token.
  const prompts = { answered: false };
  server.setRequestHandler('tools/call', async (request, extra) => {
    const { name: requested, arguments: args } = request.params;
    // What the tool_call log reports about this call, filled in as it runs.
    const call: {
      tool: string;
      alias?: string;
      /** The dispatcher this call came through, for a dispatched tool. */
      via?: string;
      errorClass?: ToolErrorClass;
      validation?: ValidationIssue[];
      /** Why the confirmation gate stopped the call, if it did. */
      confirmation?: GateStop;
      /** Named directly by a name this view does not list. */
      unlisted?: boolean;
    } = { tool: 'unknown' };
    // The arguments the tool runs with: a former name's, translated.
    let callArgs = args;

    const execute = async (): Promise<ToolResult> => {
      let name = requested;
      // A dispatcher call runs as the tool it names, down the rest of this
      // path: scope, confirmation and the tool's own validation, logged under
      // the tool's name with `via`.
      if (isDispatchCall(requested) && visible.has(requested)) {
        call.tool = requested;
        const dispatched = resolveDispatch(requested, args, dispatchTargets);
        if ('refusal' in dispatched) {
          call.errorClass = dispatched.errorClass;
          return dispatched.refusal;
        }
        call.via = requested;
        name = dispatched.target;
        callArgs = dispatched.args;
      }
      let handler = handlerFor(name);
      let aliasIssues: ZodError['issues'] | undefined;
      if (!handler) {
        // A former name (`./legacy-aliases.ts`) runs as its one replacement,
        // with its former argument names translated; anything else is
        // answered in band, so the model reads which tool to call instead of
        // a protocol error.
        const targets = legacyAliasTargets(requested);
        if (targets) call.alias = requested;
        const target = targets?.length === 1 ? targets[0] : undefined;
        handler = target === undefined ? undefined : handlerFor(target);
        if (target === undefined || !handler) {
          call.errorClass = 'unknown_tool';
          return unknownToolResult(requested, targets, servingView);
        }
        name = target;
        callArgs = translateLegacyArguments(requested, args) as typeof args;
        aliasIssues = inputIssuesOf.get(target)?.(callArgs);
      }
      call.tool = name;
      // A tool the dispatcher reaches runs when named directly too: the same
      // gates apply, and a host that lists only `tools/list` never sends it.
      if (!visible.has(name) && !reachable.has(name)) {
        call.errorClass = 'out_of_view';
        throw outOfFacetError(name, facet, facetIndex, publicBaseUrl);
      }
      // A host calls only what its list names, so a name this view does not
      // list — a former one, or one the compact listing leaves to the
      // dispatcher — comes from a list an older release served.
      if (!call.via && !visible.has(requested)) call.unlisted = true;
      if (aliasIssues) {
        call.errorClass = 'validation';
        call.validation = summarizeIssues(aliasIssues);
        return legacyArgumentsResult(
          requested,
          name,
          aliasIssues,
          retiredOf.get(name)
        );
      }

      // Scope check before anything else the call does. It precedes the
      // confirmation gate on purpose: a call the token cannot authorise must
      // not prompt a human, and must not make the API read that resolves the
      // prompt's target. A caller with no declared scopes (local stdio)
      // passes straight through. The requirement is per call: a tool's own
      // scopes plus `clients:read_contact` when the arguments ask for
      // contacts; the same list is bound for the API client below, which
      // checks it against the grant of the resource the call reaches.
      const required = requiredScopesForCall(name, callArgs);
      const denial = checkToolScopes({
        toolName: name,
        required,
        granted: getRequestScopes(),
        consentHasNoLocation: getRequestGrants()?.locationIds.size === 0,
      });
      if (denial) {
        call.errorClass = 'scope_denied';
        return denial;
      }

      // API v3 takes only an Altegio OAuth sign-in. Said before the
      // confirmation and before any request, and only for arguments that fit:
      // a wrong argument is the caller's to correct either way.
      if (
        isV3Tool(name) &&
        client.userTokenKind() === 'legacy' &&
        inputIssuesOf.get(name)?.(callArgs) === undefined
      ) {
        call.errorClass = 'legacy_sign_in';
        return withErrorHandling(name, () =>
          Promise.reject(legacySignIn(name))
        );
      }

      // Destructive operations stop here until a human says yes. `stop` is
      // the result the caller gets instead of the operation being performed,
      // logged by its reason (`GATE_STOP_ERROR_CLASS`); `proceed` carries the
      // confirmation into the handler (the version the person was shown, the
      // idempotency key).
      const prepared = confirmations.get(name)?.(callArgs);
      let confirmed: ConfirmedCall | undefined;
      if (prepared) {
        // Nobody is asked to confirm what the consent refuses at the target.
        // The parsed arguments, as the gate binds them: an argument the tool
        // drops names nothing the call reaches.
        const unreachable = reachRefusal(
          'binding' in prepared ? prepared.binding : callArgs,
          required
        );
        if (unreachable) {
          call.errorClass = 'scope_denied';
          return withErrorHandling(name, () => Promise.reject(unreachable));
        }
        const gate = await requireConfirmation({
          toolName: name,
          args: callArgs,
          prepared,
          client,
          runtime: confirmationRuntime(
            server,
            extra,
            options.elicitationTimeoutMs ?? ELICITATION_TIMEOUT_MS,
            prompts
          ),
          ...(call.via ? { dispatcher: call.via } : {}),
        });
        if ('stop' in gate) {
          call.confirmation = gate.reason;
          if (gate.reason !== 'confirmation_required') {
            call.errorClass = GATE_STOP_ERROR_CLASS[gate.reason];
          }
          return gate.stop;
        }
        confirmed = gate.proceed;
      }

      return runWithRequiredScopes(required, () =>
        handler(callArgs, confirmed)
      );
    };

    // The SDK deliberately schedules protocol handlers on a later promise turn.
    // In the compiled ESM server that turn is outside the AsyncLocalStorage
    // scope surrounding transport.handleRequest(), even though the source-level
    // Jest transform happens to retain it. Re-bind from the SDK's immutable copy
    // of the original HTTP headers at the actual tool-handler boundary. Stdio
    // has no HTTP request and keeps its existing single-user context.
    const headers = extra.http?.req
      ? Object.fromEntries(extra.http.req.headers)
      : undefined;
    const onView = async () => {
      const started = performance.now();
      const observation = createToolCallObservation();
      // `clientInfo` from initialize; a stateless request has none.
      const clientInfo =
        typeof server.getClientVersion === 'function'
          ? server.getClientVersion()
          : undefined;
      const agent = clientInfo ? {} : userAgentProduct(headers?.['user-agent']);
      // What ties this call's log lines together, and to the proxy's: also
      // handed to a tool that writes an event of its own (`feedback_submit`).
      observation.correlation = {
        request_id: headers?.['x-request-id'],
        route: `/mcp${facet === DEFAULT_FACET ? '' : '/' + facet}`,
        transport: headers
          ? extra.sessionId
            ? 'session'
            : 'stateless'
          : 'stdio',
        ...(extra.sessionId ? { session: sessionLogId(extra.sessionId) } : {}),
        client_name: logSafeToken(clientInfo?.name) ?? agent.name,
        client_version: logSafeToken(clientInfo?.version) ?? agent.version,
        // The Altegio agent plugin the connection belongs to, when it names one.
        plugin: logSafeToken(headers?.['x-altegio-plugin']),
      };
      // Counts, classes and validated names only: never arguments or text. A
      // location is named only when it was read with the server's own token:
      // such a caller has no Altegio user of its own to trace the read to.
      const fields = () => {
        const operationId =
          call.tool === 'api_call_operation' &&
          callArgs &&
          typeof callArgs.operation_id === 'string' &&
          getOperation(callArgs.operation_id)
            ? callArgs.operation_id
            : undefined;
        // Who: the pseudonymous principal local state is keyed by
        // (`altegio-user-<id>` on an Altegio OAuth connection, a token hash
        // or identity hash otherwise) — never the token, never an e-mail.
        const principal = requestPrincipalKey();
        return {
          event: 'tool_call',
          ...observation.correlation,
          rpc_method: 'tools/call',
          tool: call.tool,
          ...(principal ? { principal } : {}),
          ...(call.alias ? { alias: call.alias } : {}),
          ...(call.via ? { via: call.via } : {}),
          ...(call.tool === 'unknown' &&
          !call.alias &&
          SAFE_TOOL_NAME.test(requested)
            ? { requested_tool: requested }
            : {}),
          ...(operationId ? { operation_id: operationId } : {}),
          ...(observation.pageSizeCapped ? { page_size_capped: true } : {}),
          ...(observation.renamedArguments
            ? { renamed_arguments: observation.renamedArguments }
            : {}),
          ...(observation.upstreamRetries
            ? { upstream_retries: observation.upstreamRetries }
            : {}),
          ...(observation.serverTokenLocations
            ? { location_ids: [...observation.serverTokenLocations] }
            : {}),
        };
      };
      const inputIssues = () => inputIssuesOf.get(call.tool)?.(callArgs);
      const failure = (thrown?: unknown) => {
        const classification = call.errorClass
          ? { error_class: call.errorClass }
          : classifyFailure(
              observation,
              thrown,
              () => inputIssues() !== undefined,
              () => {
                try {
                  return client.isAuthenticated?.() === false;
                } catch {
                  return false;
                }
              }
            );
        const classified = {
          ...classification,
          ...(observation.upstreamFailureDetail
            ? {
                upstream_failure: observation.upstreamFailure,
                upstream_phase: observation.upstreamFailureDetail.phase,
                upstream_method: observation.upstreamFailureDetail.method,
                upstream_route: observation.upstreamFailureDetail.route,
                upstream_requests: observation.upstreamRequests ?? 0,
                upstream_responses: observation.upstreamResponses,
              }
            : {}),
          ...(observation.cashFlowParseReason
            ? { cash_flow_parse_reason: observation.cashFlowParseReason }
            : {}),
        };
        if (classified.error_class !== 'validation') return classified;
        const issues =
          call.validation ??
          validationIssuesOf(observation, thrown, inputIssues);
        return issues && issues.length > 0
          ? { ...classified, validation_issues: issues }
          : classified;
      };
      const log = createLogger('tool-calls');
      try {
        const view = client.actsWithServerToken?.()
          ? onServerToken(replyView, client.userTokenKind() === 'oauth')
          : replyView;
        const completed = await runObservingToolCall(observation, () =>
          runOnView(view, async () => withNextStep(await execute(), call.tool))
        );
        // A gate stop other than a plain token request is an error even when
        // its result is a token: the prompt failed, and the call reports it.
        const outcome =
          call.confirmation === 'confirmation_required'
            ? 'confirmation_required'
            : call.confirmation !== undefined || completed.isError
              ? 'error'
              : 'success';
        const failed = outcome === 'error' ? failure() : undefined;
        const feedbackNudge =
          failed !== undefined &&
          invitesFeedback(call.tool, observation, failed);
        const staleListNudged =
          call.unlisted === true &&
          call.confirmation === undefined &&
          staleListQuota.admit(quotaCaller(observation.correlation.session));
        const result =
          feedbackNudge || staleListNudged
            ? {
                ...completed,
                content: [
                  ...completed.content,
                  ...(feedbackNudge
                    ? [{ type: 'text' as const, text: FEEDBACK_NUDGE }]
                    : []),
                  ...(staleListNudged
                    ? [
                        {
                          type: 'text' as const,
                          text: staleListNudge(requested),
                        },
                      ]
                    : []),
                ],
              }
            : completed;
        log.info(
          {
            ...fields(),
            outcome,
            ...(outcome === 'confirmation_required'
              ? { error_class: 'confirmation_required' }
              : {}),
            ...(failed
              ? {
                  error_type: call.confirmation
                    ? 'confirmation'
                    : 'tool_result',
                  ...failed,
                }
              : {}),
            ...(call.confirmation &&
            call.confirmation !== 'confirmation_required'
              ? { confirmation: call.confirmation }
              : {}),
            ...(feedbackNudge ? { feedback_nudge: true } : {}),
            ...(staleListNudged ? { stale_list_nudge: true } : {}),
            response_bytes: resultBytes(result),
            latency_ms: Math.round(performance.now() - started),
          },
          'Tool completed'
        );
        return result;
      } catch (error) {
        log.error(
          {
            ...fields(),
            outcome: 'error',
            error_type: error instanceof Error ? error.name : 'unknown',
            ...failure(error),
            latency_ms: Math.round(performance.now() - started),
          },
          'Tool failed'
        );
        throw error;
      }
    };
    return activity.run(extra.mcpReq.signal, () =>
      headers
        ? runWithContext(requestContextFromHeaders(headers), onView)
        : onView()
    );
  });

  return listing.tools.map((tool) => tool.name);
}
