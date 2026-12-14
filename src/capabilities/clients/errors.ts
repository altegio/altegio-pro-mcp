/**
 * Clients error mapping.
 *
 * The v1 client surface reports access, licence and validation problems in the
 * enveloped `{success:false, meta:{message, errors}}` form. The segmentation
 * search is rate-limited and answers 400 with a `meta.errors.filters` array when
 * a filter value is wrong; an expired location licence answers 402. Everything
 * is normalized here into typed errors whose messages name the next action, in
 * canonical vocabulary.
 */
import { AltegioApiError, ToolInputError } from '../../utils/errors.js';
import { sessionExpired } from '../../api/http-failure.js';
import { upstreamDetail } from '../../tools/tool-result.js';

/** Bad or impossible tool input. */
export class ClientsInputError extends ToolInputError {
  constructor(message: string) {
    super(message);
    this.name = 'ClientsInputError';
  }
}

/** The user may not read the client base in this location. */
export class ClientsAccessError extends AltegioApiError {
  constructor(message: string, statusCode = 403) {
    super(message, statusCode);
    this.name = 'ClientsAccessError';
  }
}

/** The feature exists but is unavailable for this location (licence, module). */
export class ClientsUnavailableError extends AltegioApiError {
  constructor(message: string, statusCode = 404) {
    super(message, statusCode);
    this.name = 'ClientsUnavailableError';
  }
}

const NO_ACCESS =
  'The signed-in user cannot read the client base in this location. ' +
  'Ask a location owner to grant access to clients, or call locations_list to pick a location the user can work with.';

const NO_EDIT_ACCESS =
  'The signed-in user cannot edit clients in this location: the API needs access to the client base and the right to edit the location. ' +
  'Ask a location owner to grant both, or call locations_list to pick a location the user can manage.';

function backendMessage(body: unknown): string | undefined {
  const meta = (body as { meta?: { message?: unknown } })?.meta;
  return typeof meta?.message === 'string' ? meta.message : undefined;
}

/** Flatten `meta.errors` into one readable line (the search reports `filters`). */
function backendFieldErrors(body: unknown): string | undefined {
  const errors = (body as { meta?: { errors?: unknown } })?.meta?.errors;
  if (!errors || typeof errors !== 'object') return undefined;
  const parts: string[] = [];
  for (const [field, messages] of Object.entries(
    errors as Record<string, unknown>
  )) {
    const cleaned = field.replace(/^\[|\]$/g, '');
    const text = Array.isArray(messages)
      ? messages.join('; ')
      : String(messages);
    parts.push(cleaned ? `${cleaned}: ${text}` : text);
  }
  return parts.length > 0 ? parts.join(' | ') : undefined;
}

/** Map an HTTP failure from a client endpoint to an actionable typed error. */
export function mapClientsHttpError(
  status: number,
  body: unknown,
  context: string,
  write = false
): AltegioApiError {
  if (status === 401) {
    return sessionExpired(context);
  }
  if (status === 403) {
    return new ClientsAccessError(write ? NO_EDIT_ACCESS : NO_ACCESS, status);
  }
  if (status === 402) {
    return new ClientsUnavailableError(
      `The location licence is inactive, so ${context} is unavailable. Renew the subscription for this location and retry.`,
      402
    );
  }
  if (status === 404) {
    return new ClientsUnavailableError(
      `Not found while trying to ${context}. Verify the location id with locations_list and the client id with clients_search.`,
      404
    );
  }
  if (status === 400 || status === 422) {
    // The next action is ours to write (ADR-001 D8); the backend's own wording
    // is quoted after it as data, not spliced into the instruction.
    const detail = upstreamDetail(
      backendFieldErrors(body) ?? backendMessage(body)
    );
    const check = write
      ? 'Check the changed values: a phone must be complete and not belong to another client of the location, and a card without a stored phone needs one in the same call.'
      : 'Check the filter values and retry.';
    return new ClientsInputError(
      `${context} was rejected as invalid. ${check}${detail ? ` ${detail}` : ''}`
    );
  }
  if (status === 429) {
    return new AltegioApiError(
      `The client service is rate limited right now. Wait a few seconds and retry ${context}.`,
      429,
      body
    );
  }
  if (status >= 500) {
    return new AltegioApiError(
      `The client service is temporarily unavailable while trying to ${context} (HTTP ${status}). Retry in a moment.`,
      status,
      body
    );
  }
  return new AltegioApiError(
    `Could not ${context} (HTTP ${status}).`,
    status,
    body
  );
}
