/**
 * V1 adapter for the `ClientsApi` port.
 *
 * Implements the canonical port against the v1 client endpoints, translating the
 * legacy fields (`spent`, `balance`, `visits`, `gender_id`, `importance_id`,
 * `categories`, `card`, `attendance`, `fullname`) into canonical DTOs. The
 * legacy filter dialect is built in `../../capabilities/clients/filters.ts`; the
 * legacy enum codes are mapped through `../../capabilities/clients/vocabulary.ts`.
 */
import type { AltegioHttp } from '../altegio-http.js';
import { callClients, callEnveloped } from './clients-http.js';
import { buildFilterPayload } from '../../capabilities/clients/filters.js';
import { ClientsInputError } from '../../capabilities/clients/errors.js';
import {
  GENDER_FROM_CODE,
  GENDER_TO_CODE,
  IMPORTANCE_FROM_CODE,
  IMPORTANCE_TO_CODE,
  OUTCOME_FROM_ATTENDANCE_CODE,
  OUTCOME_TO_ATTENDANCE_CODE,
  OUTCOME_TO_RECORD_CODE,
  PAYMENT_STATUS_FROM_WIRE,
  PAYMENT_STATUS_TO_WIRE,
  SORT_FIELD_TO_WIRE,
} from '../../capabilities/clients/vocabulary.js';
import type {
  ClientCard,
  ClientCardChanges,
  ClientProfile,
  ClientProfilesPage,
  ClientProfilesQuery,
  ClientLookupQuery,
  ClientLookupRow,
  ClientReactivationQuery,
  ClientReactivationSegment,
  ClientReport,
  ClientSegment,
  ClientSegmentRow,
  ClientsApi,
  ClientSearchQuery,
  Gender,
  Importance,
  VisitHistory,
  VisitHistoryItem,
  VisitHistoryQuery,
  VisitPaymentStatus,
} from '../clients-api.js';

// ========== small coercions ==========

