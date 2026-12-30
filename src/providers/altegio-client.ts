import type {
  AltegioConfig,
  AltegioCredentials,
  AltegioLoginResponse,
  AltegioApiResponse,
  AltegioCompany,
  AltegioBooking,
  AltegioStaff,
  AltegioService,
  AltegioServiceCategory,
  AltegioCurrentUser,
  AltegioPosition,
  AltegioAppointmentTag,
  AltegioScheduleEntry,
  AltegioBookingParams,
  AltegioCompaniesParams,
  AltegioListParams,
  AppointmentSettings,
  OnlineBookingSettings,
  BookingForm,
  AltegioResource,
} from '../types/altegio.types.js';
import { isLocationMetadataRead } from './location-read-policy.js';
import { CredentialManager } from './credential-manager.js';
import { prepareClientFile } from './client-file-upload.js';
import {
  AuthenticationError,
  AltegioApiError,
  failureOf,
  noteBrokenAnswer,
} from '../utils/errors.js';
import {
  failureFromBody,
  failureOfResponse,
  failureText,
  retryAfterSeconds,
  withFailure,
  withholdCredential,
  type ApiFailure,
} from '../api/failure.js';
import {
  legacySignIn,
  notSignedIn,
  rateLimitedMessage,
  sessionExpired,
  webReportRefused,
} from '../api/http-failure.js';
import {
  isTimeout,
  noteUnexpectedError,
  upstreamFailureRecorder,
  writeRecorder,
  noteServerTokenLocation,
  noteUpstreamRequest,
  noteUpstreamResponse,
  noteUpstreamRetry,
  type UpstreamPhase,
} from '../utils/tool-call-observation.js';
import {
  V2_PATH_PREFIX,
  v2Path,
  type AltegioTransport,
} from '../api/altegio-http.js';
import {
  UpstreamBudget,
  UpstreamRateGate,
  UpstreamRateLimitedError,
  fetchWithDeadline,
} from '../utils/upstream-budget.js';
import { hexColor } from '../utils/color.js';
import {
  assertChainAllowed,
  assertCompanyAllowed,
  getRequestCompanyIds,
  getRequestGrants,
  getRunningOperation,
  getRequestIdentity,
  getRequestPartnerToken,
  getRequestUserToken,
  hasDeclaredLocations,
  identityKey,
  isChainAllowed,
  isCompanyAllowed,
  type RequestIdentity,
} from '../request-context.js';
import { isOauthAccessToken, oauthGrantsCache } from '../auth/oauth-access.js';

/**
 * The company (location) ID an Altegio request path targets, if any.
 *
 * Curated location-scoped methods supported by this client carry the
 * company/location ID as the first purely-numeric path segment:
 * `/locations/{id}/appointments`, `/locations/{id}/team_members/{staffId}`,
 * `/services/{id}`, `/client/{id}/{clientId}`, the legacy
 * `/company/{id}/analytics/…` of an undocumented stub, even the v2
 * `/../v2/locations/{id}/clients/{cid}/…` bridge. Company-less curated paths
 * such as `/locations` and `/auth` carry no numeric segment and return
 * `undefined`.
 *
 * The universal executor does not rely on this heuristic: its catalog metadata
 * supplies the explicit company override, including routes whose first numeric
 * segment is an entity id. The query string is dropped first so a numeric query
 * value (e.g. `page=2`) is never mistaken for the id.
 */
/**
 * Pause before repeating a read that got no response. The audited failures
 * were dropped connections answered within 0.5–2 s (about 35 a day, 6% of
 * failed calls in October 2026); a new connection a moment later succeeds.
 */
export const NETWORK_RETRY_DELAY_MS = 150;

/**
 * Wait before repeating a read the API refused with HTTP 429. V1 and V2 limit
 * requests per second; without a `Retry-After` the next second is enough.
 * A longer `Retry-After` is not waited out: the call fails and says how long.
 */
export const RATE_LIMIT_DEFAULT_WAIT_MS = 1_000;
export const RATE_LIMIT_MAX_WAIT_MS = 5_000;

/** Methods whose repeat cannot apply a change twice. */
const IDEMPOTENT_METHODS = new Set(['GET', 'HEAD']);

const LOGIN_PATH = '/auth';

export { retryAfterSeconds };

/** How long to wait before repeating a rate-limited read; none when too long. */
function rateLimitWaitMs(headers: Headers | undefined): number | undefined {
  const seconds = retryAfterSeconds(headers);
  if (seconds === undefined) return RATE_LIMIT_DEFAULT_WAIT_MS;
  const ms = seconds * 1000;
  return ms <= RATE_LIMIT_MAX_WAIT_MS ? Math.max(ms, 100) : undefined;
}

function companyIdFromPath(endpoint: string): number | undefined {
  const path = endpoint.split('?')[0] ?? endpoint;
  for (const segment of path.split('/')) {
    if (/^\d+$/.test(segment)) {
      const id = Number(segment);
      if (Number.isInteger(id) && id > 0) return id;
    }
  }
  return undefined;
}

/**
 * The chain a `/chains/{id}/…` path targets. Chains and locations are
 * separate grants (RFC decision 13), so a chain id must never be compared
 * against the location set the first-number heuristic above feeds.
 */
function chainIdFromPath(endpoint: string): number | undefined {
  const match = /^\/chains\/(\d+)(?:[/?]|$)/.exec(endpoint);
  if (!match) return undefined;
  const id = Number(match[1]);
  return Number.isInteger(id) && id > 0 ? id : undefined;
}

/** A query parameter that names a location, or a chain, in any spelling. */
const LOCATION_NAME =
  /(?:location|company|salon)s?[\W_]?ids?\b|(?:location|salon)s?\b|compan(?:y|ies)\b/i;
const CHAIN_NAME = /(?:chain|group)s?[\W_]?ids?\b|chains?\b/i;

/**
 * Hold a request to the address it was checked for, for every caller: a value
 * in the path stays one segment. `fetch` resolves `..`, and a server on the way
 * may read an encoded slash as a slash. Only our own v2 prefix starts with `..`.
 */
function assertPlainPath(path: string): void {
  const own = path.startsWith(`${V2_PATH_PREFIX}/`)
    ? path.slice(V2_PATH_PREFIX.length)
    : path;
  if (/\\|%2f|%5c|\/(?:\.|%2e){1,2}(?:\/|$)/i.test(own)) {
    throw new AltegioApiError(
      'An id, date or phone in this call contains a slash or is only dots, so it was not sent. Pass the plain value.',
      400
    );
  }
}

/**
 * The query names no location and no chain beyond the request: with declared
 * locations only those and no chain, on an Altegio access token only what its
 * consent covers. The path is held to the same rule by the caller of this
 * function, and a chain in it decides alone: a location in the query only
 * narrows what that chain returns.
 */
function assertQueryInScope(query: string, chainLevel: boolean): void {
  for (const [name, value] of new URLSearchParams(query)) {
    const ids = value
      .split(',')
      .map((id) => (/^\d+$/.test(id.trim()) ? Number(id) : NaN));
    if (CHAIN_NAME.test(name)) {
      if (ids.every(isChainAllowed)) continue;
      throw new AltegioApiError(
        hasDeclaredLocations()
          ? `This request is confined to its locations by X-Altegio-Company-Id, and a chain reaches beyond them. Leave out \`${name}\`.`
          : `This connection's Altegio consent does not include the chain in \`${name}\`. Leave it out, or reconnect with access to that chain.`,
        403
      );
    }
    if (LOCATION_NAME.test(name) && !chainLevel) {
      ids.forEach(assertCompanyAllowed);
    }
  }
}

/**
 * Confine a request to the caller's declared company scope, if any. Every
 * upstream call of every API version passes here — curated tools, the
 * analytics/clients ports, and the executor — so an out-of-scope company is
 * rejected regardless of which tool asked (a no-op when no scope was declared).
 */
