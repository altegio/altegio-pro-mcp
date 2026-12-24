/**
 * Lists read from API v3: continued by an opaque cursor instead of a page
 * number, and answered with what replaced an argument they no longer take.
 * Hosts keep old tool lists, so an old call has to end in a working one.
 */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { z } from 'zod';
import { listAllV3, listV3, type V3Envelope } from '../../api/v3/http.js';
import { ConfigLoader } from '../../config/schema.js';
import { createServer } from '../../server.js';
import { ToolInputError } from '../../utils/errors.js';
import * as definitions from '../definitions/index.js';
import { defineTool, type DefinedTool } from '../factory.js';
import {
  cursorCollectionSchema,
  cursorInput,
  cursorPagination,
  emptyPageText,
  pageHeading,
  refuseCursorWithId,
} from '../pagination.js';
import { v3Mapping } from '../api-mapping.js';
import { callV3Tool, withV3Client, type Reply } from './helpers/v3.js';

const page = (
  ids: number[],
  next_cursor: string | null = null
): Required<Pick<Reply, 'body'>> => ({
  body: {
    object: 'list',
    has_more: next_cursor !== null,
    next_cursor,
    data: ids.map((id) => ({ id })),
  },
});

/** A cursor list that once took `title` and a page number. */
const listTool = () =>
  defineTool({
    name: 'demo_list',
    category: 'Demo',
    description: 'Demo.',
    annotations: { readOnlyHint: true },
    retired: { title: 'Pass name instead.' },
    input: z.object({
      location_id: z.number().int().positive(),
      position_id: z.number().int().positive().optional(),
      name: z.string().optional(),
      ...cursorInput,
    }),
    outputSchema: cursorCollectionSchema({ type: 'object' }),
    handler: async ({ input, client }) => {
      refuseCursorWithId(input, 'position_id');
      const rows: V3Envelope<{ id: number }> = await listV3(
        client,
        'listPositions',
        {
          path: { location_id: input.location_id },
          query: { limit: input.page_size, cursor: input.cursor },
        },
        'list positions'
      );
      return {
        text: `${rows.data.length} rows`,
        structuredContent: {
          items: rows.data,
          pagination: cursorPagination(input.page_size, rows),
        },
      };
    },
  }) as DefinedTool;

const callList = (
  tool: DefinedTool,
  args: Record<string, unknown>,
  replies: Reply[]
) =>
  callV3Tool(tool, args, replies, {
    mappings: [
      v3Mapping('listPositions', { queryParams: ['limit', 'cursor'] }),
    ],
  });
const textOf = (result: { content: unknown }) =>
  (result.content as Array<{ text?: string }>).map((c) => c.text).join('\n');
const searchOf = (url: string) => new URL(url).searchParams;

