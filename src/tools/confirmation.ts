/**
 * Human confirmation for destructive tools.
 *
 * `destructiveHint` is a hint, not a boundary: MCP forbids clients from relying
 * on tool annotations for security decisions, and on an autonomous agent with
 * no human in the loop an annotation protects nothing at all. The protocol's
 * own answer is elicitation — the server asks the operator itself, regardless
 * of how the host is configured.
 *
 * A tool opts in by declaring `confirm` on its definition (see
 * `./factory.ts`). Enforcement happens in exactly one place, the `tools/call`
 * handler in `./registry.ts`, which is the only code path with both the MCP
 * `Server` (to send `elicitation/create`) and the per-request id needed to
 * route the prompt back to the right HTTP session.
 *
 * Two paths, chosen from the capabilities the client declared at `initialize`:
 *
 * - **Host supports elicitation** — the server sends the consequence text as an
 *   `elicitation/create` form and performs the operation only on an explicit
 *   accept. A decline or a cancel stops the call, and no token is issued: that
 *   is the answer of the person (or of the host on their behalf), and a token
 *   would let the caller route around it.
 * - **Host does not** — the first call performs nothing and returns the
 *   consequence text plus a `confirmation_token`; the caller must repeat the
 *   call with that token to proceed. Without this fallback the call would
 *   simply hang on an older host. That answer is a successful result with
 *   `structuredContent.status = "confirmation_required"`, not an error:
 *   nothing failed, the call is waiting for a person, and hosts that treat an
 *   error as "retry differently" looped on it.
 *
 * A host that declares elicitation and then never answers is the third case.
 * On 2026-11-23, 30 days of logs showed 670 writes from 62 people stuck on it
 * (Claude Code and Claude Desktop cloud sessions, Cursor, Codex, claude.ai
 * connectors): the capability was declared, no prompt was shown, the request
 * timed out after the SDK's 60 s, and the call failed closed with nothing to
 * continue with. Two causes, two fixes:
 *
 * - The prompt went to the wrong stream. The SDK sends a server request with
 *   no `relatedRequestId` on the standalone GET stream, which many hosts
 *   behind the proxy never open, and the transport drops it there without an
 *   error. The registry now sends it on the tool call's own response stream,
 *   which the host is reading.
 * - Some hosts still show nothing. The gate waits at most
 *   `ELICITATION_TIMEOUT_MS`, inside the time a host gives one tool call, and
 *   then may answer with the token path instead.
 *
 * The fallback is narrow, so the prompt still reaches a person wherever the
 * host shows prompts:
 *
 * - Only an explicit answer decides. A decline or a cancel is final, with no
 *   token. A host error that is not a failure to deliver stays a refusal too:
 *   a host may report a person's rejection that way.
 * - It applies only when the prompt timed out or could not be delivered, and
 *   only on a connection where the host has never answered a prompt
 *   (`ConfirmationRuntime.hasAnswered`). A host that answered one shows them,
 *   so a later timeout means the person did not answer, which is not a yes:
 *   the call is refused as before.
 * - It authorises nothing by itself. It performs nothing; the write happens
 *   only on a second, explicit call that carries a token bound to these exact
 *   arguments, after the caller asked the person. That is the guarantee every
 *   host without elicitation already gets, and the host's own approval of that
 *   second tool call still applies.
 * - The SDK cancels the timed-out request (`notifications/cancelled`), so the
 *   host can withdraw a prompt it did show, and a late answer is ignored.
 *
 * What remains: on a connection's first prompt, a person who sees it and does
 * not answer within the timeout leaves the caller with a token. That is the
 * token path's guarantee, not the prompt's.
 *
 * The token is an HMAC over the tool name and the parsed arguments, keyed by a
 * secret minted per process, so it cannot be guessed, cannot be replayed
 * against a different target (confirming the deletion of client 5 never
 * authorises deleting client 7), and expires. It binds the input after Zod has
 * read it, with absent and `null` optionals removed (`canonicalInput`), so the
 * repeat may differ cosmetically — `"4564"` for `4564`, `null` for an omitted
 * field — and still match. Nothing is stored server-side: `tools/list` stays
 * static and no state is scoped to a session (ADR-001 D7).
 *
 * Being stateless, the token is not single-use: it authorises these exact
 * arguments, as often as they are sent, until it expires. Replay protection is
 * the tool's job, as a precondition on the state the person approved — the
 * V1/V2 stand-in for V3's `If-Match` and `Idempotency-Key`:
 *
 * - money and stock writes carry their own guard (the amount due or balance
 *   the caller read, the current quantity of a line, an identical record made
 *   minutes ago);
 * - a read-modify-write tool returns a `version` with its confirmation detail
 *   (`ConfirmationDetail`): a hash of the state the person was shown. The
 *   token carries it, and the handler refuses when the state has moved since;
 * - every confirmed call carries an `idempotency_key` (`ConfirmedCall`) that
 *   is the same for every repeat of one token, for a V3 adapter to send as
 *   `Idempotency-Key`.
 */
