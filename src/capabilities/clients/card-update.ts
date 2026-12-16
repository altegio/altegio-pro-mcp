/**
 * Clients use case — edit one client card, then prove what the card holds.
 *
 * The V1 edit answers success for changes it did not store. A surname,
 * patronymic or card note is dropped when the user lacks the right to edit it;
 * a phone or email is ignored when the user may not see client phones; tag ids
 * of another location are dropped; and one unknown custom-field key or one
 * value that does not fit its field stores none of the call's custom fields.
 * So every edit is followed by a fresh read of the card, and each requested
 * field is reported as confirmed or not, with the likely reason. A caller
 * never has to take the success status at its word.
 *
 * Nothing read back is echoed: the result names fields, never their values,
 * so it carries no contacts and no text other people typed. Custom-field keys
 * are the caller's own, validated to the API's key alphabet.
 */
import type { AltegioClient } from '../../providers/altegio-client.js';
import { httpFromClient } from '../../api/altegio-http.js';
import { V1ClientsAdapter } from '../../api/v1/clients-adapter.js';
import type {
  ClientCard,
  ClientCardChanges,
  ClientCustomFieldValue,
} from '../../api/clients-api.js';
import { failureText, type ApiFailure } from '../../api/failure.js';
import { failureOf } from '../../utils/errors.js';
import { noteWriteOutcomeUnknown } from '../../utils/tool-call-observation.js';
import { ClientsInputError } from './errors.js';

export interface ClientCardUpdateInput extends ClientCardChanges {
  location_id: number;
  client_id: number;
  /** Tags to put on the card, keeping its other tags. */
  add_tag_ids?: number[];
  /** Tags to take off the card, keeping its other tags. */
  remove_tag_ids?: number[];
}

export interface UnconfirmedField {
  field: string;
  reason: string;
}

export interface ClientCardUpdateResult {
  text: string;
  structuredContent: {
    location_id: number;
    client_id: number;
    /** `read_back` when the card was read after the edit, else `none`. */
    verified_by: 'read_back' | 'none';
    confirmed_fields: string[];
    unconfirmed_fields: UnconfirmedField[];
  };
  /** Not one requested field is confirmed. */
  nothingConfirmed: boolean;
  /** At least one custom field is not confirmed. */
  customFieldsUnconfirmed: boolean;
  /** What Altegio answered when the card could not be read back. */
  failure?: ApiFailure;
}

// ========== reasons, in our own words ==========

const NAME_PARTS_REASON =
  'The API drops a surname or patronymic change unless the signed-in user may edit client surnames and patronymics and the location shows these fields.';

const REASONS: Readonly<Record<string, string>> = {
  surname: NAME_PARTS_REASON,
  patronymic: NAME_PARTS_REASON,
  comment:
    'The API drops a card note change unless the signed-in user may edit the client card comment.',
  phone:
    'The card read back shows another number: the API ignores a phone change unless the signed-in user may see client phones.',
  email:
    'The API ignores an email change unless the signed-in user may see client phones.',
  tags: 'The API drops tag ids that do not belong to this location; clients_get_card shows the tags the card holds now.',
};

const CUSTOM_FIELD_REASON =
  'The API stores none of a call’s custom fields when one key is not a client custom field of this location or one value does not fit its field (a number, a YYYY-MM-DD date, a YYYY-MM-DD HH:MM:SS date-time, one of a select’s options), and still answers success. A card that shows no custom fields at all may mean the user cannot read them.';

const DEFAULT_REASON =
  'The API accepted the edit, but the card read back holds another value.';

const UNSEEN_CLEAR_REASON =
  'The card showed no value here before the edit either, so the clear cannot be confirmed: the field was empty already, or the signed-in user cannot see it.';

const UNSEEN_CUSTOM_CLEAR_REASON =
  'The card showed no value for this key before the edit either, so the clear cannot be confirmed: it was empty already, the key is not a client custom field of this location, or the signed-in user cannot read custom fields.';

// ========== comparisons ==========

function trimmed(value: string | null | undefined): string {
  return (value ?? '').trim();
}

const digits = (value: string | null | undefined) =>
  (value ?? '').replace(/\D/g, '');

/** The read masks a phone the user may not see: middle digits become `X`. */
const MASKED = /[X*]/;

/** The same number, allowing for a country code the API adds or drops. */
function samePhone(requested: string, observed: string | null): boolean {
  const want = digits(requested);
  const have = digits(observed);
  if (!want || !have || MASKED.test(observed ?? '')) return false;
  if (want === have) return true;
  return (
    want.length >= 10 &&
    have.length >= 10 &&
    want.slice(-10) === have.slice(-10)
  );
}

function sameBirthDate(requested: string, observed: string | null): boolean {
  const have = trimmed(observed);
  if (requested === '') return have === '' || /^0{4}-0{2}-0{2}/.test(have);
  return have.slice(0, 10) === requested;
}

function isEmptyValue(value: unknown): boolean {
  return (
    value === null ||
    value === undefined ||
    (typeof value === 'string' && value.trim() === '') ||
    (Array.isArray(value) && value.length === 0)
  );
}

