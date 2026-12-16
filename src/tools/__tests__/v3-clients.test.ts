/**
 * `clients_lookup` over API v3. Altegio sends the phone with every row the
 * token may see, so withholding it unless asked is this server's own work.
 */
import { clientsLookupTool } from '../definitions/index.js';
import type { DefinedTool } from '../factory.js';
import { callV3Tool } from './helpers/v3.js';

const tool = clientsLookupTool as DefinedTool;
const PHONE = '+13155550178';
const EMAIL = 'ann@example.test';
const ann = {
  id: 5,
  object: 'client',
  name: 'Ann',
  surname: 'Smith',
  patronymic: null,
  phone: PHONE,
  additional_phone: '+13155550190',
  email: EMAIL,
  comment: 'Prefers mornings',
  redacted_fields: [] as string[],
};
const list = (data: unknown[], next_cursor: string | null = null) => ({
  body: { object: 'list', has_more: next_cursor !== null, next_cursor, data },
});
const look = (args: Record<string, unknown>, reply = list([ann])) =>
  callV3Tool(tool, { location_id: 1, query: 'Ann', ...args }, [reply]);

it('sends query and limit only', async () => {
  const { sent } = await look({});

  expect(sent.map(({ method, url }) => `${method} ${url}`)).toEqual([
    'GET https://api.example.test/api/v3/locations/1/clients?query=Ann&limit=7',
  ]);
});

it('never returns a phone that was not asked for', async () => {
  const { result } = await look({});

  expect(result.structuredContent).toEqual({
    location_id: 1,
    query: 'Ann',
    contacts_included: false,
    items: [{ id: 5, name: 'Ann', surname: 'Smith', patronymic: null }],
    pagination: {
      page_size: 7,
      returned: 1,
      has_more: false,
      next_cursor: null,
    },
    next_step: expect.stringContaining('clients_get_card') as string,
  });
  const everything = JSON.stringify(result);
  for (const secret of [PHONE, '13155550190', EMAIL, 'Prefers mornings']) {
    expect(everything).not.toContain(secret);
  }
  expect(result.content[0]?.text).toContain('client 5 name: Ann Smith');
  expect(result.content[0]?.text).toContain('include_contacts');
});

it('returns the phone and redacted_fields when asked', async () => {
  const { result } = await look({ include_contacts: true });

  expect(result.structuredContent).toMatchObject({
    contacts_included: true,
    items: [{ id: 5, phone: PHONE, redacted_fields: [] }],
  });
  expect(result.content[0]?.text).toContain(PHONE);
  // Only the phone was asked for.
  expect(JSON.stringify(result)).not.toContain(EMAIL);
  expect(JSON.stringify(result)).not.toContain('13155550190');
});

it('tells a withheld phone from a missing one', async () => {
  const { result } = await look(
    { include_contacts: true },
    list([
      {
        ...ann,
        surname: null,
        phone: null,
        redacted_fields: ['phone', 'additional_phone', 'email', 'surname'],
      },
      { ...ann, id: 6, phone: null },
    ])
  );

  expect(result.structuredContent).toMatchObject({
    items: [
      { id: 5, phone: null, redacted_fields: ['phone', 'surname'] },
      { id: 6, phone: null, redacted_fields: [] },
    ],
  });
  expect(result.content[0]?.text).toContain(
    'Altegio withheld the phone of client(s) 5: the signed-in user has no right to see it.'
  );
});

it('shows a client without a name', async () => {
  const { result } = await look(
    {},
    list([{ ...ann, name: null, surname: null }])
  );

  expect(result.isError).toBeUndefined();
  expect(result.content[0]?.text).toContain('- Client 5 · no name');
  expect(result.content[0]?.text).not.toContain('null');
  expect(result.structuredContent).toMatchObject({
    items: [{ id: 5, name: null }],
  });
});

it('continues by cursor and still says how to open a card', async () => {
  const { result, sent } = await look(
    { limit: 2, cursor: 'abc' },
    list([ann], 'next')
  );

  expect(Object.fromEntries(new URL(sent[0]!.url).searchParams)).toEqual({
    query: 'Ann',
    limit: '2',
    cursor: 'abc',
  });
  expect(result.structuredContent).toMatchObject({
    pagination: { page_size: 2, has_more: true, next_cursor: 'next' },
  });
  const next = (result.structuredContent as { next_step: string }).next_step;
  expect(next).toContain('clients_get_card');
  expect(next).toContain('cursor=next');
});

it('does not let an unlucky query pass for a client who is not there', async () => {
  const { result } = await look({ query: ' Ann Smith ' }, list([]));

  expect(result.isError).toBeUndefined();
  // "Ann Smith" misses a card that keeps the two apart, and a user who may
  // not see surnames never matches one.
  expect(result.content[0]?.text).toContain(
    'No client matched, which does not prove there is none'
  );
  expect(result.content[0]?.text).toContain('try the first name alone');
  expect(result.structuredContent).toMatchObject({
    query: 'Ann Smith',
    items: [],
    next_step: expect.stringContaining('only the first name') as string,
  });
});

it('ends a search on an empty last page without new advice', async () => {
  const { result } = await look({ cursor: 'abc' }, list([]));

  expect(result.content[0]?.text).toBe(
    'No more items: this page is empty and the last one.'
  );
  expect(result.structuredContent).toMatchObject({ next_step: null });
});

it('tells a withheld surname from a missing one without asking for contacts', async () => {
  const { result } = await look(
    {},
    list([
      { ...ann, surname: null, redacted_fields: ['phone', 'surname'] },
      { ...ann, id: 6, surname: null },
    ])
  );

  expect(result.content[0]?.text).toContain(
    'Altegio withheld the surname of client(s) 5: the signed-in user has no right to see it.'
  );
  expect(result.content[0]?.text).not.toContain('withheld the phone');
});

it.each([{ query: '   ' }, { query: 'a'.repeat(256) }, { limit: 26 }])(
  'refuses %j without a request',
  async (args) => {
    const { result, sent } = await callV3Tool(
      tool,
      { location_id: 1, query: 'Ann', ...args },
      []
    );

    expect(result.isError).toBe(true);
    expect(sent).toEqual([]);
  }
);

it('promises only what v3 does', () => {
  const { description } = tool.toMcpTool();

  expect(description).toContain(
    'Typeahead: client ids and names for a fragment of the name, surname or patronymic'
  );
  expect(description).not.toContain('walk-ins');
});