import {
  createHash,
  createHmac,
  randomBytes,
  randomUUID,
  timingSafeEqual,
} from 'node:crypto';
import type { AltegioClient } from '../providers/altegio-client.js';
import type { ApiFailure } from '../api/failure.js';
import { failureOf } from '../utils/errors.js';
import {
  failureText,
  guidanceOf,
  sanitizeUntrusted,
  type NextStep,
  type ToolResult,
} from './tool-result.js';
import { callToolInstruction } from './serving-view.js';
import { canonicalInput } from './input-normalization.js';

/** The argument every confirmable tool accepts, on every host (ADR-001 D7). */
export const CONFIRMATION_TOKEN_ARG = 'confirmation_token';

/** JSON Schema fragment injected into every confirmable tool's `inputSchema`. */
export const CONFIRMATION_TOKEN_SCHEMA = {
  type: 'string',
  description: 'From confirmation_required, after the user agreed.',
} as const;

const TOKEN_TTL_MS = 10 * 60 * 1000;

/**
 * How long the gate waits for the host to answer a confirmation prompt before
 * it falls back to the token path. Hosts give one tool call about 60 s, and
 * the SDK's default request timeout is the same 60 s, so an unanswered prompt
 * outlasted the call and its fallback reached nobody. Half of that leaves time
 * for the target and detail reads before the prompt and the write after an
 * accept.
 */
export const ELICITATION_TIMEOUT_MS = 30 * 1000;

/** Per-process key. Restarting the server invalidates every outstanding token. */
const TOKEN_SECRET = randomBytes(32);

// ========== declaration ==========

/**
 * How one tool describes what the operator is about to approve.
 *
 * `target` must name the concrete object from the arguments alone so the gate
 * never depends on a network read; `resolve` is the optional API lookup that
 * upgrades `123` to `Ivan Petrov (Stylist), id 123`.
 */
export interface ConfirmationSpec<TInput> {
  /** Imperative action title, e.g. `Delete team member`. */
  readonly action: string;
  /** Names the target from the arguments alone. Never reads the API. */
  readonly target: (input: TInput) => string;
  /**
   * Optional API read that replaces `target` with a human-readable name.
   * Resolving a label must never decide whether the gate runs, so a rejection
   * or an `undefined` result silently keeps the argument-derived `target`.
   */
  readonly resolve?: (
    input: TInput,
    client: AltegioClient
  ) => Promise<string | undefined>;
  /** What the operation destroys and what survives it. */
  readonly consequence: string | ((input: TInput) => string);
  /**
   * Optional API read that spells out exactly what changes — the lines a
   * document holds, the before/after of a list the call replaces — under the
   * consequence. It is read back from the API, so every line is cleaned
   * like a resolved label. A failure leaves it out, with one exception: a
   * `ConfirmationRefusal` says the call would be refused anyway, and the gate
   * then answers that refusal instead of asking a person to approve it.
   * A read-modify-write tool returns a `ConfirmationDetail` with the version
   * of what it shows.
   */
  readonly detail?: (
    input: TInput,
    client: AltegioClient
  ) => Promise<string | ConfirmationDetail | undefined>;
}

/** A confirmation detail bound to the state it was computed from. */
export interface ConfirmationDetail {
  readonly text: string;
  /**
   * `stateVersion` of exactly what `text` shows. It comes back to the handler
   * as `ConfirmedCall.version`, and the handler refuses when the state it
   * re-reads has another version: the person approved something else.
   */
  readonly version: string;
}

