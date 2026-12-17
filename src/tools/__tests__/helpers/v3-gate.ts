/**
 * Calls a tool of API v3 the way a host without forms does: through
 * `tools/call` of the real registry, so the confirmation gate runs. A handler
 * called on its own never meets the gate, and what a deletion sends before a
 * person agreed shows only here.
 */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { Server } from '@modelcontextprotocol/server';
import { registerTools } from '../../registry.js';
import {
  assertBound,
  bindingsOf,
  withV3Client,
  type Reply,
  type SentRequest,
} from './v3.js';

export interface GateAnswer {
  result: CallToolResult;
  text: string;
  /** `METHOD /path` of every request, without the address of the API. */
  sent: string[];
  requests: SentRequest[];
}

/** One `tools/call`, its requests answered by `replies` in order. */
export async function callThroughGate(
  tool: string,
  args: Record<string, unknown>,
  replies: ReadonlyArray<Reply | Error>
): Promise<GateAnswer> {
  const { result, sent } = await withV3Client(replies, async (altegio) => {
    const server = new Server(
      { name: 'gate-test', version: '0.0.0' },
      { capabilities: { tools: {} } }
    );
    registerTools(server, altegio, { facet: 'all' });
    const host = new Client({ name: 'gate-test', version: '0.0.0' });
    const [hostSide, serverSide] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(serverSide), host.connect(hostSide)]);
    try {
      return (await host.callTool({
        name: tool,
        arguments: args,
      })) as CallToolResult;
    } finally {
      await host.close();
      await server.close();
    }
  });
  assertBound(tool, sent, bindingsOf(tool));
  return {
    result,
    text: result.content
      .map((block) => (block.type === 'text' ? block.text : ''))
      .join('\n'),
    sent: sent.map(({ method, url }) => {
      const { pathname } = new URL(url);
      return `${method} ${pathname.replace('/api/v3', '')}`;
    }),
    requests: sent,
  };
}

/**
 * The same call again with the token of `shown`, as after the person agreed.
 * Fails when `shown` asked nobody.
 */
export function confirmCall(
  tool: string,
  args: Record<string, unknown>,
  shown: GateAnswer,
  replies: ReadonlyArray<Reply | Error>
): Promise<GateAnswer> {
  const { status, confirmation_token } = (shown.result.structuredContent ??
    {}) as { status?: string; confirmation_token?: string };
  if (status !== 'confirmation_required' || !confirmation_token) {
    throw new Error(`${tool} asked for no confirmation: ${shown.text}`);
  }
  return callThroughGate(tool, { ...args, confirmation_token }, replies);
}