function asNumber(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

function asString(value: unknown): string | null {
  if (typeof value === 'string') return value;
  if (typeof value === 'number') return String(value);
  return null;
}

/** Read the local calendar date prefix from a v1 date/time value. */
function asLocalDate(value: unknown): string | null {
  const text = asString(value);
  const match = text?.match(/^(\d{4}-\d{2}-\d{2})(?:\D|$)/);
  return match?.[1] ?? null;
}

/** Read a v1 boolean flag stored as 0/1 (or a real boolean). */
function asFlag(value: unknown): boolean | null {
  if (typeof value === 'boolean') return value;
  const n = asNumber(value);
  return n === null ? null : n !== 0;
}

function genderFromCode(value: unknown): Gender | null {
  const n = asNumber(value);
  return n === null ? null : (GENDER_FROM_CODE[n] ?? null);
}

function importanceFromCode(value: unknown): Importance | null {
  const n = asNumber(value);
  return n === null ? null : (IMPORTANCE_FROM_CODE[n] ?? null);
}

function cardFromWire(card: Record<string, unknown>, id: number): ClientCard {
  const tagsRaw = Array.isArray(card.categories) ? card.categories : [];
  const tags = tagsRaw
    .filter((t): t is Record<string, unknown> => !!t && typeof t === 'object')
    .map((t) => ({
      id: asNumber(t.id),
      title: asString(t.title),
      color: asString(t.color),
    }));
  const customFields =
    card.custom_fields &&
    typeof card.custom_fields === 'object' &&
    !Array.isArray(card.custom_fields)
      ? (card.custom_fields as Record<string, unknown>)
      : {};
  return {
    id,
    name: asString(card.name),
    surname: asString(card.surname),
    patronymic: asString(card.patronymic ?? card.middle_name),
    phone: asString(card.phone),
    email: asString(card.email),
    gender: genderFromCode(card.sex_id ?? card.gender_id),
    importance: importanceFromCode(card.importance_id),
    discount: asNumber(card.discount),
    loyalty_card_number: asString(card.card),
    birth_date: asString(card.birth_date),
    comment: asString(card.comment),
    total_spent: asNumber(card.spent),
    client_account_balance: asNumber(card.balance),
    visit_count: asNumber(card.visits),
    sms_birthday_greeting: asFlag(card.sms_check),
    sms_excluded_from_campaigns: asFlag(card.sms_not),
    tags,
    custom_fields: customFields,
    last_changed_at: asString(card.last_change_date),
  };
}

/**
 * Canonical card changes as the V1 edit takes them. Only what the caller set
 * goes out: an absent field is kept by the source, while `""` clears most text
 * fields, so nothing is filled in here that the caller did not ask for.
 */
function cardChangesToWire(
  changes: ClientCardChanges
): Record<string, unknown> {
  const wire: Record<string, unknown> = {};
  for (const key of [
    'name',
    'surname',
    'patronymic',
    'phone',
    'email',
    'discount',
    'birth_date',
    'comment',
    'custom_fields',
  ] as const) {
    if (changes[key] !== undefined) wire[key] = changes[key];
  }
  if (changes.loyalty_card_number !== undefined)
    wire.card = changes.loyalty_card_number;
  if (changes.gender !== undefined)
    wire.sex_id = GENDER_TO_CODE[changes.gender];
  if (changes.importance !== undefined)
    wire.importance_id = IMPORTANCE_TO_CODE[changes.importance];
  if (changes.sms_birthday_greeting !== undefined)
    wire.sms_check = changes.sms_birthday_greeting ? 1 : 0;
  if (changes.sms_excluded_from_campaigns !== undefined)
    wire.sms_not = changes.sms_excluded_from_campaigns ? 1 : 0;
  // `labels` replaces the whole tag set; left out, the source keeps the tags.
  if (changes.tag_ids !== undefined) wire.labels = changes.tag_ids;
  return wire;
}

/**
 * The stored phone as the edit can send it back. A user without the right to
 * see client phones reads it masked (middle digits as `X`, or `XXXX`); the
 * source then puts the stored phone in itself and ignores any phone sent, so
 * a mask is never sent back.
 */
function phoneToResend(phone: string | null): string | undefined {
  if (!phone || /[X*]/.test(phone)) return undefined;
  return phone;
}

/**
 * The legacy list reads an absent `paid_max` as 0, which excludes every client
 * with a positive paid amount (observed live: `paid_min` alone answers the
 * whole base). A minimum alone therefore goes out with this explicit ceiling.
 */
const UNBOUNDED_PAID_MAX = Number.MAX_SAFE_INTEGER;

const PROFILE_FILTER_DROPPED =
  'No profiles were returned: the client list answered with profiles outside the requested total-paid range or client ids. ' +
  'The source drops these filters entirely when no client matches them, so most likely no client in this location matches. ' +
  'Widen total_paid_min/total_paid_max or check the client ids; for spend-based segments use clients_search.';

export class V1ClientsAdapter implements ClientsApi {
  constructor(private readonly http: AltegioHttp) {}

  async listClientProfiles(
    query: ClientProfilesQuery
  ): Promise<ClientProfilesPage> {
    const params = new URLSearchParams({
      page: String(query.page),
      count: String(query.page_size),
    });
    if (query.name) params.set('fullname', query.name);
    if (query.phone) params.set('phone', query.phone);
    if (query.email) params.set('email', query.email);
    if (query.loyalty_card_number)
      params.set('card', query.loyalty_card_number);
    for (const id of query.client_ids ?? []) params.append('id[]', String(id));
    const paidFiltered =
      query.total_paid_min !== undefined || query.total_paid_max !== undefined;
    if (query.total_paid_min !== undefined)
      params.set('paid_min', String(query.total_paid_min));
    if (paidFiltered)
      params.set(
        'paid_max',
        String(query.total_paid_max ?? UNBOUNDED_PAID_MAX)
      );
    if (query.changed_after) params.set('changed_after', query.changed_after);
    if (query.changed_before)
      params.set('changed_before', query.changed_before);
    const { data, meta } = await callEnveloped<unknown>(
      this.http,
      `/clients/${query.location_id}?${params.toString()}`,
      { context: 'list client profiles' }
    );
    const totalCount = asNumber(meta.total_count);
    if (
      !Array.isArray(data) ||
      totalCount === null ||
      !Number.isInteger(totalCount) ||
      totalCount < 0
    ) {
      throw new Error(
        'Client profiles source returned an invalid page or total count.'
      );
    }
    const rows: ClientProfile[] = data.map((raw) => {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        throw new Error('Client profiles source returned an invalid row.');
      }
      const row = raw as Record<string, unknown>;
      const id = asNumber(row.id);
      if (id === null || !Number.isInteger(id) || id <= 0) {
        throw new Error(
          'Client profiles source returned a row without a valid id.'
        );
      }
      return {
        ...cardFromWire(row, id),
        display_name: asString(row.display_name),
        total_paid: asNumber(row.paid),
      };
    });
    // The backend turns the paid range (intersected with `id[]`) into an id
    // list and, when that list is empty, drops the id restriction instead of
    // matching nothing: "no client matches" comes back as the unfiltered base.
    // A row outside the requested bounds or ids is that fallback.
    const requestedIds = query.client_ids ? new Set(query.client_ids) : null;
    const { total_paid_min: min, total_paid_max: max } = query;
    for (const row of rows) {
      const paid = row.total_paid;
      if (
        (requestedIds !== null && !requestedIds.has(row.id)) ||
        (paidFiltered && paid === null) ||
        (min !== undefined && paid !== null && paid < min) ||
        (max !== undefined && paid !== null && paid > max)
      ) {
        throw new ClientsInputError(PROFILE_FILTER_DROPPED);
      }
    }
    return {
      total_count: totalCount,
      page: query.page,
      page_size: query.page_size,
      rows,
    };
  }

  async searchClients(query: ClientSearchQuery): Promise<ClientSegment> {
    const payload = buildFilterPayload(query.filters, query.match);
    const body: Record<string, unknown> = {
      page: query.page,
      page_size: query.page_size,
      operation: payload.operation,
      filters: payload.filters,
    };
    if (query.order_by) {
      body.order_by = SORT_FIELD_TO_WIRE[query.order_by];
      body.order_by_direction =
        (query.order_direction ?? 'desc').toUpperCase() === 'ASC'
          ? 'ASC'
          : 'DESC';
    }
    // The backend defaults to id only. Always request name, even when the
    // caller did not specify an advanced field projection.
    body.fields = [...new Set(['id', 'name', ...(query.fields ?? [])])];

    const { data, meta } = await callEnveloped<unknown>(
      this.http,
      `/locations/${query.location_id}/clients/search`,
      { method: 'POST', body, context: 'search the client base' }
    );

    const rows: ClientSegmentRow[] = Array.isArray(data)
      ? data
          .filter(
            (row): row is Record<string, unknown> =>
              !!row && typeof row === 'object'
          )
          .map((row) => {
            const id = asNumber(row.id);
            const name = asString(row.name) ?? '';
            return { ...row, id: id ?? 0, name } as ClientSegmentRow;
          })
      : [];

    const totalCount = asNumber(meta.total_count);
    if (
      totalCount === null ||
      !Number.isInteger(totalCount) ||
      totalCount < 0
    ) {
      throw new Error('Client search source returned no valid total count.');
    }
    return {
      total_count: totalCount,
      page: query.page,
      page_size: query.page_size,
      rows,
    };
  }

  async searchClientReport(
    query: Omit<ClientSearchQuery, 'fields'>
  ): Promise<ClientReport> {
    const segment = await this.searchClients({
      ...query,
      fields: [
        'first_visit_date',
        'last_visit_date',
        'sold_amount',
        'visits_count',
        'discount',
        'deposit_balance',
      ],
    });
    return {
      total_count: segment.total_count,
      page: segment.page,
      page_size: segment.page_size,
      rows: segment.rows.map((row) => ({
        id: row.id,
        name: row.name,
        first_visit_date: asLocalDate(row.first_visit_date),
        last_visit_date: asLocalDate(row.last_visit_date),
        total_spent: asNumber(row.sold_amount),
        visit_count: asNumber(row.visits_count),
        discount: asNumber(row.discount),
        client_account_balance: asNumber(row.deposit_balance),
      })),
    };
  }

  async searchReactivationCandidates(
    query: ClientReactivationQuery
  ): Promise<ClientReactivationSegment> {
    const optional = buildFilterPayload(query.filters, 'all');
    if (query.minimum_total_spent !== undefined) {
      const existing = query.filters.total_spent;
      optional.filters = optional.filters.filter(
        (filter) => filter.type !== 'sold_amount'
      );
      optional.filters.push({
        type: 'sold_amount',
        state: {
          from: Math.max(
            query.minimum_total_spent,
            typeof existing?.from === 'number'
              ? existing.from
              : query.minimum_total_spent
          ),
          ...(existing?.to !== undefined ? { to: existing.to } : {}),
        },
      });
    }

    const body = {
      page: query.page,
      page_size: query.page_size,
      operation: 'AND',
      filters: [
        ...optional.filters,
        {
          type: 'record',
          state: {
            status: { value: [OUTCOME_TO_RECORD_CODE.arrived] },
            created: { to: query.last_visit_on_or_before },
            records_count: { from: query.minimum_historical_visits },
          },
        },
        {
          type: 'record',
          state: {
            status: { value: [OUTCOME_TO_RECORD_CODE.arrived] },
            created: { from: query.inactive_from },
            invert: true,
          },
        },
      ],
      fields: [
        'name',
        'first_visit_date',
        'last_visit_date',
        'visits_count',
        'sold_amount',
        ...(query.include_contacts ? ['phone', 'email'] : []),
      ],
      // Client id is unique, so this remains stable across pages even when
      // several clients share the same last-visit date.
      order_by: 'id',
      order_by_direction: 'ASC',
    };

    const { data, meta } = await callEnveloped<unknown>(
      this.http,
      `/locations/${query.location_id}/clients/search`,
      {
        method: 'POST',
        body,
        context: 'analyze client reactivation candidates',
      }
    );

    const candidates = Array.isArray(data)
      ? data
          .filter(
            (row): row is Record<string, unknown> =>
              !!row && typeof row === 'object' && asNumber(row.id) !== null
          )
          .map((row) => ({
            client_id: asNumber(row.id)!,
            client_name: asString(row.name),
            first_visit_date: asLocalDate(row.first_visit_date),
            last_visit_date: asLocalDate(row.last_visit_date),
            visit_count: asNumber(row.visits_count),
            total_spent: asNumber(row.sold_amount),
            ...(query.include_contacts
              ? {
                  phone: asString(row.phone),
                  email: asString(row.email),
                }
              : {}),
          }))
      : [];

    return {
      total_count: asNumber(meta.total_count) ?? candidates.length,
      page: query.page,
      page_size: query.page_size,
      candidates,
    };
  }

  async getClientCard(query: {
    location_id: number;
    client_id: number;
  }): Promise<ClientCard> {
    const { data } = await callEnveloped<Record<string, unknown>>(
      this.http,
      `/client/${query.location_id}/${query.client_id}`,
      { context: 'read the client card' }
    );
    return cardFromWire(data ?? {}, asNumber(data?.id) ?? query.client_id);
  }

  async updateClientCard(query: {
    location_id: number;
    client_id: number;
    changes: ClientCardChanges;
    current: ClientCard;
  }): Promise<void> {
    const body = cardChangesToWire(query.changes);
    // The V1 edit refuses a body without `name` and, for a user who may see
    // phones, without `phone` (422), although it keeps every other omitted
    // field. Send the stored values so a partial edit stays partial.
    if (body.name === undefined) {
      const name = query.current.name?.trim();
      if (!name) {
        throw new ClientsInputError(
          `Client ${query.client_id} has no name stored, and the API refuses a card edit without one. Pass name in the same call.`
        );
      }
      body.name = name;
    }
    if (body.phone === undefined) {
      const phone = phoneToResend(query.current.phone);
      if (phone !== undefined) body.phone = phone;
    }
    await callEnveloped(
      this.http,
      `/client/${query.location_id}/${query.client_id}`,
      { method: 'PUT', body, context: 'edit the client card', write: true }
    );
  }

  async getVisitHistory(query: VisitHistoryQuery): Promise<VisitHistory> {
    // Every field of this request is required-but-nullable; send them all.
    const body = {
      client_id: query.client_id ?? null,
      client_phone: query.client_phone ?? null,
      from: query.date_from ?? null,
      to: query.date_to ?? null,
      payment_statuses: (query.payment_statuses ?? []).map(
        (status) => PAYMENT_STATUS_TO_WIRE[status]
      ),
      attendance:
        query.outcome !== undefined
          ? OUTCOME_TO_ATTENDANCE_CODE[query.outcome]
          : null,
    };

    const { data, meta } = await callEnveloped<Record<string, unknown>>(
      this.http,
      `/locations/${query.location_id}/clients/visits/search`,
      { method: 'POST', body, context: 'read the client visit history' }
    );

    const records = Array.isArray(data?.records) ? data.records : [];
    const goods = Array.isArray(data?.goods_transactions)
      ? data.goods_transactions
      : [];

    const items: VisitHistoryItem[] = [];
    for (const record of records) {
      if (!record || typeof record !== 'object') continue;
      items.push(visitFromRecord(record as Record<string, unknown>));
    }
    for (const sale of goods) {
      if (!sale || typeof sale !== 'object') continue;
      items.push(visitFromGoods(sale as Record<string, unknown>));
    }

    const cursor =
      meta.dateCursor && typeof meta.dateCursor === 'object'
        ? (meta.dateCursor as Record<string, unknown>)
        : {};
    const next =
      cursor.next && typeof cursor.next === 'object'
        ? (cursor.next as Record<string, unknown>)
        : {};
    const nextFrom = asString(next.from);
    const nextTo = asString(next.to);

    return {
      items,
      next_from: nextFrom,
      next_to: nextTo,
      has_more: Boolean(nextFrom || nextTo),
    };
  }

  async lookupClients(query: ClientLookupQuery): Promise<ClientLookupRow[]> {
    const limit = Math.max(1, Math.min(query.limit ?? 7, 25));
    const params = new URLSearchParams({
      name: query.query,
      limit: String(limit),
    });
    const payload = await callClients(
      this.http,
      `/company/${query.location_id}/clients/autocomplete?${params.toString()}`,
      { context: 'look up a client' }
    );

    // The autocomplete endpoint answers with a raw array (no envelope).
    const rows = Array.isArray(payload)
      ? payload
      : Array.isArray((payload as { data?: unknown })?.data)
        ? (payload as { data: unknown[] }).data
        : [];

    return rows
      .filter(
        (row): row is Record<string, unknown> =>
          !!row && typeof row === 'object'
      )
      .map((row) => ({
        id: asNumber(row.id) ?? 0,
        name: asString(row.fullname) ?? asString(row.name),
        phone: asString(row.phone),
      }))
      .filter((row) => row.id !== 0);
  }
}

