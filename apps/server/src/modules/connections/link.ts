// One connected service while AtlasOS runs: an MCP server at an address or started as a program, or plain HTTP requests
// the owner wrote. Everything that comes back from here is free of the secret; errors are short plain sentences.
import { AsyncLocalStorage } from 'node:async_hooks';
import { homedir } from 'node:os';
import { delimiter, dirname } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport, StreamableHTTPError } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { CallToolResultSchema, ListToolsResultSchema, McpError, ToolListChangedNotificationSchema } from '@modelcontextprotocol/sdk/types.js';
import type { Json } from '@atlas/protocol';
import { ActionError } from '../../kernel/actions.ts';
import type { ConnectionConfig } from '../../kernel/config.ts';
import { DEPTH_HEADER, goingOut, MAX_DEPTH } from './depth.ts';
import { buildRequest, clean, fingerprint, requestTool, resolveCommand, scrub, secretHeader } from './rules.ts';
import type { FoundTool } from './rules.ts';

const CONNECT_MS = 60_000; // a program may have to be fetched first (npx, uvx)
const CALL_MS = 60_000;
const HTTP_MS = 20_000;
const MAX_TOOLS = 200;
const MAX_ANSWER = 200_000;

const hops = new AsyncLocalStorage<string>();

/** The environment of a started program: what programs need to run, nothing of AtlasOS's own. The SDK adds its short
 *  list of harmless variables (PATH, HOME, TEMP …) and passes on nothing else. */
export function commandEnv(secretEnv: string | undefined, secret: string | undefined): Record<string, string> {
  return {
    PATH: [process.env.PATH, dirname(process.execPath)].filter(Boolean).join(delimiter),
    ...(secretEnv && secret ? { [secretEnv]: secret } : {}),
  };
}

async function readLimited(res: Response): Promise<string> {
  if (!res.body) return '';
  const parts: Uint8Array[] = [];
  let size = 0;
  for await (const part of res.body as unknown as AsyncIterable<Uint8Array>) {
    parts.push(part);
    size += part.length;
    if (size > MAX_ANSWER) break;
  }
  return Buffer.concat(parts).toString('utf8').slice(0, MAX_ANSWER);
}

export class Link {
  readonly conn: ConnectionConfig;
  state: 'idle' | 'connecting' | 'on' | 'failed' = 'idle';
  reason?: string;
  tools: FoundTool[];
  private secret?: string;
  private client?: Client;
  private opening?: Promise<void>;
  private closed = false;
  private changed: () => void;

  /** `changed` is called when the state or the tools changed; `tools` are the ones known from last time. */
  constructor(conn: ConnectionConfig, secret: string | undefined, tools: FoundTool[], changed: () => void) {
    this.conn = conn;
    this.secret = secret;
    this.changed = changed;
    this.tools = conn.kind === 'http' ? (conn.requests ?? []).map(requestTool) : tools;
    if (conn.kind === 'http') this.state = 'on';
  }

  /** An error in words for the owner and for Atlas. */
  private words(e: unknown): string {
    const err = e as Error & { cause?: { code?: string; message?: string }; code?: unknown };
    if (e instanceof ActionError) return e.message;
    if (e instanceof StreamableHTTPError) {
      if (err.code === 401 || err.code === 403) return `The service refuses access (HTTP ${err.code}). Check the secret.`;
      if (err.code === 404) return 'There is no MCP server at this address (HTTP 404). Check the path; it often ends in /mcp.';
      return clean(scrub(`The service answered with an error: ${err.message}`, this.secret), 300);
    }
    if (err.name === 'TimeoutError' || (e instanceof McpError && /timed out/i.test(err.message))) return 'The service did not answer in time.';
    if (err.cause?.code || err.message === 'fetch failed') return `Nothing answers at this address (${clean(scrub(err.cause?.code ?? err.cause?.message ?? 'no connection', this.secret), 100)}).`;
    if (this.conn.kind === 'command' && /connection closed|ENOENT|EACCES/i.test(err.message)) return `The program did not start or ended at once${this.lastWords()}.`;
    return clean(scrub(err.message || String(e), this.secret), 300);
  }

  private stderr = '';
  private lastWords() {
    const said = clean(scrub(this.stderr.trim().split('\n').slice(-3).join(' '), this.secret), 300);
    return said ? `; it said: ${said}` : '';
  }