function assertInScope(
  endpoint: string,
  scopedCompanyOverride?: number | null
): void {
  const queryAt = endpoint.indexOf('?');
  assertPlainPath(queryAt < 0 ? endpoint : endpoint.slice(0, queryAt));
  const targetChain = chainIdFromPath(endpoint);
  if (queryAt >= 0) {
    assertQueryInScope(endpoint.slice(queryAt), targetChain !== undefined);
  }
  const targetCompany =
    scopedCompanyOverride === undefined
      ? targetChain === undefined
        ? companyIdFromPath(endpoint)
        : undefined
      : (scopedCompanyOverride ?? undefined);
  if (targetChain !== undefined) {
    assertChainAllowed(targetChain);
  }
  if (targetCompany !== undefined) {
    assertCompanyAllowed(targetCompany);
  }
}

/**
 * One window for everything sent with the server's own user token. Every
 * session and every stateless request has a client, and so a window, of its
 * own: one caller could send without a limit.
 */
let serverTokenGate: Pick<UpstreamRateGate, 'admit'> | undefined;

/** A location or a chain, named in a query: by a parameter, or inside a value. */
const SERVER_TOKEN_NAME = /location|compan(?:y|ies)|salon|chain|group[\W_]?id/i;
const SERVER_TOKEN_VALUE =
  /(?:location|compan(?:y|ies)|salon|chain|group)s?[\W_]?ids?\b/i;

/**
 * What may leave with the server's own user token. Altegio answers for every
 * location its user can open, not only for those the caller asked about. So
 * only a read goes out, only to an address whose path names one of the
 * locations the request declared, and without a query that names a location or
 * a chain. The URL is checked as `fetch` sends it, with `..` resolved. An
 * encoded slash is refused: a server on the way could read it as a path.
 *
 * A caller with a list of operations sends nothing but those, whichever tool
 * asks: a tool that is not `api_call_operation` runs no operation.
 *
 * @param operations  the operations the caller may run; `undefined` for all.
 * @param unnamed  the location the caller gave apart from the address, which
 *                 then names something else first (`AltegioHttp.request`).
 * @returns the location the request reads.
 */
function assertServerTokenRead(
  url: string,
  operations: ReadonlySet<string> | undefined,
  method = 'GET',
  unnamed?: number | null
): number {
  if (!IDEMPOTENT_METHODS.has(method.toUpperCase())) {
    throw new AltegioApiError(
      `This connection acts as the server's own Altegio user and only reads: ${method} was not sent.`,
      403
    );
  }
  const { pathname, searchParams } = new URL(url);
  const location = companyIdFromPath(pathname);
  if (
    unnamed !== undefined ||
    location === undefined ||
    !getRequestCompanyIds()?.has(location) ||
    /%2f|%5c/i.test(pathname) ||
    [...searchParams].some(
      ([name, value]) =>
        SERVER_TOKEN_NAME.test(name) || SERVER_TOKEN_VALUE.test(value)
    )
  ) {
    throw new AltegioApiError(
      "This connection acts as the server's own Altegio user, so it reads only the locations named in the X-Altegio-Company-Id header, one location per call. This call is not such a read and was not sent.",
      403
    );
  }
  const operation = getRunningOperation();
  if (operations && (!operation || !operations.has(operation))) {
    const allowed = [...operations].join(', ') || 'none';
    throw new AltegioApiError(
      `This connection acts as the server's own Altegio user and runs only the api_call_operation reads its operator listed: ${allowed}. This call is not one of them and was not sent.`,
      403
    );
  }
  return location;
}

/** The JSON of an error answer. A proxy's page is not Altegio's: undefined. */
async function errorBody(response: Response): Promise<unknown> {
  try {
    return (await response.json()) as unknown;
  } catch {
    return undefined;
  }
}

/**
 * The JSON of a 2xx answer. An empty body or a page is named as such instead
 * of as a parser error; a body that broke off keeps its transport error.
 */
async function successBody(
  response: Response,
  context: string
): Promise<unknown> {
  try {
    return (await response.json()) as unknown;
  } catch (error) {
    if ((error as Error | undefined)?.name !== 'SyntaxError') throw error;
    noteUnexpectedError();
    throw unexpectedResponse(response, context, undefined);
  }
}

/**
 * A 2xx response whose envelope says the call did not succeed, or lacks what
 * it was asked for. The sentence is ours; the API's own message is quoted
 * after it as third-party text.
 */
function unexpectedResponse(
  response: Response,
  context: string,
  body: unknown
): AltegioApiError {
  const failure = failureOfResponse(response, body);
  return withFailure(
    new AltegioApiError(
      failureText(`Unexpected response for ${context}.`, failure),
      response.status,
      body
    ),
    failure
  );
}

/**
 * A V2 `position` resource → the position the tools speak. Wire-only fields
 * (`chain_id`, `salon_ids`, `services_binding_type`, …) stop here.
 */
function positionFromJsonApi(resource: unknown): AltegioPosition | null {
  if (!resource || typeof resource !== 'object') return null;
  const { id, attributes } = resource as {
    id?: unknown;
    attributes?: { title?: unknown; description?: unknown };
  };
  const numericId = Number(id);
  if (!Number.isInteger(numericId) || numericId <= 0) return null;
  const title = typeof attributes?.title === 'string' ? attributes.title : '';
  const description =
    typeof attributes?.description === 'string' && attributes.description
      ? attributes.description
      : null;
  return { id: numericId, title, description };
}

/**
 * A V2 `tag` resource → an appointment tag. Deleted tags and the wire-only
 * fields (`salon_id`, `entity`, `entity_slug`, `font_color`, …) stop here.
 */
function appointmentTagFromJsonApi(
  resource: unknown
): AltegioAppointmentTag | null {
  if (!resource || typeof resource !== 'object') return null;
  const { id, attributes } = resource as {
    id?: unknown;
    attributes?: {
      title?: unknown;
      color?: unknown;
      is_deleted?: unknown;
      deleted?: unknown;
    };
  };
  const numericId = Number(id);
  if (!Number.isInteger(numericId) || numericId <= 0) return null;
  if (attributes?.is_deleted === true || Number(attributes?.deleted) === 1) {
    return null;
  }
  return {
    id: numericId,
    title: typeof attributes?.title === 'string' ? attributes.title : '',
    color: hexColor(attributes?.color) ?? '',
  };
}

export interface AltegioClientOptions {
  /** Shared across HTTP request instances for the same caller. */
  rateGate?: Pick<UpstreamRateGate, 'admit'>;
  /**
   * When true (set in the HTTP deployment), anonymous requests — HTTP requests
   * without a proxy-verified identity — get no user token and cannot login.
   * Local stdio usage is unaffected.
   */
  requireDelegatedIdentity?: boolean;
  /**
   * Machine callers, by the name the proxy signs for them, that act with the
   * server's own user token instead of a sign-in of their own. `name` alone
   * may read whatever its scopes cover; `name:operation+operation` runs only
   * those operations of `api_call_operation`, and `name:` none.
   */
  userTokenCallers?: readonly string[];
}

/** Each caller of `userTokenCallers` with the operations it is held to. */
function parseUserTokenCallers(
  entries: readonly string[]
): ReadonlyMap<string, ReadonlySet<string> | undefined> {
  return new Map(
    entries.map((entry) => {
      const [name = '', ...list] = entry.split(':');
      const operations = list
        .join(':')
        .split('+')
        .map((operation) => operation.trim())
        .filter(Boolean);
      return [name.trim(), list.length > 0 ? new Set(operations) : undefined];
    })
  );
}

export type LegacyWebQueryValue =
  string | number | readonly string[] | readonly number[] | undefined;

export interface LegacyWebRequest {
  /** Location boundary enforced before any request leaves this process. */
  locationId: number;
  /** Absolute path on the configured ERP web origin. Never include a query. */
  path: string;
  query?: Readonly<Record<string, LegacyWebQueryValue>>;
}