/** What a confirmed call carries into its handler. */
export interface ConfirmedCall {
  /**
   * The `ConfirmationDetail.version` the person was shown; absent when the
   * tool binds none or its detail could not be read.
   */
  readonly version?: string;
  /**
   * The same for every repeat of one confirmed call (one token), different
   * for a new confirmation. Ports take it as `idempotency_key`; a V3 adapter
   * sends it as `Idempotency-Key`, the V1/V2 adapters ignore it.
   */
  readonly idempotency_key: string;
}

/**
 * Why the gate stopped a call, for the `tool_call` log. The first three answer
 * with a confirmation token; the rest are `isError` refusals.
 */
export type GateStop =
  /** The host has no form elicitation: a token, as designed. */
  | 'confirmation_required'
  /** A host that never answered a prompt did not answer this one in time. */
  | 'elicitation_timeout'
  /** A host that never answered a prompt could not be sent this one. */
  | 'elicitation_undeliverable'
  /** A host that answered prompts before left this one unanswered: refused. */
  | 'elicitation_unanswered'
  /** The host answered the prompt with an error: refused. */
  | 'elicitation_failed'
  | 'declined'
  | 'cancelled'
  /** The supplied token does not verify for this call. */
  | 'invalid_token'
  /** The detail read said the call cannot succeed (`ConfirmationRefusal`). */
  | 'refused';

/** The gate's answer: run the handler with this confirmation, or stop here. */
export type GateOutcome =
  | { readonly proceed: ConfirmedCall }
  | { readonly stop: ToolResult; readonly reason: GateStop };

/**
 * Thrown by `ConfirmationSpec.detail` when the call cannot succeed (a
 * duplicate, an unknown id, an impossible change), so nobody is asked to
 * approve it. Nothing is performed either way; the message is the refusal.
 */
export class ConfirmationRefusal extends Error {
  /** `options.cause`: the error the refusal restates, with Altegio's answer. */
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'ConfirmationRefusal';
  }
}

/** A `ConfirmationSpec` bound to one set of arguments, with the generic erased. */
export interface PreparedConfirmation {
  readonly action: string;
  readonly target: string;
  readonly consequence: string;
  readonly resolve?: (client: AltegioClient) => Promise<string | undefined>;
  readonly detail?: (
    client: AltegioClient
  ) => Promise<string | ConfirmationDetail | undefined>;
  /**
   * What the token binds: the parsed input in canonical form. Absent only for
   * a hand-built preparation, which then binds the raw arguments.
   */
  readonly binding?: unknown;
}

/**
 * Bind a spec to raw tool arguments, erasing the input generic so specs for
 * different tools can share one registry. `parse` returns `undefined` for
 * arguments the tool would reject anyway; the gate then steps aside and lets
 * the handler produce its usual validation error, because invalid arguments
 * cannot destroy anything.
 */
export function prepareConfirmation<TInput>(
  spec: ConfirmationSpec<TInput>,
  parse: (args: unknown) => TInput | undefined
): (args: unknown) => PreparedConfirmation | undefined {
  return (args: unknown) => {
    const input = parse(args);
    if (input === undefined) return undefined;
    return {
      binding: canonicalInput(input),
      action: spec.action,
      target: spec.target(input),
      consequence:
        typeof spec.consequence === 'function'
          ? spec.consequence(input)
          : spec.consequence,
      ...(spec.resolve
        ? { resolve: (client: AltegioClient) => spec.resolve!(input, client) }
        : {}),
      ...(spec.detail
        ? { detail: (client: AltegioClient) => spec.detail!(input, client) }
        : {}),
    };
  };
}

// ========== token ==========

/**
 * Stable serialisation of the call the token authorises: the tool name plus
 * every argument except the token itself, with object keys sorted so that an
 * equivalent second call produces an identical string.
 */
function canonicalCall(toolName: string, args: unknown): string {
  const stable = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(stable);
    if (value && typeof value === 'object') {
      return Object.fromEntries(
        Object.entries(value as Record<string, unknown>)
          .filter(([key]) => key !== CONFIRMATION_TOKEN_ARG)
          .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
          .map(([key, entry]) => [key, stable(entry)])
      );
    }
    return value;
  };
  return `${toolName}\n${JSON.stringify(stable(args ?? {}))}`;
}

