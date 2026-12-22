// AtlasOS as an MCP server (streamable HTTP): the actions a key may use, for clients that bring their own model.
// Stateless: each request gets its own server, so nothing is remembered between requests and a revoked key is out at once.
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { Json } from '@atlas/protocol';
import { ActionError } from '../../kernel/actions.ts';
import type { Actions, Caller } from '../../kernel/actions.ts';
import { serviceRule } from '../../kernel/servicerights.ts';
import { ToolNames, trimResult } from '../core/tools.ts';
import type { TalkLog } from './talks.ts';

const RESULT_CHARS = 60_000;

export interface McpDeps {
  actions: Pick<Actions, 'listFor' | 'call'>;
  caller: Caller;
  version: string;
  log: () => TalkLog;
  fail: (what: string, e: unknown) => void;
}

function serverFor(d: McpDeps): Server {
  const server = new Server({ name: 'AtlasOS', version: d.version }, {
    capabilities: { tools: {} },
    instructions: 'The control center of one person\'s computers and projects. The tools are what this key may do there; anything else is refused.',
  });
  const infos = () => d.actions.listFor(d.caller);
  server.setRequestHandler(ListToolsRequestSchema, () => {
    const list = infos();
    const names = new ToolNames(list.map((a) => a.name));
    return {
      tools: list.map((a) => ({
        name: names.tool(a.name)!, title: a.name, description: a.description, inputSchema: a.params as { type: 'object' },
        annotations: { readOnlyHint: serviceRule(a.name)?.needs === 'read', openWorldHint: false },
      })),
    };
  });
  server.setRequestHandler(CallToolRequestSchema, async (req) => {
    const name = new ToolNames(infos().map((a) => a.name)).action(req.params.name);
    const params = (req.params.arguments ?? {}) as Record<string, Json>;
    // a name that is not on the list goes to the registry all the same, which refuses it and says why
    const action = name ?? req.params.name.slice(0, 80);
    const log = d.log();
    try {
      const result = await d.actions.call(action, params, d.caller);
      log.action(action, params, true);
      return { content: [{ type: 'text' as const, text: trimResult(result, RESULT_CHARS) }] };
    } catch (e) {
      const known = e instanceof ActionError;
      if (!known) d.fail(action, e);
      log.action(action, params, false, (e as Error).message);
      return { isError: true, content: [{ type: 'text' as const, text: known ? (e as Error).message : 'This did not work because of an error in AtlasOS.' }] };
    }
  });
  return server;
}

export async function answerMcp(req: FastifyRequest, reply: FastifyReply, body: unknown, deps: McpDeps) {
  const server = serverFor(deps);
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  reply.raw.on('close', () => { void transport.close(); void server.close(); });
  await server.connect(transport);
  await transport.handleRequest(req.raw, reply.raw, body);
}