export class AltegioClient implements AltegioTransport {
  private apiUrl: string;
  private apiV3Url: string;
  private legacyWebUrl: string;
  private partnerToken: string;
  /** Legacy single-user token (stdio / transition mode only). */
  private userToken?: string;
  private credentials: CredentialManager;
  private requireDelegatedIdentity: boolean;
  private readonly userTokenCallers: ReadonlyMap<
    string,
    ReadonlySet<string> | undefined
  >;
  /** Per-identity token cache backing the credential files (HTTP mode). */
  private tokenCache = new Map<string, string>();
  private readonly timeoutMs: number;
  private readonly retries: number;
  private readonly retryDelayMs: number;
  private readonly maxRetryDelayMs: number;
  private readonly rateGate: Pick<UpstreamRateGate, 'admit'>;

  constructor(
    config: AltegioConfig,
    credentialsDir?: string,
    options?: AltegioClientOptions
  ) {
    this.timeoutMs = config.timeout ?? 30_000;
    this.retries = config.retryConfig?.maxAttempts ?? 1;
    this.retryDelayMs =
      config.retryConfig?.initialDelay ?? NETWORK_RETRY_DELAY_MS;
    this.maxRetryDelayMs =
      config.retryConfig?.maxDelay ?? RATE_LIMIT_MAX_WAIT_MS;
    this.rateGate =
      options?.rateGate ??
      new UpstreamRateGate(
        config.rateLimit?.requests ?? 200,
        config.rateLimit?.windowMs ?? 60_000
      );
    this.apiUrl = config.apiBase || 'https://api.alteg.io/api/v1';
    this.apiV3Url = (
      config.apiV3Base || `${new URL(this.apiUrl).origin}/api/v3`
    ).replace(/\/+$/, '');
    this.legacyWebUrl = (
      config.legacyWebBase || 'https://app.alteg.io'
    ).replace(/\/+$/, '');
    this.partnerToken = config.partnerToken;
    this.userToken = config.userToken;
    this.credentials = new CredentialManager(credentialsDir);
    this.requireDelegatedIdentity = options?.requireDelegatedIdentity ?? false;
    this.userTokenCallers = parseUserTokenCallers(
      options?.userTokenCallers ?? []
    );
    // NOTE: credentials are resolved per request (see resolveUserToken), never
    // loaded into shared global state at construction time.
  }

  /**
   * Resolve the Altegio user token for the CURRENT request.
   *
   * - Direct token (`X-Altegio-User-Token`): used as-is, ahead of everything
   *   below. This is the multi-client path — the request names the exact
   *   Altegio client it acts for, so no login or per-identity storage applies.
   * - Machine caller the deployment names: the server's own user token, for
   *   reads in the locations the request names (`send`).
   * - No HTTP context (stdio): legacy single-user token / credentials.json.
   * - HTTP but anonymous (`null`): no token when delegated identity is
   *   required; otherwise legacy behavior (transition mode).
   * - Identity present: only that identity's token — never another identity's
   *   token and never the legacy file.
   */
  private resolveUserToken(): string | undefined {
    const direct = getRequestUserToken();
    if (direct) {
      return direct;
    }
    if (this.actsWithServerToken()) {
      return this.userToken;
    }

    const identity = getRequestIdentity();

    // stdio, or HTTP transition mode (anonymous + not enforcing delegation).
    if (
      identity === undefined ||
      (identity === null && !this.requireDelegatedIdentity)
    ) {
      return this.resolveLegacyToken();
    }

    // HTTP, anonymous, delegation enforced: no user token.
    if (identity === null) {
      return undefined;
    }

    // Proxy-verified identity: strictly scoped to this identity.
    const key = identityKey(identity);
    const cached = this.tokenCache.get(key);
    if (cached) {
      return cached;
    }
    const saved = this.credentials.load(key);
    if (saved?.user_token) {
      this.tokenCache.set(key, saved.user_token);
      return saved.user_token;
    }
    return undefined;
  }

  /**
   * Whether this request acts with the server's own user token: a machine
   * caller named in `userTokenCallers` that sent no token of its own.
   */
  actsWithServerToken(): boolean {
    const identity = getRequestIdentity();
    return (
      identity?.kind === 'machine' &&
      identity.machineName !== undefined &&
      this.userTokenCallers.has(identity.machineName) &&
      !getRequestUserToken()
    );
  }

  /**
   * Legacy single-user token resolution (stdio / transition mode). Lazily
   * loads credentials.json once, mirroring the previous constructor behavior.
   */
  private resolveLegacyToken(): string | undefined {
    // A server that names the callers of its token shares it with nobody else.
    if (this.userTokenCallers.size > 0) return undefined;
    if (this.userToken) {
      return this.userToken;
    }
    const saved = this.credentials.load();
    if (saved?.user_token) {
      this.userToken = saved.user_token;
      return this.userToken;
    }
    return undefined;
  }

  /**
   * Internal fetch wrapper with common headers
   */
  async apiRequest(
    endpoint: string,
    options: RequestInit = {},
    scopedCompanyOverride?: number | null
  ): Promise<Response> {
    assertInScope(endpoint, scopedCompanyOverride);

    // UC2 (application agent) supplies its own partner token per request; UC1
    // (human via a generic agent) signs with the server's own partner token, as
    // does a caller that acts with the server's own user token.
    const partnerToken =
      (this.actsWithServerToken() ? undefined : getRequestPartnerToken()) ??
      this.partnerToken;
    const userToken = this.resolveUserToken();
    const authParts = [`Bearer ${partnerToken}`];
    if (userToken) {
      authParts.push(`User ${userToken}`);
    }

    const headers: Record<string, string> = {
      Accept: 'application/vnd.api.v2+json',
      Authorization: authParts.join(', '),
      ...((options.headers as Record<string, string>) || {}),
    };

    if (isLocationMetadataRead(endpoint, options.method)) {
      this.requireAuth();
      const [path, query = ''] = endpoint.split('?');
      const params = new URLSearchParams(query);
      params.set('my', '1');
      endpoint = `${path}?${params.toString()}`;
    }

    return this.send(
      `${this.apiUrl}${endpoint}`,
      endpoint,
      options,
      headers,
      scopedCompanyOverride
    );
  }

  /**
   * One request to API v3. It carries the user's OAuth access token alone: v3
   * refuses the partner token next to it, and an old user token is refused
   * here, so it never leaves for v3. Redirects are not followed: the token
   * belongs to this host only.
   *
   * @param path  below the v3 base, or below the host with `root: 'origin'`.
   */
  async apiV3Request(
    path: string,
    init: RequestInit = {},
    options: { root?: 'origin'; scopedCompany?: number | null } = {}
  ): Promise<Response> {
    assertInScope(path, options.scopedCompany);
    const token = this.resolveUserToken();
    if (!token) throw notSignedIn();
    if (!isOauthAccessToken(token)) throw legacySignIn();
    const base =
      options.root === 'origin' ? new URL(this.apiV3Url).origin : this.apiV3Url;
    return this.send(
      `${base}${path}`,
      path,
      { ...init, redirect: 'manual' },
      {
        ...((init.headers as Record<string, string>) || {}),
        Accept: 'application/json',
        Authorization: `Bearer ${token}`,
      },
      options.scopedCompany
    );
  }

  /** Which sign-in this request has: only `oauth` works with API v3. */
  userTokenKind(): 'none' | 'oauth' | 'legacy' {
    const token = this.resolveUserToken();
    if (!token) return 'none';
    return isOauthAccessToken(token) ? 'oauth' : 'legacy';
  }