function sign(
  expiresAt: number,
  version: string | undefined,
  toolName: string,
  args: unknown
): string {
  return createHmac('sha256', TOKEN_SECRET)
    .update(`${expiresAt}\n${version ?? ''}\n${canonicalCall(toolName, args)}`)
    .digest('base64url');
}

/** A version is carried inside the token, between dots: no dot of its own. */
const VERSION_SHAPE = /^[A-Za-z0-9_-]{1,64}$/;

/**
 * Mint a token that authorises exactly this tool with exactly these arguments,
 * and, when given, the `version` of the state the person was shown.
 */
export function mintConfirmationToken(
  toolName: string,
  args: unknown,
  now: number = Date.now(),
  version?: string
): string {
  if (version !== undefined && !VERSION_SHAPE.test(version)) {
    throw new Error('A confirmation version must be a stateVersion() value.');
  }
  const expiresAt = now + TOKEN_TTL_MS;
  const signature = sign(expiresAt, version, toolName, args);
  return version === undefined
    ? `${expiresAt}.${signature}`
    : `${expiresAt}.${version}.${signature}`;
}

/** What a token that verifies says: when it expires, and the version it binds. */
export interface VerifiedToken {
  readonly expiresAt: number;
  readonly version?: string;
}

/**
 * The expiry and version of an unexpired token this process minted for this
 * exact call, or `undefined`.
 */
export function readConfirmationToken(
  token: unknown,
  toolName: string,
  args: unknown,
  now: number = Date.now()
): VerifiedToken | undefined {
  if (typeof token !== 'string') return undefined;
  const parts = token.split('.');
  if (parts.length !== 2 && parts.length !== 3) return undefined;
  const [expiry, ...rest] = parts;
  const signature = rest.pop()!;
  const version = rest[0];
  if (version !== undefined && !VERSION_SHAPE.test(version)) return undefined;

  const expiresAt = Number(expiry);
  if (!expiry || !Number.isFinite(expiresAt) || expiresAt <= now) {
    return undefined;
  }

  const provided = Buffer.from(signature, 'utf8');
  const expected = Buffer.from(
    sign(expiresAt, version, toolName, args),
    'utf8'
  );
  if (
    provided.length !== expected.length ||
    !timingSafeEqual(provided, expected)
  ) {
    return undefined;
  }
  return version === undefined ? { expiresAt } : { expiresAt, version };
}

/** True only for an unexpired token this process minted for this exact call. */
export function verifyConfirmationToken(
  token: unknown,
  toolName: string,
  args: unknown,
  now: number = Date.now()
): boolean {
  return readConfirmationToken(token, toolName, args, now) !== undefined;
}

/**
 * A short, stable hash of a state, for `ConfirmationDetail.version`: the same
 * value for the same content whatever the key order.
 */
export function stateVersion(state: unknown): string {
  return createHash('sha256')
    .update(canonicalCall('', state))
    .digest('base64url')
    .slice(0, 22);
}

/**
 * The idempotency key of a token-confirmed call: a hash of the tool name, the
 * canonical arguments and the token's expiry, so every repeat of one token
 * carries the same key and a new confirmation a new one. It names no secret,
 * so it outlives a restart. Shaped as a UUID, which V3 recommends.
 */
