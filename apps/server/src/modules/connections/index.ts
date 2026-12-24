// Connections: services Atlas can use. The owner adds an MCP server or plain HTTP requests; each of their tools becomes
// an owner-only action that says itself how far Atlas may go (off, ask first, allowed), so asking first, the limits of
// working agents and of other services, and the log work as for every other action.
import { hostname } from 'node:os';
import type { Json } from '@atlas/protocol';
import { ActionError } from '../../kernel/actions.ts';
import type { ConnectionConfig, ConnectionTool } from '../../kernel/config.ts';
import { defineModule } from '../../kernel/module.ts';
import type { ModuleContext } from '../../kernel/module.ts';
import { interfaceAddresses } from '../access/guard.ts';
import { estimateTokens, toolFor } from '../core/tools.ts';
import { Link } from './link.ts';
import { actionName, checkConnection, describe, fingerprint, foreign, levelOf, newConnectionId, target, toParams } from './rules.ts';
import type { FoundTool } from './rules.ts';
import { Vault } from './vault.ts';

interface Entry { raw: Json; id: string; conn?: ConnectionConfig; problem?: string; confirmed: boolean }

function create(ctx: ModuleContext) {
  const { config, actions, store } = ctx;
  const vault = new Vault(ctx.dataDir());
  // keys of AtlasOS's own modules lie beside those of the connections; no connection id holds a colon
  ctx.provide('secrets', { get: (name) => vault.secret(`module:${name}`), set: (name, secret) => vault.setSecret(`module:${name}`, secret) });
  const links = new Map<string, { link: Link; key: string }>();
  const published = new Map<string, string[]>();

  // ── the list in the settings file ──

  function entries(): Entry[] {
    const raw = config.value.connections as unknown;
    const seen = new Set<string>();
    return (Array.isArray(raw) ? raw : []).map((r: Json, i): Entry => {
      const given = r && typeof r === 'object' && !Array.isArray(r) ? r : {};
      try {
        const conn = checkConnection(r);
        if (seen.has(conn.id)) throw new ActionError(`Two connections have the id "${conn.id}".`);
        seen.add(conn.id);
        return { raw: r, id: conn.id, conn, confirmed: vault.confirmed(conn.id) === fingerprint(conn) };
      } catch (e) {
        return { raw: r, id: typeof given.id === 'string' && !seen.has(given.id) ? given.id : `#${i + 1}`, problem: (e as Error).message, confirmed: false };
      }
    });
  }
  const need = (id: Json | undefined): Entry => {
    const e = entries().find((x) => x.id === String(id));
    if (!e) throw new ActionError('This connection does not exist (any more).');
    return e;
  };

  /** Write a connection the owner entered; that also confirms it. */
  function write(conn: ConnectionConfig, isNew: boolean) {
    vault.confirm(conn.id, fingerprint(conn));
    const all = entries();
    config.set('connections', (isNew ? [...all.map((e) => e.raw), conn] : all.map((e) => (e.id === conn.id ? conn : e.raw))) as unknown as Json);
  }

  // ── tools become actions ──

  const tokensOf = (conn: ConnectionConfig, tool: FoundTool, level: ConnectionTool['level']) => {
    const name = actionName(conn.id, tool.name);
    // Atlas's instructions name every tool handed to it, with a longer remark for those that ask first
    return estimateTokens(JSON.stringify(toolFor({ name, description: describe(conn.name, tool), params: toParams(tool.schema) }, name)) + name) + (level === 'ask' ? 42 : 2);
  };

  function publish(e: Entry, link: Link | undefined) {
    for (const name of published.get(e.id) ?? []) actions.unregister(ctx.id, name);
    published.delete(e.id);
    const conn = e.conn;
    if (!conn || !link) return;
    const names: string[] = [];
    for (const tool of link.tools) {
      const level = levelOf(conn.kind, conn.tools[tool.name], tool.print);
      if (level === 'off') continue;
      const name = actionName(conn.id, tool.name);
      ctx.action({
        name, description: describe(conn.name, tool), audience: 'owner', params: toParams(tool.schema), grant: () => level,
        handler: async (params, caller) => foreign(conn.name, await link.call(tool.name, tool.print, params, caller.depth ?? 0)),
      });
      names.push(name);
    }
    published.set(e.id, names);
  }

  function tell(e: Entry, link: Link | undefined) {
    const key = `connection:${e.id}`;
    const changed = e.conn && link && e.conn.kind !== 'http' && link.state === 'on'
      ? link.tools.filter((t) => { const c = e.conn!.tools[t.name]; return c && c.level !== 'off' && c.seen !== t.print; }).map((t) => t.name) : [];
    if (e.conn?.enabled && !e.confirmed) {
      store.notice(`Connection "${e.conn.name}" was changed outside the settings page`, 'It stays off until you look at it and confirm it under Settings → Connections.', undefined, { key, level: 2 });
    } else if (changed.length) {
      store.notice(`"${e.conn!.name}" changed its tools`, `${changed.join(', ')}: no longer what you allowed, so Atlas cannot use ${changed.length === 1 ? 'it' : 'them'} until you look at ${changed.length === 1 ? 'it' : 'them'} under Settings → Connections.`, undefined, { key, level: 2 });
    } else if (!link || e.conn?.kind === 'http' || link.state === 'on') store.clear(key);
  }

  let last = '';
  function announce() {
    const now = JSON.stringify([...links].map(([id, { link }]) => [id, link.state, link.reason, link.tools.map((t) => t.print)]));
    if (now === last) return;
    last = now;
    store.emit('connections.changed');
  }

  /** Bring links and actions in line with the settings. */
  function sync() {
    const list = entries();
    for (const [id, l] of links) {
      if (list.some((e) => e.id === id && e.conn?.enabled && e.confirmed)) continue;
      links.delete(id);
      void l.link.close();
    }
    for (const id of [...published.keys()]) if (!list.some((e) => e.id === id)) publish({ raw: null, id, confirmed: false }, undefined);
    for (const e of list) {
      let link: Link | undefined;
      if (e.conn?.enabled && e.confirmed) {
        const { tools: _t, name: _n, ...how } = e.conn;
        const key = fingerprint([how, e.conn.name, vault.secret(e.id) ?? null]);
        const had = links.get(e.id);
        if (had?.key === key) link = had.link;
        else {
          void had?.link.close();
          const conn = e.conn;
          const made: Link = new Link(conn, vault.secret(e.id), vault.tools(e.id), () => {
            if (links.get(conn.id)?.link !== made) return;
            if (made.state === 'on' && conn.kind !== 'http') vault.setTools(conn.id, made.tools);
            const now = entries().find((x) => x.id === conn.id);
            if (now) { publish(now, made); tell(now, made); }
            announce();
          });
          link = made;
          links.set(e.id, { link, key });
          // read the tools in the background; the reason of a failure is shown on the settings page
          if (conn.kind !== 'http') void made.open().catch((err) => ctx.log.warn((err as Error).message));
        }
      }
      publish(e, link);
      tell(e, link);
    }
    announce();
  }

  config.onChange((_c, changed) => { if (changed.includes('connections')) sync(); });
  ctx.onStop(async () => { await Promise.all([...links.values()].map((l) => l.link.close())); });

  // ── what the owner does ──

  const own = { audience: 'owner', handover: false } as const;
  const id = { id: { type: 'string' as const, description: 'connection id' } };

  /** Nothing but trouble: AtlasOS using itself. */
  function refuseSelf(conn: ConnectionConfig) {
    if (!conn.url) return;
    const u = new URL(conn.url);
    const host = u.hostname.replace(/^\[|\]$/g, '').toLowerCase();
    const s = config.value.server;
    const port = Number(u.port || (u.protocol === 'https:' ? 443 : 80));
    const here = host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === hostname().toLowerCase() || host === config.value.machine.name.toLowerCase() || interfaceAddresses().includes(host);
    if (here && (port === s.port || (s.https && port === s.httpsPort))) throw new ActionError('That is the address of AtlasOS itself. Atlas already has its own abilities.');
  }

  ctx.action({
    name: 'connections.list', ...own, description: 'The services Atlas can use: state, tools, how far Atlas may use each tool and what it costs in tokens. Secrets are never included.',
    handler: () => {
      const context = ctx.use('localModel')?.info?.().contextTokens ?? config.value.providers.local.contextTokens;
      const list = entries().map((e) => {
        const link = links.get(e.id)?.link;
        const conn = e.conn;
        const tools = conn ? (link?.tools ?? (conn.kind === 'http' ? new Link(conn, undefined, [], () => {}).tools : vault.tools(e.id))).map((t) => {
          const choice = conn.tools[t.name];
          const level = levelOf(conn.kind, choice, t.print);
          return {
            name: t.name, title: t.title ?? null, description: t.description, params: Object.keys(toParams(t.schema).properties), level,
            fresh: !choice, changed: !!choice && choice.seen !== t.print, readOnly: !!t.readOnly, destructive: !!t.destructive, tokens: tokensOf(conn, t, level === 'off' ? 'ask' : level),
          };
        }) : [];
        const live = !!conn?.enabled && e.confirmed;
        return {
          id: e.id, name: conn?.name ?? e.id, problem: e.problem ?? null, confirmed: e.confirmed, connection: conn ? { ...conn, tools: undefined } : null,
          enabled: !!conn?.enabled, state: live ? link?.state ?? 'idle' : 'off', reason: link?.reason ?? null, hasSecret: vault.secret(e.id) !== undefined,
          tools, tokens: live ? tools.filter((t) => t.level !== 'off').reduce((n, t) => n + t.tokens, 0) : 0,
        };
      });
      return JSON.parse(JSON.stringify({ connections: list, tokens: list.reduce((n, c) => n + c.tokens, 0), contextTokens: context })) as Json;
    },
  });
  ctx.action({
    name: 'connections.save', ...own, description: 'Add a service for Atlas or change one. The secret is stored apart from the settings and never shown again.',
    params: {
      type: 'object',
      properties: {
        connection: { type: 'object', description: '{ id?, name, enabled, kind: mcp | command | http, url?, header?, prefix?, command?, args?, cwd?, secretEnv?, requests? }' },
        secret: { type: 'string', description: 'new secret; leave out to keep the stored one, empty to remove it' },
      },
      required: ['connection'],
    },
    handler: (p) => {
      const raw = (p.connection && typeof p.connection === 'object' && !Array.isArray(p.connection) ? p.connection : {}) as Record<string, Json>;
      const old = raw.id ? need(raw.id) : undefined;
      const taken = entries().map((e) => e.id);
      const conn = checkConnection({ ...raw, tools: (old?.conn?.tools ?? {}) as unknown as Json }, old?.id ?? newConnectionId(String(raw.name ?? ''), taken));
      refuseSelf(conn);
      const secret = p.secret === undefined || p.secret === null ? undefined : String(p.secret).trim();
      if (secret && !/^[\x21-\x7e][\x20-\x7e]*$/.test(secret)) throw new ActionError('The secret holds characters that cannot be sent. Copy it again without line breaks.');
      if (secret && secret.length > 8000) throw new ActionError('The secret is too long.');
      if (secret && conn.kind === 'command' && !conn.secretEnv) throw new ActionError('Say in which environment variable the program expects the secret, e.g. API_KEY.');
      let dropped = false;
      if (secret !== undefined) vault.setSecret(conn.id, secret || undefined);
      else if (old && vault.secret(conn.id) !== undefined && (!old.conn || target(old.conn) !== target(conn))) {
        // a stored secret does not follow to another address or program by itself
        vault.setSecret(conn.id, undefined);
        dropped = true;
      }
      write(conn, !old);
      return { id: conn.id, secretDropped: dropped };
    },
  });
  ctx.action({
    name: 'connections.remove', ...own, description: 'Remove a connection with its secret; Atlas loses its tools at once.',
    params: { type: 'object', properties: id, required: ['id'] },
    handler: (p) => {
      const e = need(p.id);
      config.set('connections', entries().filter((x) => x.id !== e.id).map((x) => x.raw));
      vault.remove(e.id);
      store.clear(`connection:${e.id}`);
      sync();
      return { ok: true };
    },
  });
  ctx.action({
    name: 'connections.confirm', ...own, description: 'Confirm a connection that was changed in the settings file by hand or by a program.',
    params: { type: 'object', properties: id, required: ['id'] },
    handler: (p) => {
      const e = need(p.id);
      if (!e.conn) throw new ActionError(e.problem ?? 'This connection is not valid.');
      refuseSelf(e.conn);
      vault.confirm(e.id, fingerprint(e.conn));
      sync();
      return { ok: true };
    },
  });
  ctx.action({
    name: 'connections.test', ...own, description: 'Connect to a service now and say whether it works.',
    params: { type: 'object', properties: id, required: ['id'] },
    handler: async (p) => {
      const e = need(p.id);
      if (!e.conn) return { ok: false, message: e.problem ?? 'This connection is not valid.' };
      if (!e.confirmed) return { ok: false, message: 'Confirm the connection first.' };
      const link = links.get(e.id)?.link;
      if (link) return await link.test();
      const trial = new Link(e.conn, vault.secret(e.id), [], () => {});
      try {
        const r = await trial.test();
        if (r.ok && e.conn.kind !== 'http') vault.setTools(e.id, trial.tools);
        return r;
      } finally { await trial.close(); }
    },
  });
  ctx.action({
    name: 'connections.tool', ...own, description: 'Decide how far Atlas may use a tool of a connection: off, ask (every use waits for the owner) or yes.',
    params: {
      type: 'object',
      properties: { ...id, tool: { type: 'string', description: 'tool name' }, level: { type: 'string', enum: ['off', 'ask', 'yes'], description: 'off, ask or yes' } },
      required: ['id', 'tool', 'level'],
    },
    handler: (p) => {
      const e = need(p.id);
      if (!e.conn || !e.confirmed) throw new ActionError('Confirm the connection first.');
      const tools = links.get(e.id)?.link.tools ?? (e.conn.kind === 'http' ? new Link(e.conn, undefined, [], () => {}).tools : vault.tools(e.id));
      const tool = tools.find((t) => t.name === p.tool);
      if (!tool) throw new ActionError(`"${e.conn.name}" has no tool "${String(p.tool).slice(0, 80)}" (any more).`);
      write({ ...e.conn, tools: { ...e.conn.tools, [tool.name]: { level: p.level as ConnectionTool['level'], seen: tool.print } } }, false);
      return { ok: true };
    },
  });

  return { sync };
}

const made = new WeakMap<ModuleContext, ReturnType<typeof create>>();

export default defineModule({
  id: 'connections',
  name: 'Connections',
  description: 'Services Atlas can use: MCP servers and simple HTTP requests, each tool only as far as you allow.',
  order: 190,
  setup(ctx) { made.set(ctx, create(ctx)); },
  ready(ctx) { made.get(ctx)?.sync(); },
});