  /**
   * Send one request: pace, deadline, retries of reads and the record of what
   * happened, the same for every API version. `endpoint` is the path the
   * diagnostics name.
   */
  private async send(
    url: string,
    endpoint: string,
    options: RequestInit,
    headers: Record<string, string>,
    scopedCompany?: number | null
  ): Promise<Response> {
    const repeatable = IDEMPOTENT_METHODS.has(
      (options.method ?? 'GET').toUpperCase()
    );
    let rateGate = this.rateGate;
    let serverTokenLocation: number | undefined;
    if (this.actsWithServerToken()) {
      serverTokenLocation = assertServerTokenRead(
        url,
        this.userTokenCallers.get(getRequestIdentity()?.machineName ?? ''),
        options.method,
        scopedCompany
      );
      rateGate = serverTokenGate ??= rateGate;
    }
    const budget = new UpstreamBudget(this.timeoutMs, options.signal);
    const recordFailure = upstreamFailureRecorder(endpoint, options.method);
    // A login is a POST that changes nothing in Altegio.
    const write =
      repeatable || endpoint === LOGIN_PATH ? undefined : writeRecorder();
    let phase: UpstreamPhase = 'admission';
    let attempt = 0;
    try {
      for (; ; attempt++) {
        await rateGate.admit(budget);
        let response: Response;
        try {
          budget.signal.throwIfAborted();
          phase = 'headers';
          noteUpstreamRequest();
          if (serverTokenLocation !== undefined)
            noteServerTokenLocation(serverTokenLocation);
          response = await budget.fetch(url, { ...options, headers });
        } catch (error) {
          // Cancellation/deadlines never replay a call. Writes are never retried,
          // even when no response arrived: the upstream may have committed them.
          if (
            repeatable &&
            attempt < this.retries &&
            !budget.signal.aborted &&
            !isTimeout(error) &&
            !(error instanceof Error && error.name === 'AbortError')
          ) {
            noteUpstreamRetry();
            phase = 'retry_wait';
            await budget.pause(
              Math.min(this.retryDelayMs * 2 ** attempt, this.maxRetryDelayMs)
            );
            phase = 'admission';
            continue;
          }
          throw error;
        }
        if (response.status === 429 && repeatable && attempt < this.retries) {
          const wait = rateLimitWaitMs(response.headers);
          if (wait !== undefined && wait <= this.maxRetryDelayMs) {
            noteUpstreamResponse(response.status, false);
            await response.body?.cancel().catch(() => undefined);
            noteUpstreamRetry();
            phase = 'retry_wait';
            await budget.pause(wait);
            phase = 'admission';
            continue;
          }
        }
        noteUpstreamResponse(response.status);
        if (response.status === 401) this.forgetRefusedToken();
        const answer = budget.response(response, (error) => {
          recordFailure(error, 'body', budget.cancelled);
          // Requests cancelled together end with one shared error.
          if (budget.cancelled) return;
          noteBrokenAnswer(
            error,
            failureFromBody(response.status, undefined, response.headers)
          );
        });
        write?.answered(answer);
        return answer;
      }
    } catch (error) {
      budget.close();
      // A first attempt refused at admission sent nothing and is logged as
      // rate limited; a retry refused there follows a request that was sent.
      if (!(error instanceof UpstreamRateLimitedError) || attempt > 0) {
        recordFailure(error, phase, budget.cancelled);
      }
      if (phase === 'headers') write?.failed(error);
      throw error;
    }
  }

  /**
   * Altegio refused the request's OAuth access token: drop what this server
   * remembers about it, so the next HTTP request is challenged at the door
   * (401 + `WWW-Authenticate`) and the host refreshes or signs in again,
   * instead of a stale grant serving local state for up to an hour.
   */
  private forgetRefusedToken(): void {
    const token = getRequestUserToken();
    if (token !== undefined && isOauthAccessToken(token)) {
      oauthGrantsCache.evict(token);
    }
  }

  /**
   * How the ERP web part is told who is asking. An OAuth access token goes in
   * the `Authorization` header the RND-1974 bridge reads, together with the
   * server's own partner token; it is never put in the query, where it would
   * land in the edge and web-server logs. A legacy `users.hash` keeps the
   * `user_hash` query parameter the web part has always accepted. The server's
   * own token is never used here (`webReportRefused`).
   */
  private legacyWebCredential(userToken: string): {
    header?: string;
    query?: string;
  } {
    if (this.actsWithServerToken()) throw webReportRefused();
    return isOauthAccessToken(userToken)
      ? { header: `Bearer ${this.partnerToken}, User ${userToken}` }
      : { query: userToken };
  }

  /**
   * Fetch one temporary legacy ERP web report without creating a browser
   * session. The current request's Altegio user token is injected here, and
   * nowhere else, as the accepted `user_hash` query parameter. Callers receive
   * only the response body; URL construction, the secret and redirect handling
   * stay inside this boundary so diagnostics can never echo the query string.
   */
  async requestLegacyWebReport(request: LegacyWebRequest): Promise<Response> {
    assertCompanyAllowed(request.locationId);
    this.requireAuth();

    const userToken = this.resolveUserToken();
    // `requireAuth` resolved the same request-scoped credential immediately
    // above. Keep this defensive branch explicit for future resolver changes.
    if (!userToken) {
      throw new AuthenticationError('Not authenticated.');
    }

    if (!request.path.startsWith('/') || request.path.includes('?')) {
      throw new AltegioApiError(
        'The legacy analytics adapter built an invalid report path.',
        500
      );
    }

    const url = new URL(`${this.legacyWebUrl}${request.path}`);
    for (const [name, raw] of Object.entries(request.query ?? {})) {
      if (raw === undefined) continue;
      const values = Array.isArray(raw) ? raw : [raw];
      for (const value of values) url.searchParams.append(name, String(value));
    }
    const credential = this.legacyWebCredential(userToken);
    if (credential.query !== undefined) {
      url.searchParams.set('user_hash', credential.query);
    }

    let response: Response;
    const recordFailure = upstreamFailureRecorder(request.path, 'GET');
    try {
      response = await fetchWithDeadline(
        url,
        {
          method: 'GET',
          headers: {
            Accept: 'application/json, text/html, application/vnd.ms-excel',
            'X-Requested-With': 'XMLHttpRequest',
            ...(credential.header !== undefined
              ? { Authorization: credential.header }
              : {}),
          },
          redirect: 'manual',
          credentials: 'omit',
        },
        this.timeoutMs,
        (url, init) => {
          noteUpstreamRequest();
          return fetch(url, init);
        },
        recordFailure
      );
    } catch {
      // Deliberately discard the native fetch error: it may include the URL,
      // whose query carries the user token.
      throw new AltegioApiError(
        'The legacy analytics report could not be reached. Retry once; if it persists, the temporary ERP report endpoint is unavailable.',
        503
      );
    }

    noteUpstreamResponse(response.status);
    withholdCredential(response, userToken);
    if (response.ok) return response;

    const { status } = response;
    const redirected = status >= 300 && status < 400;
    if (redirected || status === 401) this.forgetRefusedToken();
    const failure = failureOfResponse(
      response,
      await this.legacyErrorBody(response)
    );
    throw withFailure(
      new AltegioApiError(
        failureText(
          redirected
            ? 'The legacy analytics report redirected instead of returning data. Refresh the delegated Altegio authentication and retry.'
            : status === 401
              ? 'The delegated Altegio authentication was not accepted by the legacy analytics report. Refresh it and retry.'
              : status === 403
                ? 'Access to this analytics report is denied for the current Altegio user. Ask a location owner to grant the matching report permission.'
                : status === 404
                  ? 'This temporary legacy analytics report is not enabled for the location.'
                  : `The legacy analytics report failed with HTTP ${status}. Retry later or use a neighboring analytics tool.`,
          failure
        ),
        redirected ? 401 : status
      ),
      failure
    );
  }

  /**
   * The JSON a refused web report answered with. A page is dropped unread: it
   * says nothing about the call.
   */
  private async legacyErrorBody(response: Response): Promise<unknown> {
    if (!/\bjson\b/i.test(response.headers.get('content-type') ?? '')) {
      await response.body?.cancel().catch(() => undefined);
      return undefined;
    }
    return errorBody(response);
  }

