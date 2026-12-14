/**
 * `clients_update`: a partial card edit through the V1 `PUT /client`, proved
 * by reading the card back.
 *
 * The V1 edit refuses a body without `name` (and `phone` for a user who may
 * see phones), keeps every omitted field, replaces the whole tag set when
 * `labels` is sent, and answers success for custom fields it did not store.
 * These tests pin the wire body the tool builds and the per-field report it
 * gives, over a fake transport that records every request.
 */
import { Ajv2020 } from 'ajv/dist/2020.js';
import type { AltegioClient } from '../../providers/altegio-client.js';
import { clientsUpdateTool } from '../definitions/clients.tools.js';
import { LEGACY_TOOL_ALIASES } from '../legacy-aliases.js';

interface Recorded {
  method: string;
  path: string;
  body?: Record<string, unknown>;
}

/** The stored card as the V1 read returns it (synthetic data). */
function storedCard(overrides: Record<string, unknown> = {}) {
  return {
    id: 16,
    name: 'James',
    surname: 'Smith',
    patronymic: '',
    phone: '13155550178',
    email: 'j.smith@example.test',
    categories: [
      { id: 3, title: 'VIP', color: '#e8d313' },
      { id: 4, title: 'Regular', color: '#0f0f0f' },
    ],
    sex_id: 1,
    importance_id: 3,
    discount: 10,
    card: '123456789',
    birth_date: '1990-05-01',
    comment: 'regular',
    sms_check: 1,
    sms_not: 0,
    spent: 71842,
    balance: -200,
    visits: 34,
    last_change_date: '2026-02-01T12:00:00-0500',
    custom_fields: { vip_note: 'prefers mornings' },
    ...overrides,
  };
}

type Reply = { status: number; body: unknown };
const ok = (data: unknown): Reply => ({
  status: 200,
  body: { success: true, data, meta: [] },
});

/**
 * A transport that answers the card reads in order (before, after) and the
 * edit with `edit`, recording every request.
 */
function fakeClient(reads: Reply[], edit: Reply = ok(storedCard())) {
  const calls: Recorded[] = [];
  const queue = [...reads];
  const client = {
    isAuthenticated: () => true,
    apiRequest: async (path: string, init?: RequestInit) => {
      const method = (init?.method as string) ?? 'GET';
      calls.push({
        method,
        path,
        ...(typeof init?.body === 'string'
          ? { body: JSON.parse(init.body) as Record<string, unknown> }
          : {}),
      });
      const reply = method === 'PUT' ? edit : queue.shift();
      if (!reply) throw new Error(`unexpected ${method} ${path}`);
      return new Response(JSON.stringify(reply.body), {
        status: reply.status,
      });
    },
  } as unknown as AltegioClient;
  return { client, calls };
}

const run = (client: AltegioClient, args: Record<string, unknown>) =>
  clientsUpdateTool.createHandler(client)({
    location_id: 1313947,
    client_id: 16,
    ...args,
  });

const content = (result: { structuredContent?: unknown }) =>
  result.structuredContent as {
    confirmed_fields: string[];
    unconfirmed_fields: Array<{ field: string; reason: string }>;
    verified_by: string;
    next_step: unknown;
  };
const text = (result: { content: Array<{ text?: string }> }) =>
  result.content.map((block) => block.text ?? '').join('\n');
const edits = (calls: Recorded[]) => calls.filter((c) => c.method === 'PUT');

function expectOutputContract(result: { structuredContent?: unknown }) {
  const validate = new Ajv2020({ strict: false, allErrors: true }).compile(
    clientsUpdateTool.toMcpTool().outputSchema!
  );
  if (!validate(result.structuredContent))
    throw new Error(JSON.stringify(validate.errors, null, 2));
}

