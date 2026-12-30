import { z } from 'zod';
import { defineTool } from '../factory.js';
import {
  acceptedKeysAt,
  canonicalInput,
  capPageSize,
  coerceIdStrings,
  compactJsonSchema,
} from '../input-normalization.js';

const schema = z
  .object({
    location_id: z.number().int().positive(),
    client_ids: z.array(z.number().int().positive()).optional(),
    page: z.number().int().positive().default(1),
    filters: z
      .object({ team_member_id: z.number().int().optional() })
      .optional(),
    title: z.string().optional(),
  })
  .strict();

describe('id coercion', () => {
  it('reads canonical digit strings as ids, at any depth', () => {
    expect(
      coerceIdStrings(schema, {
        location_id: '4564',
        client_ids: ['1', '22'],
        filters: { team_member_id: '7' },
      })
    ).toEqual({
      location_id: 4564,
      client_ids: [1, 22],
      filters: { team_member_id: 7 },
    });
  });

  it('stays strict for everything else', () => {
    expect(
      coerceIdStrings(schema, {
        location_id: '45x',
        page: '2',
        title: '12',
      })
    ).toEqual({ location_id: '45x', page: '2', title: '12' });
    expect(coerceIdStrings(schema, { location_id: '007' })).toEqual({
      location_id: '007',
    });
    expect(coerceIdStrings(schema, { location_id: '1.5' })).toEqual({
      location_id: '1.5',
    });
  });
});

describe('former argument names', () => {
  const seen: unknown[] = [];
  const tool = defineTool({
    name: 'demo_link',
    category: 'Demo',
    description: 'demo',
    renamed: { session_length: 'duration_seconds' },
    input: z.object({
      location_id: z.number().int().positive(),
      duration_seconds: z.number().int().multipleOf(300),
    }),
    handler: async ({ input }) => {
      seen.push(input);
      return { text: 'Done.' };
    },
  });
  const call = async (args: Record<string, unknown>) => {
    const result = await tool.createHandler({} as never)(args);
    return { result, text: result.content.map((c) => c.text).join('\n') };
  };
  beforeEach(() => {
    seen.length = 0;
  });

  it('takes the value under its former name and says so', async () => {
    const { result, text } = await call({
      location_id: 1,
      session_length: 3600,
    });

    expect(result.isError).toBeUndefined();
    expect(seen).toEqual([{ location_id: 1, duration_seconds: 3600 }]);
    expect(text).toContain('Done.');
    expect(text).toContain(
      '"session_length" is the former name of "duration_seconds"'
    );
    expect(text).toContain('at least until 2027-03-31');
    expect(text).toContain('ask the user to refresh this app’s tools');
  });

  it('says nothing when the current name is used', async () => {
    const { result } = await call({ location_id: 1, duration_seconds: 3600 });

    expect(result.content).toEqual([{ type: 'text', text: 'Done.' }]);
  });

  it('names a wrong value as the caller sent it, here and in the log', async () => {
    const { result, text } = await call({
      location_id: 1,
      session_length: 3500,
    });

    expect(result.isError).toBe(true);
    expect(text).toContain('session_length: ');
    expect(text).not.toContain('duration_seconds');
    expect(
      tool.inputIssues({ location_id: 1, session_length: 3500 })
    ).toMatchObject([{ path: ['session_length'] }]);
    expect(seen).toEqual([]);
  });

  it('refuses both names together: neither value is chosen', async () => {
    const { result, text } = await call({
      location_id: 1,
      session_length: 3600,
      duration_seconds: 3600,
    });

    expect(result.isError).toBe(true);
    expect(text).toContain(
      '"session_length" is retired: Pass duration_seconds instead.'
    );
    expect(seen).toEqual([]);
  });

  it('is not in the published schema', () => {
    expect(JSON.stringify(tool.toMcpTool().inputSchema)).not.toContain(
      'session_length'
    );
  });
});