describe('a list read by cursor', () => {
  it('reports the page and names the cursor to continue with', async () => {
    const { result, sent } = await callList(listTool(), { location_id: 1 }, [
      page([5, 6], 'abc'),
    ]);

    expect([...searchOf(sent[0]!.url)]).toEqual([['limit', '25']]);
    expect(result.structuredContent).toMatchObject({
      items: [{ id: 5 }, { id: 6 }],
      pagination: {
        page_size: 25,
        returned: 2,
        has_more: true,
        next_cursor: 'abc',
      },
      next_step:
        'Call demo_list with cursor=abc and the other arguments unchanged.',
    });
  });

  it('passes the cursor on and ends on the last page', async () => {
    const { result, sent } = await callList(
      listTool(),
      { location_id: 1, cursor: 'abc', page_size: 10 },
      [page([7])]
    );

    expect(searchOf(sent[0]!.url).get('cursor')).toBe('abc');
    expect(result.structuredContent).toMatchObject({
      pagination: { page_size: 10, has_more: false, next_cursor: null },
      next_step: null,
    });
  });

  it('accepts page=1 from a cached schema and does not use it', async () => {
    const { result, sent } = await callList(
      listTool(),
      { location_id: 1, page: 1 },
      [page([5])]
    );

    expect(result.isError).toBeUndefined();
    expect(searchOf(sent[0]!.url).has('page')).toBe(false);
  });

  it.each([{ page: 1 }, { cursor: 'abc' }, {}])(
    'serves page_size 200 at 100 and names the cursor, with %j',
    async (extra) => {
      const { result, sent } = await callList(
        listTool(),
        { location_id: 1, page_size: 200, ...extra },
        [page([5], 'next')]
      );

      expect(searchOf(sent[0]!.url).get('limit')).toBe('100');
      expect(textOf(result)).toContain('maximum of 100');
      expect(textOf(result)).toContain('pagination.next_cursor');
      expect(textOf(result)).not.toContain('next_page');
    }
  );

  it.each([{ page: 2 }, { page: 2, page_size: 200 }])(
    'explains %j',
    async (extra) => {
      const { result, sent } = await callList(
        listTool(),
        { location_id: 1, ...extra },
        []
      );

      expect(result.isError).toBe(true);
      expect(textOf(result)).toContain(
        '"page" is retired: results are read by cursor. Pass pagination.next_cursor as cursor.'
      );
      expect(textOf(result)).not.toContain('next_page');
      expect(sent).toEqual([]);
    }
  );

  it('explains a renamed argument', async () => {
    const { result, sent } = await callList(
      listTool(),
      { location_id: 1, title: 'Ann' },
      []
    );

    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain('"title" is retired: Pass name instead.');
    expect(textOf(result)).not.toContain('unrecognized');
    expect(sent).toEqual([]);
  });

  it('keeps a plain misspelling apart from a retired argument', async () => {
    const { result } = await callList(
      listTool(),
      { location_id: 1, title: 'Ann', nmae: 'Ann' },
      []
    );

    expect(textOf(result)).toContain('"title" is retired: Pass name instead.');
    expect(textOf(result)).toContain('unrecognized key "nmae"; accepted keys:');
    expect(textOf(result)).not.toContain('"title", "nmae"');
  });

  it('refuses a cursor together with an id', async () => {
    const { result, sent } = await callList(
      listTool(),
      { location_id: 1, position_id: 5, cursor: 'abc' },
      []
    );

    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain('position_id');
    expect(textOf(result)).toContain('cursor');
    expect(sent).toEqual([]);
  });
});

describe('what the text says about a page', () => {
  const rows = (count: number, next_cursor: string | null) => ({
    data: Array.from({ length: count }, (_, id) => ({ id })),
    has_more: next_cursor !== null,
    next_cursor,
  });

  it('does not let one page pass for the whole list', () => {
    expect(pageHeading('rooms', rows(2, null))).toBe('2 rooms:');
    expect(pageHeading('rooms', rows(2, 'n'))).toContain('more follow');
    expect(pageHeading('rooms', rows(2, null), 'abc')).toBe(
      '2 rooms on this page, the last one:'
    );
  });

  it('says there are none only for a list that has none', () => {
    const none = 'No rooms found.';
    expect(emptyPageText(none, rows(0, null))).toBe(none);
    expect(emptyPageText(none, rows(0, 'n'))).toBe(
      'No items on this page; more follow (pagination.next_cursor).'
    );
    expect(emptyPageText(none, rows(0, null), 'abc')).toBe(
      'No more items: this page is empty and the last one.'
    );
  });

  it.each([
    ['resources_list', {}],
    ['positions_list', {}],
    ['service_categories_list', {}],
    ['team_members_list', {}],
    ['clients_lookup', { query: 'Ann' }],
  ])('%s continues after an empty page', async (name, args) => {
    const tool = (Object.values(definitions) as unknown[]).find(
      (value): value is DefinedTool =>
        (value as Partial<DefinedTool> | null)?.meta?.name === name
    )!;
    const { result } = await callV3Tool(tool, { location_id: 1, ...args }, [
      page([], 'next'),
    ]);

    expect(textOf(result)).toContain('No items on this page; more follow');
    expect(textOf(result)).not.toMatch(/found|matched/);
    expect(result.structuredContent).toMatchObject({
      next_step: `Call ${name} with cursor=next and the other arguments unchanged.`,
    });
  });
});

describe('an envelope the list cannot be trusted with', () => {
  it.each([
    ['no data', { object: 'list', has_more: false, next_cursor: null }],
    [
      'more rows but no cursor',
      { has_more: true, next_cursor: null, data: [] },
    ],
  ])('is an error, not an empty list: %s', async (_case, body) => {
    const { result } = await callList(listTool(), { location_id: 1 }, [
      { body },
    ]);

    expect(result.isError).toBe(true);
    expect(result.structuredContent).toMatchObject({
      error: { source: 'altegio', http_status: 200 },
    });
  });
});