// ========== visit-history line helpers ==========

interface LineItem {
  title: string | null;
  cost: number | null;
}

/** Read the service / product lines of a visit and their money and status. */
function readLines(
  raw: unknown,
  costKey: string
): { lines: LineItem[]; cost: number; paid: number; statuses: string[] } {
  const lines: LineItem[] = [];
  let cost = 0;
  let paid = 0;
  const statuses: string[] = [];
  if (Array.isArray(raw)) {
    for (const line of raw) {
      if (!line || typeof line !== 'object') continue;
      const l = line as Record<string, unknown>;
      const lineCost = asNumber(l[costKey]) ?? asNumber(l.cost_to_pay);
      const paidSum = asNumber(l.paid_sum);
      lines.push({ title: asString(l.title), cost: lineCost });
      if (lineCost !== null) cost += lineCost;
      if (paidSum !== null) paid += paidSum;
      const status = asString(l.payment_status);
      if (status) statuses.push(status);
    }
  }
  return { lines, cost, paid, statuses };
}

/** One payment status for the whole visit, when every line agrees. */
function uniformPaymentStatus(statuses: string[]): VisitPaymentStatus | null {
  if (statuses.length === 0) return null;
  const first = statuses[0]!;
  return statuses.every((s) => s === first)
    ? (PAYMENT_STATUS_FROM_WIRE[first] ?? null)
    : null;
}