  /**
   * Throw a typed API error based on HTTP status code
   */
  private async throwApiError(
    response: Response,
    context: string
  ): Promise<never> {
    const body = await errorBody(response);
    const failure = failureOfResponse(response, body);
    const { status } = response;
    if (status === 401) throw withFailure(sessionExpired(context), failure);
    // What to do next is ours to say (ADR-001 D8). The API's own wording is
    // third-party text: it is quoted after our sentence, never spliced into it,
    // so it cannot read as the instruction the caller should follow.
    const guidance =
      status === 403
        ? // A permission problem and a plain validation refusal both arrive as
          // 4xx, so the upstream wording is kept — quoted — rather than
          // collapsed into one opaque "Access denied" string.
          `Access denied while trying to ${context} (HTTP 403). Check location permissions or the user's role.`
        : status === 404
          ? `Not found while trying to ${context} (HTTP 404). Verify the ID is correct.`
          : status === 429
            ? rateLimitedMessage(context, retryAfterSeconds(response.headers))
            : `Failed to ${context} (HTTP ${status}).`;
    throw withFailure(
      new AltegioApiError(failureText(guidance, failure), status, body),
      failure
    );
  }

  /**
   * Centralized response handler for methods that return data
   */
  private async handleResponse<T>(
    response: Response,
    context: string
  ): Promise<T> {
    if (!response.ok) {
      await this.throwApiError(response, context);
    }

    const result = (await successBody(
      response,
      context
    )) as AltegioApiResponse<T> | null;
    if (!result?.success || result.data === undefined || result.data === null) {
      throw unexpectedResponse(response, context, result);
    }
    return result.data;
  }

  /**
   * Read the primary `data` of a V2 JSON:API document. V2 refusals share the
   * V1 `{success: false, meta}` envelope, so they map the same way.
   */
  private async handleJsonApiData(
    response: Response,
    context: string
  ): Promise<unknown> {
    if (!response.ok) {
      await this.throwApiError(response, context);
    }

    const result = (await successBody(response, context)) as {
      success?: boolean;
      data?: unknown;
    } | null;
    if (result?.success === false || result?.data === undefined) {
      throw unexpectedResponse(response, context, result);
    }
    return result.data;
  }

  /**
   * Centralized response handler for void-returning methods (DELETE)
   */
  private async handleVoidResponse(
    response: Response,
    context: string
  ): Promise<void> {
    if (!response.ok) {
      await this.throwApiError(response, context);
    }
  }

  /**
   * Require authentication, throwing AuthenticationError if not logged in
   */
  private requireAuth(): void {
    if (!this.resolveUserToken()) {
      throw notSignedIn();
    }
  }