describe('curated tool arguments', () => {
  const tool = defineTool({
    name: 'demo_delete',
    category: 'Demo',
    description: 'demo',
    input: schema,
    confirm: {
      action: 'Delete demo',
      target: (input) => `demo at ${input.location_id}`,
      consequence: 'Gone.',
    },
    handler: async ({ input }) => ({ text: `location ${input.location_id}` }),
  });
  const client = {} as never;

  it('accepts an id as a digit string', async () => {
    const result = await tool.createHandler(client)({ location_id: '4564' });
    expect(result.isError).toBeUndefined();
    expect(result.content[0]?.text).toBe('location 4564');
  });

  it('names the argument object and the accepted keys for an unknown key', async () => {
    const result = await tool.createHandler(client)({
      location_id: 1,
      path_params: {},
    });
    expect(result.isError).toBe(true);
    const text = result.content[0]?.text ?? '';
    expect(text).toContain(
      'Invalid parameters for demo_delete: (arguments): unrecognized key "path_params"; accepted keys: location_id, client_ids, page, filters, title, confirmation_token'
    );
    expect(text).not.toContain(': :');
  });

  it('keeps a plain message and its path for other issues', async () => {
    const result = await tool.createHandler(client)({ location_id: '45x' });
    expect(result.content[0]?.text).toMatch(
      /^Invalid parameters for demo_delete: location_id: /
    );
  });

  it('binds a confirmation to the parsed input, not the spelling', () => {
    const a = tool.prepareConfirmation!({ location_id: 4564 });
    const b = tool.prepareConfirmation!({
      location_id: '4564',
      title: undefined,
    });
    expect(a?.binding).toEqual(b?.binding);
    expect(a?.binding).toEqual({ location_id: 4564, page: 1 });
  });
});

describe('helpers', () => {
  it('lists the keys an object accepts at a path', () => {
    expect(acceptedKeysAt(schema, [])).toEqual([
      'location_id',
      'client_ids',
      'page',
      'filters',
      'title',
    ]);
    expect(acceptedKeysAt(schema, ['filters'])).toEqual(['team_member_id']);
    expect(acceptedKeysAt(schema, ['title'])).toBeUndefined();
  });

  it('drops null and undefined from the canonical input', () => {
    expect(
      canonicalInput({ a: 1, b: null, c: undefined, d: { e: null, f: [1] } })
    ).toEqual({ a: 1, d: { f: [1] } });
  });

  it('compacts generator noise out of a listed schema', () => {
    expect(
      compactJsonSchema({
        type: 'object',
        properties: {
          location_id: {
            type: 'integer',
            exclusiveMinimum: 0,
            maximum: Number.MAX_SAFE_INTEGER,
            description: 'Location ID',
          },
          age: {
            type: 'integer',
            minimum: Number.MIN_SAFE_INTEGER,
            maximum: Number.MAX_SAFE_INTEGER,
            description: 'Age in years.',
          },
          changed_after: {
            type: 'string',
            format: 'date-time',
            pattern: '^long$',
          },
        },
      })
    ).toEqual({
      type: 'object',
      properties: {
        location_id: { type: 'integer', minimum: 1 },
        age: { type: 'integer', description: 'Age in years.' },
        changed_after: { type: 'string', format: 'date-time' },
      },
    });
  });
});

describe('first-page size cap', () => {
  const paged = z
    .object({
      location_id: z.number().int().positive(),
      page: z.number().int().positive().default(1),
      page_size: z.number().int().positive().max(100).default(25),
    })
    .strict();

  it('lowers an oversized first page to the ceiling and reports it', () => {
    expect(capPageSize(paged, { location_id: 1, page_size: 300 })).toEqual({
      value: { location_id: 1, page_size: 100 },
      cap: { requested: 300, served: 100 },
    });
    expect(
      capPageSize(paged, { location_id: 1, page: 1, page_size: 101 }).cap
    ).toEqual({ requested: 101, served: 100 });
  });

  it('leaves a later page, a size within the ceiling and a non-integer alone', () => {
    for (const args of [
      { location_id: 1, page: 2, page_size: 300 },
      { location_id: 1, page_size: 100 },
      { location_id: 1, page_size: '300' },
      { location_id: 1, page_size: 300.5 },
    ]) {
      expect(capPageSize(paged, args)).toEqual({ value: args });
    }
  });

  it('leaves a tool without a page_size ceiling alone', () => {
    const unbounded = z.object({ page_size: z.number().int() }).strict();
    expect(capPageSize(unbounded, { page_size: 5000 })).toEqual({
      value: { page_size: 5000 },
    });
    expect(capPageSize(schema, { location_id: 1, page_size: 300 })).toEqual({
      value: { location_id: 1, page_size: 300 },
    });
  });

  it('serves no size the schema would refuse: an exclusive ceiling is no cap', () => {
    const exclusive = z
      .object({ page_size: z.number().int().lt(100) })
      .strict();
    expect(capPageSize(exclusive, { page_size: 300 })).toEqual({
      value: { page_size: 300 },
    });
  });
});