/** Text equal after trimming, or the same number however it is spelled. */
function sameScalar(requested: string | number, observed: unknown): boolean {
  if (typeof observed !== 'string' && typeof observed !== 'number') {
    return false;
  }
  const want = String(requested).trim();
  const have = String(observed).trim();
  if (want === have) return true;
  if (want === '' || have === '') return false;
  const a = Number(want);
  const b = Number(have);
  return Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) < 1e-9;
}

function sameCustomValue(
  requested: Exclude<ClientCustomFieldValue, null>,
  observed: unknown
): boolean {
  if (Array.isArray(requested)) {
    const have = Array.isArray(observed) ? observed : [observed];
    return (
      have.length === requested.length &&
      requested.every((want) => have.some((item) => sameScalar(want, item)))
    );
  }
  if (Array.isArray(observed)) {
    return observed.length === 1 && sameScalar(requested, observed[0]);
  }
  return sameScalar(requested, observed);
}

function sameIdSet(a: readonly number[], b: readonly number[]): boolean {
  const left = new Set(a);
  const right = new Set(b);
  return left.size === right.size && [...left].every((id) => right.has(id));
}

function tagIdsOf(card: ClientCard): number[] {
  return card.tags
    .map((tag) => tag.id)
    .filter((id): id is number => id !== null);
}

interface FieldCheck {
  field: string;
  stored: boolean;
  /** Overrides the field's usual reason when it is not confirmed. */
  reason?: string;
}

/**
 * A clear of a field the read can hide — shown empty without the right to see
 * it, or absent when a custom-field key is unknown — is confirmed only by a
 * visible change: a value before the edit and none after it. An empty read on
 * its own proves nothing.
 */
function clearCheck(
  field: string,
  before: unknown,
  after: unknown,
  unseenReason = UNSEEN_CLEAR_REASON
): FieldCheck {
  if (isEmptyValue(before)) {
    return { field, stored: false, reason: unseenReason };
  }
  return { field, stored: isEmptyValue(after) };
}

/** A field the read can hide: cleared, or set to a value read back. */
function hiddenTextCheck(
  field: string,
  requested: string,
  before: string | null,
  after: string | null,
  same: (a: string, b: string) => boolean = (a, b) => a === b
): FieldCheck {
  if (trimmed(requested) === '') return clearCheck(field, before, after);
  return { field, stored: same(trimmed(requested), trimmed(after)) };
}

/**
 * Whether `after` holds what `changes` asked for, per requested field.
 * `before` is the card read just ahead of the edit.
 */
function checkFields(
  changes: ClientCardChanges,
  after: ClientCard,
  before: ClientCard
): FieldCheck[] {
  const checks: FieldCheck[] = [];
  const check = (field: string, stored: boolean) =>
    checks.push({ field, stored });

  if (changes.name !== undefined)
    check('name', trimmed(changes.name) === trimmed(after.name));
  for (const field of ['surname', 'patronymic', 'comment'] as const) {
    const requested = changes[field];
    if (requested !== undefined)
      checks.push(
        hiddenTextCheck(field, requested, before[field], after[field])
      );
  }
  if (changes.phone !== undefined)
    check('phone', samePhone(changes.phone, after.phone));
  if (changes.email !== undefined)
    checks.push(
      hiddenTextCheck(
        'email',
        changes.email,
        before.email,
        after.email,
        (a, b) => a.toLowerCase() === b.toLowerCase()
      )
    );
  if (changes.gender !== undefined)
    check('gender', changes.gender === after.gender);
  if (changes.importance !== undefined)
    check('importance', changes.importance === after.importance);
  if (changes.discount !== undefined)
    check(
      'discount',
      after.discount !== null &&
        Math.abs(changes.discount - after.discount) < 0.005
    );
  if (changes.loyalty_card_number !== undefined)
    check(
      'loyalty_card_number',
      trimmed(changes.loyalty_card_number) ===
        trimmed(after.loyalty_card_number)
    );
  if (changes.birth_date !== undefined)
    check('birth_date', sameBirthDate(changes.birth_date, after.birth_date));
  if (changes.sms_birthday_greeting !== undefined)
    check(
      'sms_birthday_greeting',
      changes.sms_birthday_greeting === after.sms_birthday_greeting
    );
  if (changes.sms_excluded_from_campaigns !== undefined)
    check(
      'sms_excluded_from_campaigns',
      changes.sms_excluded_from_campaigns === after.sms_excluded_from_campaigns
    );
  if (changes.tag_ids !== undefined)
    check('tags', sameIdSet(changes.tag_ids, tagIdsOf(after)));
  for (const [key, value] of Object.entries(changes.custom_fields ?? {})) {
    const field = `custom_fields.${key}`;
    checks.push(
      isEmptyValue(value) || value === null
        ? clearCheck(
            field,
            before.custom_fields[key],
            after.custom_fields[key],
            UNSEEN_CUSTOM_CLEAR_REASON
          )
        : { field, stored: sameCustomValue(value, after.custom_fields[key]) }
    );
  }
  return checks;
}