describe('listAllV3', () => {
  const all = (replies: Reply[]) =>
    withV3Client(replies, (client) =>
      listAllV3<{ id: number }>(
        client,
        'listServiceCategories',
        { path: { location_id: 1 } },
        'check the service categories'
      ).catch((error: unknown) => error)
    );

  it('follows the cursor to the end', async () => {
    const { result, sent } = await all([page([1, 2], 'b'), page([3])]);

    expect(result).toEqual([{ id: 1 }, { id: 2 }, { id: 3 }]);
    expect(searchOf(sent[0]!.url).get('limit')).toBe('100');
    expect(searchOf(sent[1]!.url).get('cursor')).toBe('b');
  });

  it('stops after 50 pages instead of reporting not found', async () => {
    const { result, sent } = await all(
      Array.from({ length: 60 }, (_, i) => page([i + 1], `c${i}`))
    );

    expect(sent).toHaveLength(50);
    expect(result).toBeInstanceOf(ToolInputError);
    expect((result as Error).message).toContain('5000');
    expect((result as Error).message).not.toMatch(/not found/i);
  });
});

describe('a retired argument on the way to a tool', () => {
  let client: Client;
  let close: () => Promise<void>;

  beforeEach(async () => {
    jest
      .spyOn(global, 'fetch')
      .mockRejectedValue(new Error('Unexpected network request in test'));
    ConfigLoader.getInstance().reset();
    const server = createServer();
    client = new Client({ name: 'retired-test', version: '1' });
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
    close = async () => {
      await client.close();
      await server.close();
    };
  });

  afterEach(async () => {
    await close();
    jest.restoreAllMocks();
    ConfigLoader.getInstance().reset();
  });

  it('gets the same hint under a former tool name', async () => {
    const result = await client.callTool({
      name: 'get_service_categories',
      arguments: { company_id: 1, category_id: 3, page: 2, nmae: 'x' },
    });

    expect(result.isError).toBe(true);
    expect(textOf(result as never)).toContain(
      '"category_id" is retired: It never filtered by parent. Omit it.'
    );
    expect(textOf(result as never)).toContain('"page" is retired:');
    expect(textOf(result as never)).toContain('1 argument it does not take');
    expect(textOf(result as never)).not.toContain('nmae');
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it.each([
    ['create_service', { category_id: 2, duration: 3600, price_min: 10 }],
    ['update_service', { service_id: 3 }],
  ])(
    'explains a former flag under %s instead of renaming it',
    async (name, rest) => {
      const result = await client.callTool({
        name,
        arguments: { company_id: 1, title: 'Cut', active: 1, ...rest },
      });

      expect(result.isError).toBe(true);
      expect(textOf(result as never)).toContain(
        '"active" is retired: Pass online_booking_enabled instead.'
      );
      expect(textOf(result as never)).toContain(
        '"title" is retired: Pass name instead.'
      );
      expect(global.fetch).not.toHaveBeenCalled();
    }
  );

  it('gets every hint, however many arguments are missing', async () => {
    const result = await client.callTool({
      name: 'create_service',
      arguments: {
        company_id: 1,
        title: 'Cut',
        comment: 'Wash',
        active: 1,
        discount: 5,
        prepaid: 'required',
      },
    });

    const text = textOf(result as never);
    for (const name of ['title', 'comment', 'active', 'discount', 'prepaid']) {
      expect(text).toContain(`"${name}" is retired:`);
    }
    expect(text).toContain('`name`');
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it('names the former flag of list_locations, which is not our argument', async () => {
    const result = await client.callTool({
      name: 'list_locations',
      arguments: { my: 0, page: 1, count: 25 },
    });

    expect(result.isError).toBe(true);
    expect(textOf(result as never)).toContain('"my" is retired: Omit it');
    expect(textOf(result as never)).not.toContain('it does not take');
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it('gets the same hint through tools_call_read', async () => {
    const result = await client.callTool({
      name: 'tools_call_read',
      arguments: {
        tool: 'service_categories_list',
        arguments: { location_id: 1, category_id: 3 },
      },
    });

    expect(result.isError).toBe(true);
    expect(textOf(result as never)).toContain(
      '"category_id" is retired: It never filtered by parent. Omit it.'
    );
    expect(global.fetch).not.toHaveBeenCalled();
  });
});