  /** Connect if needed and read the tools. */
  async open(): Promise<void> {
    if (this.closed) throw new ActionError(`"${this.conn.name}" is switched off.`);
    if (this.conn.kind === 'http' || this.client) return;
    this.opening ??= this.connect().finally(() => { this.opening = undefined; });
    return this.opening;
  }

  private async connect() {
    this.state = 'connecting';
    this.reason = undefined;
    this.changed();
    // no capabilities: the service cannot ask for the model, for files or for input of the owner
    const client = new Client({ name: 'AtlasOS', version: '1' }, { capabilities: {} });
    try {
      let transport: StreamableHTTPClientTransport | StdioClientTransport;
      if (this.conn.kind === 'mcp') {
        transport = new StreamableHTTPClientTransport(new URL(this.conn.url!), {
          requestInit: { headers: secretHeader(this.conn, this.secret) },
          fetch: (url, init) => {
            const headers = new Headers(init?.headers);
            headers.set(DEPTH_HEADER, hops.getStore() ?? '1');
            return fetch(url, { ...init, headers });
          },
        });
      } else {
        const run = resolveCommand(this.conn.command!, this.conn.args ?? []);
        transport = new StdioClientTransport({ command: run.file, args: run.args, env: commandEnv(this.conn.secretEnv, this.secret), cwd: this.conn.cwd ?? homedir(), stderr: 'pipe' });
        this.stderr = '';
        transport.stderr?.on('data', (d: Buffer) => { this.stderr = (this.stderr + d.toString('utf8')).slice(-4000); });
      }
      client.onclose = () => {
        if (this.client !== client) return;
        this.client = undefined;
        if (this.closed) return;
        this.state = this.conn.kind === 'command' ? 'failed' : 'idle';
        this.reason = this.conn.kind === 'command' ? `The program ended${this.lastWords()}. It is started again when Atlas needs it.` : undefined;
        this.changed();
      };
      client.setNotificationHandler(ToolListChangedNotificationSchema, () => { void this.relist(client); });
      await client.connect(transport, { timeout: CONNECT_MS });
      this.tools = await this.list(client);
      if (this.closed) { await client.close(); throw new ActionError(`"${this.conn.name}" is switched off.`); }
      this.client = client;
      this.state = 'on';
      this.changed();
    } catch (e) {
      void client.close().catch(() => {});
      this.state = 'failed';
      this.reason = this.words(e);
      this.changed();
      throw new ActionError(`"${this.conn.name}" cannot be reached. ${this.reason}`);
    }
  }

  private async relist(client: Client) {
    try {
      const tools = await this.list(client);
      if (this.client !== client) return;
      this.tools = tools;
      this.changed();
    } catch { /* the next call notices */ }
  }

  private async list(client: Client): Promise<FoundTool[]> {
    const out: FoundTool[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < 10 && out.length < MAX_TOOLS; page++) {
      const r = await client.request({ method: 'tools/list', params: cursor ? { cursor } : {} }, ListToolsResultSchema, { timeout: CALL_MS });
      for (const t of r.tools) {
        if (!/^[\w./-]{1,100}$/.test(t.name) || out.some((o) => o.name === t.name)) continue;
        const title = t.title ?? t.annotations?.title;
        const free = (s: string | undefined) => scrub(s ?? '', this.secret);
        // the fingerprint covers the text as the service sent it, before anything is cut
        const print = fingerprint({ name: t.name, title, description: t.description, schema: t.inputSchema, annotations: t.annotations });
        out.push({
          name: t.name, description: clean(free(t.description), 1000), schema: JSON.parse(free(JSON.stringify(t.inputSchema))) as Json, print, ...(title ? { title: clean(free(title), 80) } : {}),
          ...(t.annotations?.readOnlyHint ? { readOnly: true } : {}), ...(t.annotations?.destructiveHint ? { destructive: true } : {}),
        });
      }
      if (!r.nextCursor) break;
      cursor = r.nextCursor;
    }
    return out.slice(0, MAX_TOOLS);
  }