export function confirmationIdempotencyKey(
  toolName: string,
  args: unknown,
  expiresAt: number
): string {
  const hex = createHash('sha256')
    .update(`${expiresAt}\n${canonicalCall(toolName, args)}`)
    .digest('hex');
  // Version 8 (custom) and the RFC 9562 variant, so it parses as a UUID.
  const variant = ((parseInt(hex[16]!, 16) & 0x3) | 0x8).toString(16);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

// ========== the gate ==========

/** What the host answered, normalised across transports. */
export type ConfirmationAnswer = 'accept' | 'decline' | 'cancel';

/**
 * The transport half of the gate, supplied per call by the registry because
 * `relatedRequestId` differs for every request.
 */
export interface ConfirmationRuntime {
  /** Did the client declare form elicitation at `initialize`? */
  readonly supportsElicitation: () => boolean;
  /**
   * Ask the operator, waiting at most `ELICITATION_TIMEOUT_MS`. Rejects with
   * `ElicitationTimeout` when the host did not answer in time, and with
   * `ElicitationUndeliverable` when the prompt could not be sent at all. Any
   * other rejection is a host error, which the gate treats as a refusal.
   */
  readonly elicit: (message: string) => Promise<ConfirmationAnswer>;
  /**
   * Has the host answered a prompt on this connection before (accept,
   * decline or cancel)? Then it shows prompts, and the gate does not fall
   * back to the token when one goes unanswered.
   */
  readonly hasAnswered: () => boolean;
}

/** What `ConfirmationRuntime.elicit` rejects with when the host never answered. */
export class ElicitationTimeout extends Error {
  readonly timeoutMs: number;

  constructor(timeoutMs: number) {
    super(`The host did not answer within ${timeoutMs} ms`);
    this.name = 'ElicitationTimeout';
    this.timeoutMs = timeoutMs;
  }
}

/**
 * What `ConfirmationRuntime.elicit` rejects with when the prompt could not be
 * sent: no connection to send it on, or a host that has no handler for it.
 */
export class ElicitationUndeliverable extends Error {
  constructor(reason: string) {
    super(reason);
    this.name = 'ElicitationUndeliverable';
  }
}

/**
 * A refusal — declined, dismissed, invalid token, a call that cannot succeed —
 * is an `isError` result: the tool did not do what it was asked to do and
 * there is no token to continue with, so a model has no room to read
 * "cancelled" as "deleted". A confirmation request is not a refusal (see
 * `requireConfirmation`).
 */
function refusal(
  message: string,
  next_step: NextStep = null,
  failure?: ApiFailure
): ToolResult {
  return {
    content: [{ type: 'text' as const, text: message }],
    structuredContent: { next_step, ...(failure ? { error: failure } : {}) },
    isError: true,
  };
}

/** `Delete team member — Ivan Petrov, id 123, at location 4564.` */
function subjectLine(prepared: PreparedConfirmation, target: string): string {
  return `${prepared.action} — ${target}.`;
}

/**
 * Run the gate for one call.
 *
 * Answers `proceed` with what the handler needs to know about the
 * confirmation, or `stop` with the `ToolResult` to return to the caller
 * instead of performing the operation.
 */
export async function requireConfirmation(options: {
  readonly toolName: string;
  readonly args: unknown;
  readonly prepared: PreparedConfirmation;
  readonly client: AltegioClient;
  readonly runtime: ConfirmationRuntime;
  /**
   * The dispatcher the call came through (`tools_call_write` or
   * `tools_call_destructive`), so the token path says how to repeat it: the
   * same dispatcher, the token inside `arguments`.
   */
  readonly dispatcher?: string;
}): Promise<GateOutcome> {
  const { toolName, args, prepared, client, runtime, dispatcher } = options;
  const repeat = dispatcher
    ? `call ${dispatcher} again with tool "${toolName}" and the same arguments, adding ${CONFIRMATION_TOKEN_ARG}`
    : `call ${toolName} again with the same arguments plus ${CONFIRMATION_TOKEN_ARG}`;

  const supplied =
    args && typeof args === 'object'
      ? (args as Record<string, unknown>)[CONFIRMATION_TOKEN_ARG]
      : undefined;

  // What the token binds: the canonical parsed input, or the raw arguments
  // for a preparation that did not supply one.
  const bound = 'binding' in prepared ? prepared.binding : args;

  // Already confirmed, for these arguments, within the last 10 minutes. The
  // token is not spent by this: a repeat with it proceeds again, and the
  // tool's own guard (or the version) decides whether that repeat may write.
  const verified = readConfirmationToken(supplied, toolName, bound);
  if (verified) {
    return {
      proceed: {
        ...(verified.version !== undefined
          ? { version: verified.version }
          : {}),
        idempotency_key: confirmationIdempotencyKey(
          toolName,
          bound,
          verified.expiresAt
        ),
      },
    };
  }

  // A token that does not verify is never silently ignored: it is a stale or
  // altered one, and proceeding would defeat the argument binding.
  if (supplied !== undefined) {
    return {
      stop: refusal(
        `Nothing was changed: the ${CONFIRMATION_TOKEN_ARG} for ${toolName} is not valid for these arguments. A token is bound to the call it was issued for (same target and options) and expires after 10 minutes. Repeat the call without a token to get a new one.`,
        callToolInstruction(
          toolName,
          'with the intended arguments and omit confirmation_token to obtain a new token'
        )
      ),
      reason: 'invalid_token',
    };
  }

  const target = await resolveTarget(prepared, client);
  const headline = subjectLine(prepared, target);
  let detail: { text: string; version?: string } | undefined;
  try {
    detail = await resolveDetail(prepared, client);
  } catch (error) {
    if (!(error instanceof ConfirmationRefusal)) throw error;
    const guidance = guidanceOf(error.message);
    const failure = failureOf(error);
    return {
      stop: refusal(
        failure
          ? failureText(`Nothing was changed: ${guidance}`, failure)
          : `Nothing was changed: ${error.message}`,
        guidance,
        failure
      ),
      reason: 'refused',
    };
  }
  const consequence = detail
    ? `${prepared.consequence}\n\n${detail.text}`
    : prepared.consequence;
  const version = detail?.version;
  const tokenAnswer = (note?: string): ToolResult =>
    confirmationRequest({
      toolName,
      bound,
      version,
      headline,
      consequence,
      repeat,
      note,
    });

  if (runtime.supportsElicitation()) {
    let answer: ConfirmationAnswer;
    try {
      answer = await runtime.elicit(`${headline}\n\n${consequence}`);
    } catch (error) {
      const reason =
        sanitizeUntrusted(
          error instanceof Error ? error.message : String(error),
          { maxChars: 200 }
        ) ?? 'no reason given';
      const timedOut = error instanceof ElicitationTimeout;
      // A host error other than a failure to deliver: fail closed, since a
      // host may report a person's rejection that way.
      if (!timedOut && !(error instanceof ElicitationUndeliverable)) {
        return {
          stop: refusal(
            `Nothing was changed: ${toolName} could not obtain confirmation from the host (${reason}). ${headline}`
          ),
          reason: 'elicitation_failed',
        };
      }
      const seconds = timedOut
        ? Math.max(1, Math.round(error.timeoutMs / 1000))
        : 0;
      // This host shows prompts, so nobody answering is not a yes.
      if (runtime.hasAnswered()) {
        return {
          stop: refusal(
            `Nothing was changed: the confirmation prompt for ${toolName} was not answered (${timedOut ? `no answer within ${seconds} seconds` : reason}). ${headline} Ask the user to confirm, then repeat the call.`,
            `Ask the user to confirm before retrying. ${callToolInstruction(toolName, 'with the same arguments')}`
          ),
          reason: 'elicitation_unanswered',
        };
      }
      // A host that never answered a prompt here declared elicitation and
      // shows none: fall back to the token path a host without elicitation
      // gets, which performs nothing and needs a second call after asking the
      // person (see the module comment). Failing closed left those people
      // with no way to make the change at all.
      return timedOut
        ? {
            stop: tokenAnswer(
              `The host did not answer the confirmation prompt within ${seconds} seconds; it may not show prompts here. Ask the person in the conversation instead.`
            ),
            reason: 'elicitation_timeout',
          }
        : {
            stop: tokenAnswer(
              `The host could not be sent the confirmation prompt (${reason}). Ask the person in the conversation instead.`
            ),
            reason: 'elicitation_undeliverable',
          };
    }

    // Each accept is a new approval, so a new key: there is no token to
    // repeat on this path.
    if (answer === 'accept') {
      return {
        proceed: {
          ...(version !== undefined ? { version } : {}),
          idempotency_key: randomUUID(),
        },
      };
    }
    // An explicit answer is final: no token that could route around it.
    return answer === 'decline'
      ? {
          stop: refusal(
            `Confirmation declined — nothing was changed. ${headline}`
          ),
          reason: 'declined',
        }
      : {
          stop: refusal(
            `Confirmation dismissed by the host — nothing was changed. ${headline} Ask the user to confirm before retrying.`,
            `Ask the user to confirm before retrying. ${callToolInstruction(toolName, 'with the same arguments')}`
          ),
          reason: 'cancelled',
        };
  }

  // No elicitation on this host: hand back the consequences and a token, and
  // perform nothing until the caller repeats the call with it. This is a
  // successful answer, not a failure: the call is waiting for a person.
  return { stop: tokenAnswer(), reason: 'confirmation_required' };
}

/**
 * The token path's answer: the consequences and a token bound to this call,
 * with nothing performed. `note` says why a host that declared elicitation
 * gets it.
 */
function confirmationRequest(options: {
  readonly toolName: string;
  readonly bound: unknown;
  readonly version: string | undefined;
  readonly headline: string;
  readonly consequence: string;
  readonly repeat: string;
  readonly note?: string;
}): ToolResult {
  const { toolName, bound, version, headline, consequence, repeat, note } =
    options;
  const now = Date.now();
  const token = mintConfirmationToken(toolName, bound, now, version);
  const expiresAt = new Date(now + TOKEN_TTL_MS).toISOString();
  return {
    content: [
      {
        type: 'text' as const,
        text: [
          `Confirmation required — nothing was changed.`,
          ...(note ? [note] : []),
          ``,
          headline,
          consequence,
          ``,
          `Show this to the person you act for. Only if they agree, ${repeat}="${token}" (valid for these arguments until ${expiresAt}). Do not retry without asking, and do not repeat a call that went through.`,
        ].join('\n'),
      },
    ],
    structuredContent: {
      status: 'confirmation_required',
      changed: false,
      tool: toolName,
      summary: `${headline} ${consequence}`,
      [CONFIRMATION_TOKEN_ARG]: token,
      expires_at: expiresAt,
      next_step: `Ask the user. Only if they agree, ${repeat}.`,
    },
  };
}

/** Lines of a detail block: cleaned one by one, capped in count and width. */
const DETAIL_MAX_LINES = 40;
const DETAIL_LINE_MAX_CHARS = 240;

/**
 * The optional detail under the consequence. Like a resolved label it is read
 * back from the API and holds names other people typed, so each line is
 * cleaned in place (`sanitizeUntrusted`) and the block is capped. Only a
 * `ConfirmationRefusal` escapes; any other failure leaves the detail out,
 * because a lookup failure must not decide whether the operator is asked.
 */
async function resolveDetail(
  prepared: PreparedConfirmation,
  client: AltegioClient
): Promise<{ text: string; version?: string } | undefined> {
  if (!prepared.detail) return undefined;
  let raw: string | ConfirmationDetail | undefined;
  try {
    raw = await prepared.detail(client);
  } catch (error) {
    if (error instanceof ConfirmationRefusal) throw error;
    return undefined;
  }
  const text = typeof raw === 'string' ? raw : raw?.text;
  if (!text) return undefined;
  const lines = text
    .split('\n')
    .map((line) => sanitizeUntrusted(line, { maxChars: DETAIL_LINE_MAX_CHARS }))
    .filter((line): line is string => line !== null);
  if (lines.length === 0) return undefined;
  const kept = lines.slice(0, DETAIL_MAX_LINES);
  if (lines.length > kept.length) {
    kept.push(`… and ${lines.length - kept.length} more line(s).`);
  }
  return typeof raw === 'string'
    ? { text: kept.join('\n') }
    : { text: kept.join('\n'), version: raw!.version };
}

async function resolveTarget(
  prepared: PreparedConfirmation,
  client: AltegioClient
): Promise<string> {
  if (!prepared.resolve) return prepared.target;
  try {
    const resolved = await prepared.resolve(client);
    // `target` is built from the arguments alone, but a resolved label is a
    // name read back from the API — a client, a team member, a booking form,
    // named by someone outside this server. It cannot go in a fenced block:
    // the point of the headline is that it reads as one sentence, to a person.
    // So it is cleaned in place instead, which is the whole job of
    // `sanitizeUntrusted`: crude turn markup and invisible characters out, one
    // line, capped. The gate itself never depends on this value.
    const safe = sanitizeUntrusted(resolved, { maxChars: 200 });
    return safe ?? prepared.target;
  } catch {
    // A lookup failure must not decide whether the operator is asked.
    return prepared.target;
  }
}