function teamMemberName(raw: unknown): string | null {
  if (!raw || typeof raw !== 'object') return null;
  return asString((raw as Record<string, unknown>).name);
}

function visitFromRecord(record: Record<string, unknown>): VisitHistoryItem {
  const { lines, cost, paid, statuses } = readLines(
    record.services,
    'cost_to_pay'
  );
  const attendance = asNumber(record.attendance);
  return {
    visit_id: asNumber(record.visit_id) ?? asNumber(record.id),
    date: asString(record.date),
    outcome:
      attendance === null
        ? null
        : (OUTCOME_FROM_ATTENDANCE_CODE[attendance] ?? 'other'),
    payment_status: uniformPaymentStatus(statuses),
    team_member_name: teamMemberName(record.staff),
    services: lines,
    products: [],
    total_cost: lines.length ? cost : null,
    total_paid: statuses.length ? paid : null,
  };
}

function visitFromGoods(sale: Record<string, unknown>): VisitHistoryItem {
  const { lines, cost, paid, statuses } = readLines(sale.goods, 'cost_to_pay');
  return {
    visit_id: asNumber(sale.visit_id) ?? asNumber(sale.id),
    date: asString(sale.date),
    outcome: null,
    payment_status: uniformPaymentStatus(statuses),
    team_member_name: teamMemberName(sale.staff),
    services: [],
    products: lines,
    total_cost: lines.length ? cost : null,
    total_paid: statuses.length ? paid : null,
  };
}