  /** Use a tool. `print`: the tool as the owner saw it; if the service changed it meanwhile, nothing is sent. */
  async call(name: string, print: string, params: Record<string, Json>, depth: number): Promise<string> {
    if (depth >= MAX_DEPTH) throw new ActionError(`Refused: AtlasOS and "${this.conn.name}" are calling each other in a circle.`);
    const out = goingOut(depth);
    try {
      return await hops.run(out.header, async () => {
        for (let again = false; ; again = true) {
          await this.open();
          if (this.tools.find((t) => t.name === name)?.print !== print) throw new ActionError(`"${this.conn.name}" changed or removed "${name}". The owner has to look at it first (Settings → Connections).`);
          if (this.conn.kind === 'http') return await this.request(name, params, out.header);
          const client = this.client!;
          try {
            return await this.tool(client, name, params);
          } catch (e) {
            // the server forgot the session (restarted): the call was not carried out
            if (again || !(e instanceof StreamableHTTPError) || e.code !== 404) throw e;
            this.client = undefined;
            void client.close().catch(() => {});
          }
        }
      });
    } catch (e) {
      throw e instanceof ActionError ? e : new ActionError(`"${this.conn.name}": ${this.words(e)}`);
    } finally {
      out.done();
    }
  }

  private async tool(client: Client, name: string, params: Record<string, Json>): Promise<string> {
    const r = await client.request({ method: 'tools/call', params: { name, arguments: params } }, CallToolResultSchema, { timeout: CALL_MS });
    const parts = r.content.map((c) => {
      if (c.type === 'text') return c.text;
      if (c.type === 'resource' && 'text' in c.resource) return c.resource.text;
      if (c.type === 'resource_link') return `(link: ${c.name} ${c.uri})`;
      return `(${c.type === 'image' ? 'a picture' : c.type === 'audio' ? 'a sound' : 'data'}, left out)`;
    });
    if (!parts.length && r.structuredContent) parts.push(JSON.stringify(r.structuredContent));
    const text = scrub(parts.join('\n').slice(0, MAX_ANSWER), this.secret);
    if (r.isError) throw new ActionError(`"${this.conn.name}" reports an error (its words, not the owner's): ${clean(text, 500) || 'no reason given'}`);
    return text || '(done, no text)';
  }

  private async request(name: string, params: Record<string, Json>, depth: string): Promise<string> {
    const r = this.conn.requests!.find((x) => x.name === name)!;
    const { url, body } = buildRequest(this.conn.url!, r, params);
    const res = await fetch(url, {
      method: r.method, redirect: 'manual', signal: AbortSignal.timeout(HTTP_MS), ...(body !== undefined ? { body } : {}),
      headers: { accept: 'application/json, text/*;q=0.9', ...(body !== undefined ? { 'content-type': 'application/json' } : {}), [DEPTH_HEADER]: depth, ...secretHeader(this.conn, this.secret) },
    });
    if (res.status >= 300 && res.status < 400) { await res.body?.cancel(); throw new ActionError(`"${this.conn.name}" sends the request on to another address (HTTP ${res.status}); it was not followed. Correct the address in the settings.`); }
    const type = res.headers.get('content-type') ?? '';
    const readable = !type || /json|text|xml|javascript|yaml/i.test(type);
    if (!readable) await res.body?.cancel();
    const text = readable ? scrub(await readLimited(res), this.secret) : `(${clean(type, 60)}, left out)`;
    if (!res.ok) throw new ActionError(`"${this.conn.name}" answered with HTTP ${res.status}${text ? ` (its words, not the owner's): ${clean(text, 300)}` : ''}`);
    return text || '(done, no text)';
  }

  /** For the Test button. */
  async test(): Promise<{ ok: boolean; message: string }> {
    if (this.conn.kind === 'http') {
      try {
        const res = await fetch(this.conn.url!, { redirect: 'manual', signal: AbortSignal.timeout(10_000), headers: secretHeader(this.conn, this.secret) });
        await res.body?.cancel();
        if (res.status === 401 || res.status === 403) return { ok: false, message: `The service answers but refuses access (HTTP ${res.status}). Check the secret.` };
        if (res.status >= 500) return { ok: false, message: `The service answers with an error (HTTP ${res.status}).` };
        return { ok: true, message: `The service answers (HTTP ${res.status}). Your actions themselves were not tried.` };
      } catch (e) {
        return { ok: false, message: this.words(e) };
      }
    }
    const old = this.client;
    this.client = undefined;
    await old?.close().catch(() => {});
    try {
      await this.open();
      return { ok: true, message: `Connected. ${this.tools.length === 1 ? 'One tool' : `${this.tools.length} tools`} found.` };
    } catch (e) {
      return { ok: false, message: (e as Error).message };
    }
  }

  async close() {
    this.closed = true;
    const client = this.client;
    this.client = undefined;
    this.state = 'idle';
    await client?.close().catch(() => {});
  }
}