  async login(
    email: string,
    password: string
  ): Promise<{
    success: boolean;
    user_token?: string;
    error?: string;
    /** What Altegio answered, when it answered. */
    failure?: ApiFailure;
  }> {
    const identity = getRequestIdentity();

    // A connection signed in through Altegio OAuth already has its credential;
    // a password would only add a second, consent-free way in.
    const requestToken = getRequestUserToken();
    if (requestToken !== undefined && isOauthAccessToken(requestToken)) {
      return {
        success: false,
        error:
          'This connection is signed in with Altegio OAuth; a password login is not available here. Reconnect Altegio in your MCP client to sign in as someone else.',
      };
    }

    // In the HTTP deployment an anonymous request has no identity to key a
    // token by; refuse rather than silently writing a shared token.
    if (identity === null && this.requireDelegatedIdentity) {
      return {
        success: false,
        error:
          'This deployment requires a proxy-verified identity; login is unavailable for anonymous sessions.',
      };
    }

    try {
      const response = await this.apiRequest(LOGIN_PATH, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ login: email, password }),
      });

      if (!response.ok) {
        return {
          success: false,
          error: `HTTP ${response.status}: ${response.statusText}`,
          failure: failureOfResponse(response, await errorBody(response)),
        };
      }

      const result = (await successBody(
        response,
        'log in'
      )) as AltegioLoginResponse;

      if (result.success && result.data?.user_token) {
        const token = result.data.user_token;
        const credentials: AltegioCredentials = {
          user_token: token,
          user_id: result.data.id,
          updated_at: new Date().toISOString(),
        };

        await this.persistToken(token, credentials, identity);

        return { success: true, user_token: token };
      }

      return {
        success: false,
        error: result.meta?.message || 'Login failed',
        failure: failureOfResponse(response, result),
      };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error',
        failure: failureOf(error),
      };
    }
  }

  /**
   * Store a freshly obtained token under the current request's identity
   * (HTTP mode) or the legacy single-user file (stdio / transition mode).
   */
  private async persistToken(
    token: string,
    credentials: AltegioCredentials,
    identity: RequestIdentity | null | undefined
  ): Promise<void> {
    if (identity) {
      const key = identityKey(identity);
      this.tokenCache.set(key, token);
      await this.credentials.save(credentials, key);
      return;
    }
    this.userToken = token;
    await this.credentials.save(credentials);
  }

  async logout(): Promise<{ success: boolean }> {
    const identity = getRequestIdentity();
    if (identity) {
      const key = identityKey(identity);
      this.tokenCache.delete(key);
      await this.credentials.clear(key);
    } else {
      this.userToken = undefined;
      await this.credentials.clear();
    }
    return { success: true };
  }

  async getCompanies(
    params?: AltegioCompaniesParams
  ): Promise<AltegioCompany[]> {
    this.requireAuth();

    // B2B discovery never exposes the public directory, even if a legacy
    // caller explicitly supplies my=0.
    params = { ...params, my: 1 };
    const declaredCompanyIds = getRequestCompanyIds();
    // An OAuth consent covers locations the person can already see, so the
    // documented `my=1` listing filtered below is the right answer; the
    // per-id fan-out exists for a header-declared scope whose technical user
    // may not appear in that listing at all.
    if (declaredCompanyIds && getRequestGrants() === undefined) {
      // A UC2 application's technical user can successfully access a declared
      // location directly while `/locations?my=1` still returns an empty list.
      // The trusted proxy has already bound this request to the declared
      // location set. Resolve only those exact IDs through the documented
      // single-location read instead of trusting an unrelated account listing.
      const ids = [...declaredCompanyIds];
      const page = params.page ?? 1;
      const count = params.count ?? ids.length;
      const pageIds = ids.slice((page - 1) * count, page * count);
      return Promise.all(pageIds.map((id) => this.getLocation(id, { my: 1 })));
    }

    const queryParams = params
      ? `?${new URLSearchParams(params as Record<string, string>).toString()}`
      : '';
    const response = await this.apiRequest(`/locations${queryParams}`);

    const locations = await this.handleResponse<AltegioCompany[]>(
      response,
      'fetch locations'
    );
    // Confine the list to the declared company scope: a request scoped
    // via `X-Altegio-Company-Id` only ever sees its own locations, so a shared
    // user token cannot enumerate the other locations it happens to reach.
    // Without a declared scope, the upstream my=1 filter still applies.
    return locations.filter((location) => isCompanyAllowed(location.id));
  }

  /** Get one location through the documented V1 location endpoint. */
  async getLocation(
    companyId: number,
    params?: { my?: number }
  ): Promise<AltegioCompany> {
    this.requireAuth();

    const queryParams = params
      ? `?${new URLSearchParams(params as Record<string, string>).toString()}`
      : '';
    const response = await this.apiRequest(
      `/locations/${companyId}${queryParams}`
    );

    return this.handleResponse<AltegioCompany>(response, 'fetch location');
  }

  async getBookings(
    companyId: number,
    params?: AltegioListParams
  ): Promise<AltegioBooking[]> {
    this.requireAuth();

    const queryParams = params
      ? `?${new URLSearchParams(params as Record<string, string>).toString()}`
      : '';
    const response = await this.apiRequest(
      `/locations/${companyId}/appointments${queryParams}`
    );

    return this.handleResponse<AltegioBooking[]>(
      response,
      'fetch appointments'
    );
  }

  /**
   * Get staff for a location (B2B API, requires user auth)
   */
  async getStaff(
    companyId: number,
    params?: AltegioBookingParams
  ): Promise<AltegioStaff[]> {
    this.requireAuth();

    const queryParams = params
      ? `?${new URLSearchParams(params as Record<string, string>).toString()}`
      : '';
    const response = await this.apiRequest(
      `/locations/${companyId}/team_members${queryParams}`
    );

    return this.handleResponse<AltegioStaff[]>(response, 'fetch staff');
  }

  /**
   * Get services for a location (B2B API, requires user auth)
   */
  async getServices(
    companyId: number,
    params?: AltegioBookingParams
  ): Promise<AltegioService[]> {
    this.requireAuth();

    const queryParams = params
      ? `?${new URLSearchParams(params as Record<string, string>).toString()}`
      : '';
    const response = await this.apiRequest(
      `/services/${companyId}${queryParams}`
    );

    return this.handleResponse<AltegioService[]>(response, 'fetch services');
  }

  /** Get one service, including its current team-member links. */
  async getService(
    companyId: number,
    serviceId: number
  ): Promise<AltegioService> {
    this.requireAuth();

    const response = await this.apiRequest(
      `/services/${companyId}/${serviceId}`
    );
    const result = await this.handleResponse<AltegioService | AltegioService[]>(
      response,
      'fetch service'
    );
    const service = Array.isArray(result)
      ? (result.find((item) => item.id === serviceId) ?? result[0])
      : result;
    if (!service) {
      throw new AltegioApiError(
        `Service ${serviceId} was not present in the fetch service response`,
        404,
        result
      );
    }
    return service;
  }

  /**
   * Get service categories (public API, no user auth required)
   */
  async getServiceCategories(
    companyId: number,
    categoryId: number = 0,
    params?: AltegioBookingParams
  ): Promise<AltegioServiceCategory[]> {
    const queryParams = params
      ? `?${new URLSearchParams(params as Record<string, string>).toString()}`
      : '';
    const response = await this.apiRequest(
      `/service_categories/${companyId}/${categoryId}${queryParams}`
    );

    return this.handleResponse<AltegioServiceCategory[]>(
      response,
      'fetch service categories'
    );
  }

  /**
   * The signed-in person's own profile (`GET /user/data`, requires user auth).
   * Not a location read: the declared company scope does not apply.
   */
  async getCurrentUser(): Promise<AltegioCurrentUser> {
    this.requireAuth();

    const response = await this.apiRequest('/user/data', {}, null);

    return this.handleResponse<AltegioCurrentUser>(
      response,
      'fetch current user'
    );
  }

  /**
   * The signed-in person's interface language, read from the ERP web layout.
   *
   * `GET /user/data` predates the `lang` field on most API builds. Every
   * backoffice page the ERP renders for a `user_hash` carries
   * `ms.iso2 = '<code>'` from the language that person chose in Altegio, so
   * the personal-account page is fetched with the same `user_hash` lane the
   * legacy reports use and read only as far as that assignment. Best effort:
   * `null` whenever the page cannot be read, never a guess.
   */
  async getCurrentUserLanguageFromWeb(): Promise<string | null> {
    this.requireAuth();
    const userToken = this.resolveUserToken();
    if (!userToken) return null;

    const url = new URL(`${this.legacyWebUrl}/personal_account`);
    const credential = this.legacyWebCredential(userToken);
    if (credential.query !== undefined) {
      url.searchParams.set('user_hash', credential.query);
    }
    let response: Response;
    try {
      response = await fetchWithDeadline(
        url,
        {
          method: 'GET',
          headers: {
            Accept: 'text/html',
            'X-Requested-With': 'XMLHttpRequest',
            ...(credential.header !== undefined
              ? { Authorization: credential.header }
              : {}),
          },
          redirect: 'manual',
          credentials: 'omit',
        },
        this.timeoutMs
      );
    } catch {
      // The native error may carry the URL, whose query holds the token.
      return null;
    }
    if (!response.ok || !response.body) {
      await response.body?.cancel().catch(() => undefined);
      return null;
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let text = '';
    try {
      // The assignment sits ~50 KB into a page that is otherwise megabytes.
      while (text.length < 512_000) {
        const { value, done } = await reader.read();
        if (done) break;
        text += decoder.decode(value, { stream: true });
        const match = /ms\.iso2 = '([a-z]{2,3})'/.exec(text);
        if (match) return match[1] ?? null;
      }
    } catch {
      return null;
    } finally {
      await reader.cancel().catch(() => undefined);
    }
    return null;
  }

  /**
   * Get staff member schedule for a date range (B2B API, requires user auth)
   */
  async getSchedule(
    companyId: number,
    staffId: number,
    startDate: string,
    endDate: string
  ): Promise<AltegioScheduleEntry[]> {
    this.requireAuth();

    const response = await this.apiRequest(
      `/schedule/${companyId}/${staffId}/${startDate}/${endDate}`
    );

    return this.handleResponse<AltegioScheduleEntry[]>(
      response,
      'fetch schedule'
    );
  }

  /**
   * Get several team-member schedules in one documented request, optionally
   * with the backend's busy intervals. Analytics uses this instead of one
   * request per person so capacity calculations stay bounded.
   */
  async getTeamMemberSchedules(
    companyId: number,
    params: {
      start_date: string;
      end_date: string;
      team_member_ids?: number[];
      include_busy_intervals?: boolean;
    }
  ): Promise<AltegioScheduleEntry[]> {
    this.requireAuth();

    const query = new URLSearchParams({
      start_date: params.start_date,
      end_date: params.end_date,
    });
    for (const id of params.team_member_ids ?? []) {
      query.append('staff_ids[]', String(id));
    }
    if (params.include_busy_intervals) {
      query.append('include[]', 'busy_intervals');
    }

    const response = await this.apiRequest(
      `/locations/${companyId}/team_members/schedule?${query.toString()}`
    );
    return this.handleResponse<AltegioScheduleEntry[]>(
      response,
      'fetch team member schedules'
    );
  }

  // ========== Schedule CRUD Operations ==========

  /**
   * Set team member schedules (B2B API, requires user auth).
   * PUT /company/{location_id}/staff/schedule
   *
   * Supports setting and clearing schedules for multiple team members in one
   * request.
   *
   * IMPORTANT — the backend expects the per-entry key `staff_id`, NOT the
   * `team_member_id` the public OpenAPI documents. The endpoint validates the
   * body strictly (no missing, no extra keys), so a `team_member_id` key is
   * rejected as unknown AND `staff_id` is reported missing — the request fails
   * with HTTP 422 even though it matches the spec. The MCP keeps the canonical
   * `team_member_id` at its own boundary and maps it to `staff_id` here,
   * confining the wire-dialect mismatch to this one place.
   */
  async setSchedule(
    companyId: number,
    data: import('../types/altegio.types.js').SetScheduleRequest
  ): Promise<AltegioScheduleEntry[]> {
    this.requireAuth();

    const body: Record<string, unknown> = {};
    if (data.schedules_to_set) {
      body.schedules_to_set = data.schedules_to_set.map((s) => ({
        staff_id: s.team_member_id,
        dates: s.dates,
        slots: s.slots.map((slot) => ({ from: slot.from, to: slot.to })),
      }));
    }
    if (data.schedules_to_delete) {
      body.schedules_to_delete = data.schedules_to_delete.map((d) => ({
        staff_id: d.team_member_id,
        dates: d.dates,
      }));
    }

    const response = await this.apiRequest(
      `/locations/${companyId}/team_members/schedule`,
      {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
      }
    );

    return this.handleResponse<AltegioScheduleEntry[]>(
      response,
      'set schedule'
    );
  }

  // ========== Staff CRUD Operations ==========

  async createStaff(
    companyId: number,
    data: import('../types/altegio.types.js').CreateStaffRequest
  ): Promise<AltegioStaff> {
    this.requireAuth();

    const response = await this.apiRequest(
      `/locations/${companyId}/team_members/quick`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(data),
      }
    );

    return this.handleResponse<AltegioStaff>(response, 'create staff');
  }

  async updateStaff(
    companyId: number,
    staffId: number,
    data: import('../types/altegio.types.js').UpdateStaffRequest
  ): Promise<AltegioStaff> {
    this.requireAuth();

    const response = await this.apiRequest(
      `/locations/${companyId}/team_members/${staffId}`,
      {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(data),
      }
    );

    return this.handleResponse<AltegioStaff>(response, 'update staff');
  }

  async deleteStaff(companyId: number, staffId: number): Promise<void> {
    this.requireAuth();

    const response = await this.apiRequest(
      `/locations/${companyId}/team_members/${staffId}`,
      {
        method: 'DELETE',
      }
    );

    await this.handleVoidResponse(response, 'delete staff');
  }

  // ========== Services CRUD Operations ==========

  async createService(
    companyId: number,
    data: import('../types/altegio.types.js').CreateServiceRequest
  ): Promise<AltegioService> {
    this.requireAuth();

    const response = await this.apiRequest(`/services/${companyId}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      // The upstream default creates an inactive row. Default to active while
      // retaining an explicit `active: 0` for callers intentionally creating a
      // draft or hidden service.
      body: JSON.stringify({ ...data, active: data.active ?? 1 }),
    });

    return this.handleResponse<AltegioService>(response, 'create service');
  }

  /**
   * Delete a service (B2B API, requires user auth).
   * DELETE /services/{location_id}/{service_id} — 204 No Content.
   */
  async deleteService(companyId: number, serviceId: number): Promise<void> {
    this.requireAuth();

    const response = await this.apiRequest(
      `/services/${companyId}/${serviceId}`,
      {
        method: 'DELETE',
      }
    );

    await this.handleVoidResponse(response, 'delete service');
  }

  // ========== Service ↔ Team Member Links ==========

  /**
   * Link a team member to a service (B2B API, requires user auth).
   * POST /company/{location_id}/services/{service_id}/staff
   *
   * Without this link, creating an appointment fails with HTTP 400
   * "team member does not provide the selected services".
   */
  async assignServiceToStaff(
    companyId: number,
    serviceId: number,
    data: import('../types/altegio.types.js').AssignServiceStaffRequest
  ): Promise<import('../types/altegio.types.js').MasterServiceLink> {
    this.requireAuth();

    const response = await this.apiRequest(
      `/locations/${companyId}/services/${serviceId}/team_members`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          technological_card_id: null,
          ...data,
        }),
      }
    );

    return this.handleResponse<
      import('../types/altegio.types.js').MasterServiceLink
    >(response, 'link team member to service');
  }

  /**
   * Remove a team member ↔ service link (B2B API, requires user auth).
   * DELETE /company/{location_id}/services/{service_id}/staff/{team_member_id}
   */
  async removeServiceFromStaff(
    companyId: number,
    serviceId: number,
    teamMemberId: number
  ): Promise<void> {
    this.requireAuth();

    const response = await this.apiRequest(
      `/locations/${companyId}/services/${serviceId}/team_members/${teamMemberId}`,
      {
        method: 'DELETE',
      }
    );

    await this.handleVoidResponse(response, 'unlink team member from service');
  }

  // ========== Positions ==========

  async createPosition(
    companyId: number,
    data: import('../types/altegio.types.js').CreatePositionRequest
  ): Promise<AltegioPosition> {
    this.requireAuth();

    const response = await this.apiRequest(
      v2Path(`/locations/${companyId}/positions`),
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          title: data.title,
          ...(data.description ? { description: data.description } : {}),
        }),
      }
    );

    const position = positionFromJsonApi(
      await this.handleJsonApiData(response, 'create position')
    );
    if (!position) {
      throw unexpectedResponse(response, 'create position', undefined);
    }
    return position;
  }

  // ========== Appointment tags ==========

  /** The appointment tags of a location; deleted tags are left out. */
  async getAppointmentTags(
    companyId: number
  ): Promise<AltegioAppointmentTag[]> {
    this.requireAuth();

    const response = await this.apiRequest(
      `${v2Path(`/locations/${companyId}/tags`)}?entity=record`
    );
    const data = await this.handleJsonApiData(
      response,
      'fetch appointment tags'
    );
    return (Array.isArray(data) ? data : []).flatMap((resource) => {
      const tag = appointmentTagFromJsonApi(resource);
      return tag ? [tag] : [];
    });
  }

  async createAppointmentTag(
    companyId: number,
    data: import('../types/altegio.types.js').CreateAppointmentTagRequest
  ): Promise<AltegioAppointmentTag> {
    this.requireAuth();

    const response = await this.apiRequest(
      v2Path(`/locations/${companyId}/tags`),
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        // `entity` 2 is the appointment kind of tag.
        body: JSON.stringify({
          title: data.title,
          color: data.color,
          entity: 2,
        }),
      }
    );

    const tag = appointmentTagFromJsonApi(
      await this.handleJsonApiData(response, 'create appointment tag')
    );
    if (!tag) {
      throw unexpectedResponse(response, 'create appointment tag', undefined);
    }
    return tag;
  }

  async getPosition(
    companyId: number,
    positionId: number
  ): Promise<AltegioPosition> {
    this.requireAuth();

    const response = await this.apiRequest(
      v2Path(`/locations/${companyId}/positions/${positionId}`)
    );
    const position = positionFromJsonApi(
      await this.handleJsonApiData(response, 'fetch position')
    );
    if (!position) {
      throw unexpectedResponse(response, 'fetch position', undefined);
    }
    return position;
  }

  /**
   * Replace a position's title and description. The V2 PUT clears a
   * description it is not sent (live 2026-10-21), so callers send both; the
   * same path on V1 answers 404.
   */
  async updatePosition(
    companyId: number,
    positionId: number,
    data: { title: string; description: string }
  ): Promise<void> {
    this.requireAuth();

    const response = await this.apiRequest(
      v2Path(`/locations/${companyId}/positions/${positionId}`),
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(data),
      }
    );
    await this.handleVoidResponse(response, 'update position');
  }

  async deletePosition(companyId: number, positionId: number): Promise<void> {
    this.requireAuth();

    const response = await this.apiRequest(
      v2Path(`/locations/${companyId}/positions/${positionId}`),
      { method: 'DELETE' }
    );
    await this.handleVoidResponse(response, 'delete position');
  }

  // ========== Location Settings & Resources ==========

  /**
   * Get appointment calendar settings (B2B API, requires user auth)
   * GET /company/{location_id}/settings/timetable
   */
  async getAppointmentSettings(
    companyId: number
  ): Promise<AppointmentSettings> {
    this.requireAuth();

    const response = await this.apiRequest(
      `/locations/${companyId}/settings/timetable`
    );

    return this.handleResponse<AppointmentSettings>(
      response,
      'fetch appointment settings'
    );
  }

  /**
   * Update appointment calendar settings (B2B API, requires user auth)
   * PATCH /company/{location_id}/settings/timetable
   */
  async updateAppointmentSettings(
    companyId: number,
    data: import('../types/altegio.types.js').UpdateAppointmentSettingsRequest
  ): Promise<AppointmentSettings> {
    this.requireAuth();

    const response = await this.apiRequest(
      `/locations/${companyId}/settings/timetable`,
      {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(data),
      }
    );

    return this.handleResponse<AppointmentSettings>(
      response,
      'update appointment settings'
    );
  }

  /**
   * Get online booking settings (B2B API, requires user auth)
   * GET /company/{location_id}/settings/online
   */
  async getOnlineBookingSettings(
    companyId: number
  ): Promise<OnlineBookingSettings> {
    this.requireAuth();

    const response = await this.apiRequest(
      `/locations/${companyId}/settings/online`
    );

    return this.handleResponse<OnlineBookingSettings>(
      response,
      'fetch online booking settings'
    );
  }

  /**
   * Update online booking settings (B2B API, requires user auth)
   * PATCH /company/{location_id}/settings/online
   */
  async updateOnlineBookingSettings(
    companyId: number,
    data: import('../types/altegio.types.js').UpdateOnlineBookingSettingsRequest
  ): Promise<OnlineBookingSettings> {
    this.requireAuth();

    const response = await this.apiRequest(
      `/locations/${companyId}/settings/online`,
      {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(data),
      }
    );

    return this.handleResponse<OnlineBookingSettings>(
      response,
      'update online booking settings'
    );
  }

  /**
   * Get booking (appointment) forms (B2B API, requires user auth)
   * GET /company/{location_id}/booking_forms
   */
  async getBookingForms(companyId: number): Promise<BookingForm[]> {
    this.requireAuth();

    const response = await this.apiRequest(
      `/locations/${companyId}/booking_forms`
    );

    return this.handleResponse<BookingForm[]>(response, 'fetch booking forms');
  }

  /**
   * Create a booking (appointment) form (B2B API, requires user auth)
   * POST /company/{location_id}/booking_forms
   */
  async createBookingForm(
    companyId: number,
    data: import('../types/altegio.types.js').CreateBookingFormRequest
  ): Promise<BookingForm> {
    this.requireAuth();

    const response = await this.apiRequest(
      `/locations/${companyId}/booking_forms`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(data),
      }
    );

    return this.handleResponse<BookingForm>(response, 'create booking form');
  }

  /** Delete one specifically identified booking form. */
  async deleteBookingForm(companyId: number, formId: number): Promise<void> {
    this.requireAuth();

    const response = await this.apiRequest(
      `/locations/${companyId}/booking_forms/${formId}`,
      { method: 'DELETE' }
    );
    await this.handleVoidResponse(response, 'delete booking form');
  }

  /**
   * Get resources at a location (B2B API, requires user auth).
   * Read-only: the API does not expose resource creation.
   * GET /resources/{location_id}
   */
  async getResources(companyId: number): Promise<AltegioResource[]> {
    this.requireAuth();

    const response = await this.apiRequest(`/resources/${companyId}`);

    return this.handleResponse<AltegioResource[]>(response, 'fetch resources');
  }

  // ========== Bookings CRUD Operations ==========

  async createBooking(
    companyId: number,
    data: import('../types/altegio.types.js').CreateBookingRequest
  ): Promise<AltegioBooking> {
    this.requireAuth();

    const response = await this.apiRequest(
      `/locations/${companyId}/appointments`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(data),
      }
    );

    return this.handleResponse<AltegioBooking>(response, 'create appointment');
  }

  async getBooking(
    companyId: number,
    recordId: number
  ): Promise<AltegioBooking> {
    this.requireAuth();

    const response = await this.apiRequest(
      `/locations/${companyId}/appointments/${recordId}`
    );

    return this.handleResponse<AltegioBooking>(response, 'fetch appointment');
  }

  async updateBooking(
    companyId: number,
    recordId: number,
    data: import('../types/altegio.types.js').UpdateBookingRequest
  ): Promise<AltegioBooking> {
    this.requireAuth();

    const response = await this.apiRequest(
      `/locations/${companyId}/appointments/${recordId}`,
      {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(data),
      }
    );

    return this.handleResponse<AltegioBooking>(response, 'update appointment');
  }

  async deleteBooking(companyId: number, recordId: number): Promise<void> {
    this.requireAuth();

    const response = await this.apiRequest(
      v2Path(`/locations/${companyId}/appointments/${recordId}`),
      {
        method: 'DELETE',
      }
    );

    await this.handleVoidResponse(response, 'delete appointment');
  }

  // ========== Clients CRUD Operations ==========

  async createClient(
    companyId: number,
    data: import('../types/altegio.types.js').CreateClientRequest
  ): Promise<import('../types/altegio.types.js').AltegioClientEntity> {
    this.requireAuth();

    const response = await this.apiRequest(`/clients/${companyId}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(data),
    });

    return this.handleResponse<
      import('../types/altegio.types.js').AltegioClientEntity
    >(response, 'create client');
  }

  /** Delete one specifically identified client. */
  async deleteClient(companyId: number, clientId: number): Promise<void> {
    this.requireAuth();

    const response = await this.apiRequest(`/client/${companyId}/${clientId}`, {
      method: 'DELETE',
    });
    await this.handleVoidResponse(response, 'delete client');
  }

  // ========== Service Categories CRUD Operations ==========

  async createServiceCategory(
    companyId: number,
    data: import('../types/altegio.types.js').CreateCategoryRequest
  ): Promise<AltegioServiceCategory> {
    this.requireAuth();

    const response = await this.apiRequest(`/service_categories/${companyId}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(data),
    });

    return this.handleResponse<AltegioServiceCategory>(
      response,
      'create category'
    );
  }

  /** Delete one specifically identified location-owned service category. */
  async deleteServiceCategory(
    companyId: number,
    categoryId: number
  ): Promise<void> {
    this.requireAuth();

    const response = await this.apiRequest(
      `/service_category/${companyId}/${categoryId}`,
      { method: 'DELETE' }
    );
    await this.handleVoidResponse(response, 'delete service category');
  }

  /** Remove one specifically identified user from one location. */
  async removeLocationUser(companyId: number, userId: number): Promise<void> {
    this.requireAuth();

    const response = await this.apiRequest(
      `/locations/${companyId}/users/${userId}`,
      { method: 'DELETE' }
    );
    await this.handleVoidResponse(response, 'remove location user');
  }

  /**
   * Generic catalog-driven request for the universal executor (ADR-001 D2).
   *
   * `method` is typed as `'GET'` on purpose: until the executor write allowlist
   * lands, only documented reads may be executed, and pinning the literal here
   * makes that policy a compile-time guarantee instead of a runtime check that
   * a future caller could forget. Everything else reuses the existing plumbing
   * — partner + user auth headers, the `application/vnd.api.v2+json` Accept
   * header, and the typed error mapping.
   *
   * Returns the unwrapped payload plus `meta` (page and total counts) when the
   * V1 `{success, data, meta}` envelope is present.
   */
  async request<T = unknown>(
    method: 'GET',
    path: string,
    query?: Record<string, string | number | boolean>,
    scopedCompanyOverride?: number | null
  ): Promise<{ data: T; meta?: Record<string, unknown> }> {
    this.requireAuth();

    const search = new URLSearchParams();
    for (const [key, value] of Object.entries(query ?? {})) {
      search.append(key, String(value));
    }
    const queryString = search.toString();
    const endpoint =
      (path.startsWith('/') ? path : `/${path}`) +
      (queryString ? `?${queryString}` : '');
    const context = `call ${method} ${path}`;

    const response = await this.apiRequest(
      endpoint,
      { method },
      scopedCompanyOverride
    );
    if (!response.ok) {
      await this.throwApiError(response, context);
    }

    const body = await successBody(response, context);

    // V1 wraps payloads in `{success, data, meta}`; a few endpoints and the V3
    // contract return the payload directly.
    if (
      typeof body === 'object' &&
      body !== null &&
      'success' in body &&
      'data' in body
    ) {
      const envelope = body as AltegioApiResponse<T>;
      if (!envelope.success) {
        throw unexpectedResponse(response, context, envelope);
      }
      return {
        data: envelope.data,
        ...(envelope.meta
          ? { meta: envelope.meta as Record<string, unknown> }
          : {}),
      };
    }

    return { data: body as T };
  }

  /** Upload one client-card file through the documented multipart V1 operation. */
  async uploadClientFile(
    locationId: number,
    clientId: number,
    filename: string,
    fileBase64: string
  ): Promise<unknown[]> {
    assertCompanyAllowed(locationId);
    this.requireAuth();
    const { bytes, mime } = prepareClientFile(filename, fileBase64);
    const form = new FormData();
    form.set(
      'file',
      new Blob([new Uint8Array(bytes)], { type: mime }),
      filename
    );
    const path = `/locations/${locationId}/clients/files/${clientId}`;
    const response = await this.apiRequest(path, {
      method: 'POST',
      body: form,
    });
    const files = await this.handleResponse<unknown>(
      response,
      'upload client file'
    );
    if (!Array.isArray(files)) {
      throw withFailure(
        new AltegioApiError(
          'The client-file upload returned an invalid file list.',
          502
        ),
        failureOfResponse(response, undefined)
      );
    }
    return files;
  }

  /** Curated documented JSON writes. The universal executor remains GET only. */
  async postJson<T = unknown>(path: string, body: object): Promise<T> {
    this.requireAuth();
    const response = await this.apiRequest(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    return this.handleResponse<T>(response, `call POST ${path}`);
  }

  isAuthenticated(): boolean {
    return !!this.resolveUserToken();
  }
}
