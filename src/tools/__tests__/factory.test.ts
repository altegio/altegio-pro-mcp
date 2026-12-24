import { z } from 'zod';
import { defineTool } from '../factory.js';
import { AuthenticationError, ToolInputError } from '../../utils/errors.js';
import { upstreamDetail } from '../tool-result.js';

const mockClient = () => ({ isAuthenticated: () => true }) as never;

describe('defineTool factory', () => {
  const tool = defineTool({
    name: 'demo_tool',
    category: 'Demo',
    description: 'demo',
    annotations: { readOnlyHint: true },
    input: z.object({ x: z.number().int().describe('x value') }),
    outputSchema: { type: 'object', properties: { y: { type: 'number' } } },
    handler: async ({ input }) => ({
      text: `x=${input.x}`,
      structuredContent: { y: input.x * 2 },
    }),
  });

  it('emits inputSchema, outputSchema and annotations (no $schema key)', () => {
    const spec = tool.toMcpTool();
    expect(spec.name).toBe('demo_tool');
    expect(spec.inputSchema).toMatchObject({ type: 'object' });
    expect(spec.inputSchema.$schema).toBeUndefined();
    expect(spec.inputSchema.properties).toHaveProperty('x');
    expect(spec.outputSchema).toMatchObject({
      type: 'object',
      properties: {
        y: { type: 'number' },
        next_step: { type: ['string', 'null'] },
      },
      required: ['next_step'],
    });
    expect(spec.annotations).toEqual({ readOnlyHint: true });
  });

  it('hands a confirmed call’s version and key to the handler', async () => {
    const gated = defineTool({
      name: 'demo_gated',
      category: 'Demo',
      description: 'demo',
      input: z.object({ x: z.number().int() }),
      confirm: {
        action: 'Demo',
        target: (input) => `x ${input.x}`,
        consequence: 'demo',
      },
      handler: async ({ confirmation }) => ({
        text: JSON.stringify(confirmation ?? null),
      }),
    });
    const handler = gated.createHandler(mockClient());
    const confirmed = await handler(
      { x: 1, confirmation_token: 'checked by the gate' },
      { version: 'v1', idempotency_key: 'k1' }
    );
    expect(JSON.parse(confirmed.content[0]!.text!)).toEqual({
      version: 'v1',
      idempotency_key: 'k1',
    });
    const unconfirmed = await handler({ x: 1 });
    expect(unconfirmed.content[0]?.text).toBe('null');
  });

  it('returns content + structuredContent on success', async () => {
    const res = await tool.createHandler(mockClient())({ x: 5 });
    expect(res.content[0]?.text).toBe('x=5');
    expect(res.structuredContent).toEqual({ y: 10, next_step: null });
    expect(res.isError).toBeUndefined();
  });

  it('maps invalid input to an isError result (ZodError)', async () => {
    const res = await tool.createHandler(mockClient())({ x: 'nope' });
    expect(res.isError).toBe(true);
    expect(res.content[0]?.text).toContain('Invalid parameters for demo_tool');
    expect(res.structuredContent).toEqual({
      next_step: expect.stringMatching(
        /Correct the arguments \(x:.*number.*Call demo_tool/
      ),
      error: expect.objectContaining({ source: 'server', http_status: null }),
    });
  });

  it('maps a thrown AuthenticationError to a friendly isError result', async () => {
    const authTool = defineTool({
      name: 'auth_demo',
      category: 'Demo',
      description: 'd',
      input: z.object({}),
      handler: async () => {
        throw new AuthenticationError();
      },
    });
    const res = await authTool.createHandler(mockClient())({});
    expect(res.isError).toBe(true);
    expect(res.content[0]?.text).toContain(
      'Authentication required. Call auth_login before using auth_demo'
    );
    expect(res.structuredContent).toEqual({
      next_step: expect.stringContaining('Call auth_login'),
      error: expect.objectContaining({ source: 'server', http_status: null }),
    });
  });

  it('includes a null next step when the handler returns text only', async () => {
    const textOnly = defineTool({
      name: 'text_only',
      category: 'Demo',
      description: 'd',
      input: z.object({}),
      handler: async () => ({ text: 'ok' }),
    });
    const res = await textOnly.createHandler(mockClient())({});
    expect(res.content[0]?.text).toBe('ok');
    expect(res.structuredContent).toEqual({ next_step: null });
  });

  it('uses domain validation guidance without copying upstream text into it', async () => {
    const businessTool = defineTool({
      name: 'demo_business',
      category: 'Demo',
      description: 'demo',
      input: z.object({}),
      handler: async () => {
        throw new ToolInputError(
          `Choose an existing location_id. ${upstreamDetail('upstream text')}`
        );
      },
    });
    const result = await businessTool.createHandler(mockClient())({});
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toContain('upstream text');
    expect(result.structuredContent).toEqual({
      next_step:
        'Choose an existing location_id. Call demo_business with the corrected arguments.',
      error: expect.objectContaining({ source: 'server', http_status: null }),
    });
  });
});
