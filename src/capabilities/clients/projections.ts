/**
 * Clients projections — text summaries for the tool results.
 *
 * The structured content is the port DTO (already canonical and budgeted); these
 * helpers build the short human-readable summary that rides next to it. Money is
 * printed in major units, exactly as the API reports it, with no rounding.
 *
 * Two rules hold everywhere in this module:
 *
 *  - Free text belongs to other people. Names, tags, comments, service titles
 *    and contacts were typed by clients and staff, so they are never
 *    interpolated into one of our sentences; they go in the fenced untrusted
 *    block that `withUntrustedBlock` appends, keyed back to our own rows by id
 *    or index.
 *  - Contacts are opt-in. Phone and email are withheld unless the caller asked
 *    for them, matching the "read clients without contacts" access level.
 */
import type {
  ClientCard,
  ClientSegment,
  VisitHistory,
} from '../../api/clients-api.js';
import {
  withUntrustedBlock,
  type UntrustedField,
} from '../../tools/tool-result.js';
import { CONTACTS_WITHHELD_NOTICE } from '../../tools/contacts.js';
import { emptyPageText, pageHeading } from '../../tools/pagination.js';
import type { V3Client } from '../../api/v3/clients.js';
import type { V3Envelope } from '../../api/v3/http.js';

/** Format a major-unit amount, or `n/a` when the API reported nothing. */
export function formatMoney(amount: number | null): string {
  if (amount === null || amount === undefined) return 'n/a';
  return Number.isInteger(amount) ? String(amount) : amount.toFixed(2);
}

export function segmentSummary(
  segment: ClientSegment,
  orderBy: string | undefined,
  showRows: number
): string {
  const lines = [
    `${segment.total_count} client(s) match this filter.`,
    `Showing page ${segment.page} (${segment.rows.length} of up to ${segment.page_size} rows${orderBy ? `, ordered by ${orderBy}` : ''}).`,
  ];
  const shown = segment.rows.slice(0, showRows);
  if (shown.length > 0) {
    lines.push(
      `Client ids on this page: ${shown.map((r) => r.id).join(', ')}.`
    );
  }
  if (segment.rows.length > showRows) {
    lines.push(
      `… ${segment.rows.length - showRows} more in the structured result.`
    );
  }
  if (segment.total_count > segment.page * segment.page_size) {
    lines.push(
      `More pages available: ask for page ${segment.page + 1} to continue.`
    );
  }

  const names: UntrustedField[] = shown.map((row) => ({
    label: `client ${row.id} name`,
    value: row.name,
  }));
  return withUntrustedBlock(lines.join('\n'), names, { maxChars: 120 });
}

export function cardSummary(
  card: ClientCard,
  options: { includeContacts?: boolean } = {}
): string {
  const lines = [
    `Client id ${card.id}:`,
    `Importance: ${card.importance ?? 'n/a'}, discount: ${card.discount ?? 0}%`,
    `Visits: ${card.visit_count ?? 'n/a'}, total spent: ${formatMoney(card.total_spent)}, client-account balance: ${formatMoney(card.client_account_balance)}`,
    `SMS birthday greeting: ${card.sms_birthday_greeting ? 'on' : 'off'}, excluded from campaigns: ${card.sms_excluded_from_campaigns ? 'yes' : 'no'}`,
  ];
  if (!options.includeContacts) lines.push(CONTACTS_WITHHELD_NOTICE);

  const fields: UntrustedField[] = [
    {
      label: 'name',
      value: [card.name, card.surname].filter(Boolean).join(' '),
    },
    ...(options.includeContacts
      ? [
          { label: 'phone', value: card.phone },
          { label: 'email', value: card.email },
        ]
      : []),
    {
      label: 'tags',
      value: card.tags
        .map((t) => t.title)
        .filter(Boolean)
        .join(', '),
    },
    { label: 'comment', value: card.comment },
  ];
  return withUntrustedBlock(lines.join('\n'), fields);
}

export function visitHistorySummary(history: VisitHistory): string {
  if (history.items.length === 0) {
    return 'No visits found for this client and filter.';
  }
  const shown = history.items.slice(0, 15);
  const lines = [`${history.items.length} visit item(s) on this page:`];
  const detail: UntrustedField[] = [];

  shown.forEach((item, index) => {
    const ref = index + 1;
    lines.push(
      `- [${ref}] ${item.date ?? 'n/a'} [${item.outcome ?? 'sale'}] · sold ${formatMoney(item.total_cost)}, paid ${formatMoney(item.total_paid)}`
    );
    const what =
      item.services.length > 0
        ? item.services
            .map((s) => s.title)
            .filter(Boolean)
            .join(', ')
        : item.products
            .map((p) => p.title)
            .filter(Boolean)
            .join(', ');
    detail.push({ label: `[${ref}] items`, value: what });
    detail.push({
      label: `[${ref}] team member`,
      value: item.team_member_name,
    });
  });

  if (history.has_more) {
    lines.push(
      `More visits before this page: pass date_to=${history.next_to ?? '(pagination.next_date_to)'} to continue.`
    );
  }
  return withUntrustedBlock(lines.join('\n'), detail, { maxChars: 200 });
}

/** The fields of a looked-up client Altegio may withhold from the caller. */
export const LOOKUP_FIELDS = ['phone', 'surname', 'patronymic'] as const;

/** `page` is as Altegio sent it: a phone in it is shown only when asked for. */
export function lookupSummary(
  page: V3Envelope<V3Client>,
  options: { includeContacts?: boolean; cursor?: string | undefined } = {}
): string {
  const rows = page.data;
  if (rows.length === 0) {
    return emptyPageText(
      'No client matched, which does not prove there is none: each name field is matched on its own, and the surname only when the signed-in user may see surnames. If the query holds a full name or a surname, try the first name alone.',
      page,
      options.cursor
    );
  }
  const fullName = (row: V3Client) =>
    [row.name, row.surname, row.patronymic].filter(Boolean).join(' ');
  const lines = [
    pageHeading('matching client(s)', page, options.cursor),
    ...rows.map(
      (row) => `- Client ${row.id}${fullName(row) ? '' : ' · no name'}`
    ),
  ];
  for (const field of LOOKUP_FIELDS) {
    if (field === 'phone' && !options.includeContacts) continue;
    const ids = rows
      .filter((row) => row.redacted_fields.includes(field))
      .map((row) => row.id);
    if (ids.length > 0) {
      lines.push(
        `Altegio withheld the ${field} of client(s) ${ids.join(', ')}: the signed-in user has no right to see it.`
      );
    }
  }
  if (!options.includeContacts) lines.push(CONTACTS_WITHHELD_NOTICE);

  const fields: UntrustedField[] = rows.flatMap((row) => [
    { label: `client ${row.id} name`, value: fullName(row) },
    ...(options.includeContacts
      ? [{ label: `client ${row.id} phone`, value: row.phone }]
      : []),
  ]);
  return withUntrustedBlock(lines.join('\n'), fields, { maxChars: 120 });
}