describe('clients_update', () => {
  it('edits one custom field, sending the stored name and phone and nothing else', async () => {
    const { client, calls } = fakeClient([
      ok(storedCard()),
      ok(
        storedCard({
          custom_fields: { vip_note: 'prefers mornings', 'test-field': '42' },
        })
      ),
    ]);
    const result = await run(client, {
      custom_fields: { 'test-field': '42' },
    });

    expect(result.isError).toBeUndefined();
    expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual([
      'GET /client/1313947/16',
      'PUT /client/1313947/16',
      'GET /client/1313947/16',
    ]);
    // No `labels`: sent, it would replace the whole tag set.
    expect(edits(calls)[0]!.body).toEqual({
      name: 'James',
      phone: '13155550178',
      custom_fields: { 'test-field': '42' },
    });
    expect(content(result)).toMatchObject({
      verified_by: 'read_back',
      confirmed_fields: ['custom_fields.test-field'],
      unconfirmed_fields: [],
    });
    expect(JSON.stringify(content(result).next_step)).toContain(
      'clients_get_card'
    );
    expectOutputContract(result);
  });

  it('translates canonical fields to the V1 wire names', async () => {
    const after = storedCard({
      name: 'Jim',
      sex_id: 2,
      importance_id: 1,
      discount: 15,
      card: 'A-77',
      birth_date: '1991-02-03',
      sms_check: 0,
      sms_not: 1,
      categories: [{ id: 5, title: 'New', color: '#000' }],
    });
    const { client, calls } = fakeClient([ok(storedCard()), ok(after)]);
    const result = await run(client, {
      name: 'Jim',
      gender: 'female',
      importance: 'bronze',
      discount: 15,
      loyalty_card_number: 'A-77',
      birth_date: '1991-02-03',
      sms_birthday_greeting: false,
      sms_excluded_from_campaigns: true,
      tag_ids: [5],
    });

    expect(edits(calls)[0]!.body).toEqual({
      name: 'Jim',
      phone: '13155550178',
      sex_id: 2,
      importance_id: 1,
      discount: 15,
      card: 'A-77',
      birth_date: '1991-02-03',
      sms_check: 0,
      sms_not: 1,
      labels: [5],
    });
    expect(content(result).unconfirmed_fields).toEqual([]);
    expect(content(result).confirmed_fields).toEqual([
      'name',
      'gender',
      'importance',
      'discount',
      'loyalty_card_number',
      'birth_date',
      'sms_birthday_greeting',
      'sms_excluded_from_campaigns',
      'tags',
    ]);
  });

  it('adds and removes tags against the stored set', async () => {
    const { client, calls } = fakeClient([
      ok(storedCard()),
      ok(
        storedCard({
          categories: [
            { id: 3, title: 'VIP', color: '#e8d313' },
            { id: 9, title: 'Birthday', color: '#fff' },
          ],
        })
      ),
    ]);
    const result = await run(client, { add_tag_ids: [9], remove_tag_ids: [4] });

    expect(edits(calls)[0]!.body).toMatchObject({ labels: [3, 9] });
    expect(content(result).confirmed_fields).toEqual(['tags']);
  });

  it('never sends back a phone the user may only see masked', async () => {
    // `phoneHideParts` turns the middle digits into X, or the whole number
    // into XXXX when it does not parse.
    for (const phone of ['+1315XXXX178', 'XXXX']) {
      const masked = storedCard({ phone });
      const { client, calls } = fakeClient([
        ok(masked),
        ok({ ...masked, discount: 20 }),
      ]);
      const result = await run(client, { discount: 20 });

      expect(edits(calls)[0]!.body).toEqual({ name: 'James', discount: 20 });
      expect(content(result).confirmed_fields).toEqual(['discount']);
    }
  });

  it('reports a phone change the API ignored, without echoing any number', async () => {
    const masked = storedCard({
      phone: '+1315XXXX178',
      email: 'XXXXXXX@example.test',
    });
    const { client } = fakeClient([ok(masked), ok(masked)]);
    const result = await run(client, { phone: '+1 315 555 0199', name: 'J' });

    const output = content(result);
    expect(output.unconfirmed_fields.map((f) => f.field)).toEqual([
      'name',
      'phone',
    ]);
    expect(output.unconfirmed_fields[1]!.reason).toContain(
      'may see client phones'
    );
    expect(result.isError).toBe(true);
    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain('5550199');
    expect(serialized).not.toContain('5550178');
    expect(serialized).not.toContain('example.test');
  });

  it('says plainly when the API answered success but stored no custom field', async () => {
    const { client } = fakeClient([ok(storedCard()), ok(storedCard())]);
    const result = await run(client, {
      custom_fields: { 'test-field': 'x', points: 12.5 },
    });

    expect(result.isError).toBe(true);
    const output = content(result);
    expect(output.confirmed_fields).toEqual([]);
    expect(output.unconfirmed_fields.map((f) => f.field)).toEqual([
      'custom_fields.test-field',
      'custom_fields.points',
    ]);
    expect(output.unconfirmed_fields[0]!.reason).toContain(
      'stores none of a call’s custom fields'
    );
    expect(text(result)).toContain('do not report these as changed');
    expect(JSON.stringify(output.next_step)).toContain('list_custom_fields');
    expectOutputContract(result);
  });

  it('confirms what was stored and flags what the API dropped', async () => {
    const { client } = fakeClient([
      ok(storedCard()),
      ok(storedCard({ name: 'Jim' })),
    ]);
    const result = await run(client, { name: 'Jim', surname: 'Doe' });

    expect(result.isError).toBeUndefined();
    expect(content(result).confirmed_fields).toEqual(['name']);
    expect(content(result).unconfirmed_fields).toEqual([
      {
        field: 'surname',
        reason: expect.stringContaining('surnames and patronymics'),
      },
    ]);
  });

  it('compares custom values as the card stores them: numbers, lists, cleared', async () => {
    const { client } = fakeClient([
      ok(storedCard({ custom_fields: { vip_note: 'x', old: 'y' } })),
      ok(storedCard({ custom_fields: { points: 12.5, tags: ['b', 'a'] } })),
    ]);
    const result = await run(client, {
      custom_fields: {
        points: '12.50',
        tags: ['a', 'b'],
        vip_note: null,
        old: '',
      },
    });

    expect(content(result).confirmed_fields).toEqual([
      'custom_fields.points',
      'custom_fields.tags',
      'custom_fields.vip_note',
      'custom_fields.old',
    ]);
  });

  it('confirms a clear only when the card showed a value before it', async () => {
    // The comment right hides the note as '' before and after: the clear
    // proves nothing. An unknown custom-field key is absent either way.
    const hidden = storedCard({ comment: '' });
    const { client } = fakeClient([ok(hidden), ok(hidden)]);
    const result = await run(client, {
      comment: '',
      custom_fields: { 'misspelled-key': null },
    });

    expect(result.isError).toBe(true);
    expect(content(result).unconfirmed_fields).toEqual([
      {
        field: 'comment',
        reason: expect.stringContaining('clear cannot be confirmed'),
      },
      {
        field: 'custom_fields.misspelled-key',
        reason: expect.stringContaining('not a client custom field'),
      },
    ]);
    expect(JSON.stringify(content(result).next_step)).toContain(
      'list_custom_fields'
    );
  });

  it('confirms a clear the card shows, birthday included', async () => {
    const { client, calls } = fakeClient([
      ok(storedCard()),
      ok(storedCard({ comment: '', birth_date: '', email: '' })),
    ]);
    const result = await run(client, {
      comment: '',
      birth_date: '',
      email: '',
    });

    // `""` clears the birthday: the V1 edit stores 0/0/0 for it.
    expect(edits(calls)[0]!.body).toMatchObject({
      comment: '',
      birth_date: '',
      email: '',
    });
    expect(content(result).confirmed_fields).toEqual([
      'comment',
      'email',
      'birth_date',
    ]);
  });

  it('stops after the first read when the client is not found', async () => {
    const { client, calls } = fakeClient([{ status: 404, body: {} }]);
    const result = await run(client, { discount: 5 });

    expect(result.isError).toBe(true);
    // A PUT on a deleted client would restore it; none is sent.
    expect(calls.map((c) => c.method)).toEqual(['GET']);
  });

  it('reports a failed edit without reading the card back', async () => {
    const { client, calls } = fakeClient([ok(storedCard())], {
      status: 500,
      body: {},
    });
    const result = await run(client, { discount: 5 });

    expect(result.isError).toBe(true);
    expect(text(result)).toContain('temporarily unavailable');
    expect(calls.map((c) => c.method)).toEqual(['GET', 'PUT']);
  });

  it('reports every field unconfirmed when the card cannot be read back', async () => {
    const { client } = fakeClient([
      ok(storedCard()),
      { status: 503, body: {} },
    ]);
    const result = await run(client, { discount: 5 });

    expect(result.isError).toBe(true);
    expect(content(result).verified_by).toBe('none');
    expect(content(result).unconfirmed_fields[0]!.reason).toContain(
      'could not be read back'
    );
  });

  it('names the editing rights on 403 and the changed values on 422', async () => {
    const denied = fakeClient([ok(storedCard())], {
      status: 403,
      body: { success: false, meta: { message: 'No' } },
    });
    const refused = await run(denied.client, { discount: 5 });
    expect(refused.isError).toBe(true);
    expect(text(refused)).toContain('cannot edit clients');

    const invalid = fakeClient([ok(storedCard())], {
      status: 422,
      body: {
        success: false,
        meta: { message: 'Phone taken', errors: { phone: ['taken'] } },
      },
    });
    const rejected = await run(invalid.client, { phone: '+13155550111' });
    expect(rejected.isError).toBe(true);
    expect(text(rejected)).toContain('Check the changed values');
    // Nothing was stored, so nothing is read back.
    expect(invalid.calls.map((c) => c.method)).toEqual(['GET', 'PUT']);
  });

  it('refuses before any request when there is nothing to change or tags conflict', async () => {
    for (const args of [
      {},
      { custom_fields: {} },
      { tag_ids: [1], add_tag_ids: [2] },
      { add_tag_ids: [2], remove_tag_ids: [2] },
    ]) {
      const { client, calls } = fakeClient([]);
      const result = await run(client, args);
      expect(result.isError).toBe(true);
      expect(calls).toEqual([]);
    }
  });

  it('refuses an edit of a card with no stored name unless the call names one', async () => {
    const { client, calls } = fakeClient([ok(storedCard({ name: '' }))]);
    const result = await run(client, { discount: 5 });

    expect(result.isError).toBe(true);
    expect(text(result)).toContain('Pass name');
    expect(edits(calls)).toEqual([]);
  });

  it('validates birthdays and custom-field keys before calling the API', async () => {
    const future = new Date(Date.now() + 3 * 86_400_000)
      .toISOString()
      .slice(0, 10);
    for (const args of [
      { birth_date: future },
      { birth_date: '1990-02-30' },
      { custom_fields: { 'bad key!': 'x' } },
      { email: 'not-an-email' },
      { discount: 120 },
    ]) {
      const { client, calls } = fakeClient([]);
      const result = await run(client, args);
      expect(result.isError).toBe(true);
      expect(calls).toEqual([]);
    }
  });

  it('answers the spec operation name with the curated tool', () => {
    expect(LEGACY_TOOL_ALIASES.update_client).toEqual(['clients_update']);
  });
});