function reasonFor(field: string): string {
  if (field.startsWith('custom_fields.')) return CUSTOM_FIELD_REASON;
  return REASONS[field] ?? DEFAULT_REASON;
}

// ========== the use case ==========

/** The requested card changes: the input without its address and tag edits. */
function requestedChanges(input: ClientCardUpdateInput): ClientCardChanges {
  const changes: Record<string, unknown> = { ...input };
  for (const key of [
    'location_id',
    'client_id',
    'add_tag_ids',
    'remove_tag_ids',
  ]) {
    delete changes[key];
  }
  return changes as ClientCardChanges;
}

/**
 * The canonical changes of the input, with tag additions and removals
 * resolved against the stored set. The edit replaces the whole set, so a tag
 * someone else puts on the card between this read and the edit is lost; the
 * window is one request long.
 */
function changesOf(
  input: ClientCardUpdateInput,
  current: ClientCard
): ClientCardChanges {
  const changes = requestedChanges(input);
  const add = input.add_tag_ids;
  const remove = input.remove_tag_ids;
  if (add !== undefined || remove !== undefined) {
    const removed = new Set(remove ?? []);
    const tags = new Set(
      [...tagIdsOf(current), ...(add ?? [])].filter((id) => !removed.has(id))
    );
    changes.tag_ids = [...tags];
  }
  return changes;
}

function validate(input: ClientCardUpdateInput): void {
  if (
    input.tag_ids !== undefined &&
    (input.add_tag_ids !== undefined || input.remove_tag_ids !== undefined)
  ) {
    throw new ClientsInputError(
      'Pass either tag_ids (the whole tag set) or add_tag_ids / remove_tag_ids (changes to the current set), not both.'
    );
  }
  const overlap = (input.add_tag_ids ?? []).filter((id) =>
    (input.remove_tag_ids ?? []).includes(id)
  );
  if (overlap.length > 0) {
    throw new ClientsInputError(
      `Tag ${overlap.join(', ')} is both in add_tag_ids and in remove_tag_ids; keep it in one of them.`
    );
  }
  const requested: Record<string, unknown> = {
    ...requestedChanges(input),
    add_tag_ids: input.add_tag_ids,
    remove_tag_ids: input.remove_tag_ids,
  };
  const named = Object.entries(requested).filter(
    ([key, value]) =>
      value !== undefined &&
      !(key === 'custom_fields' && Object.keys(value as object).length === 0)
  );
  if (named.length === 0) {
    throw new ClientsInputError(
      'Nothing to change: pass at least one card field, tag change or custom field.'
    );
  }
}

export async function updateClientCard(
  client: AltegioClient,
  input: ClientCardUpdateInput
): Promise<ClientCardUpdateResult> {
  validate(input);
  const api = new V1ClientsAdapter(httpFromClient(client));
  const where = { location_id: input.location_id, client_id: input.client_id };

  // Read first: the edit needs the stored name and phone, tag additions and
  // removals apply to the stored set, and a deleted client answers 404 here
  // instead of being restored by the edit.
  const current = await api.getClientCard(where);
  const changes = changesOf(input, current);
  await api.updateClientCard({ ...where, changes, current });

  let card: ClientCard | null = null;
  let readFailure: ApiFailure | undefined;
  try {
    card = await api.getClientCard(where);
  } catch (error) {
    noteWriteOutcomeUnknown();
    readFailure = failureOf(error);
  }
  const notRead =
    'The edit was sent, but the card could not be read back to confirm it.';

  const checks = card
    ? checkFields(changes, card, current)
    : checkFields(changes, current, current).map(({ field }) => ({
        field,
        stored: false,
        reason: readFailure ? failureText(notRead, readFailure) : notRead,
      }));
  const confirmed = checks.filter((c) => c.stored).map((c) => c.field);
  const unconfirmed: UnconfirmedField[] = checks
    .filter((c) => !c.stored)
    .map(({ field, reason }) => ({
      field,
      reason: reason ?? reasonFor(field),
    }));

  const lines = [
    `Client ${input.client_id} at location ${input.location_id}: edit sent.`,
  ];
  if (confirmed.length > 0) {
    lines.push(`Confirmed by reading the card back: ${confirmed.join(', ')}.`);
  }
  if (unconfirmed.length > 0) {
    lines.push(
      'Not confirmed — do not report these as changed:',
      ...unconfirmed.map(({ field, reason }) => `- ${field}: ${reason}`)
    );
  }

  return {
    text: lines.join('\n'),
    structuredContent: {
      ...where,
      verified_by: card ? 'read_back' : 'none',
      confirmed_fields: confirmed,
      unconfirmed_fields: unconfirmed,
    },
    nothingConfirmed: confirmed.length === 0,
    // Unread, the card says nothing about the keys that were sent.
    customFieldsUnconfirmed:
      card !== null &&
      unconfirmed.some(({ field }) => field.startsWith('custom_fields.')),
    ...(readFailure ? { failure: readFailure } : {}),
  };
}
