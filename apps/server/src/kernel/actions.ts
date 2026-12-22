// One action API. Everything the UI can do is an action; Core gets the same actions as tools.
import type { ActionInfo, Json, ParamSchema } from '@atlas/protocol';
import type { Store } from './store.ts';
import { forService, refusal, serviceParams } from './servicerights.ts';
import type { ServiceRights } from './servicerights.ts';

export interface Caller {
  /** owner: a signed-in person. core: the resident agent. agent: a working agent. system: the server itself.
   *  service: another program with a key of its own; also Core while it answers one (servicerights.ts says what it may do) */
  kind: 'owner' | 'core' | 'agent' | 'system' | 'service';
  session?: string;
  /** service calls: id of the key; its rights are looked up at every call */
  service?: string;
  /** how many hops between AtlasOS and connected services led to this call (see modules/connections/depth.ts) */
  depth?: number;
  /** owner calls: id of the signed-in device they came from (see Access.device) */
  device?: string;
  /** Core has text from the web before it, read for this request or earlier in the conversation. Actions handed to it
   *  freely are then asked for; tools of connected services only when it was read for this request. */
  web?: 'now' | 'earlier';
  /** set when Core does an owner-only action the owner handed to it (settings: core.allow) */
  via?: 'core';
}

/** How far the owner handed an owner-only action to Core: ask = every call waits for the owner's yes; yes = Core just does it. */
export type Grant = 'ask' | 'yes';
/** Actions that could widen Core's own rights (settings, rules, sign-in): Core never does these without the owner's yes. */
const ALWAYS_ASK = (name: string) => name === 'config.set' || name === 'harness.set' || name.startsWith('access.');
/** Settings Core cannot change even when the owner would say yes: who reaches AtlasOS and what AtlasOS connects to. */
const OWNER_SECTIONS = new Set(['gateway', 'connections']);
const ASK_TIMEOUT_MS = 5 * 60_000;

/** "Delete a file or folder of a place: it is moved …" → "Core wants to delete a file or folder of a place" */
export function requestTitle(name: string, description: string): string {
  const what = description.split(/[:;(]|,\s|\.(?:\s|$)/)[0].trim();
  if (!what || /^(the|a|an|what|whether|which|public)\b/i.test(what)) return `Core wants to use "${name}"`;
  return `Core wants to ${what[0].toLowerCase()}${what.slice(1)}`;
}

export type Params = Record<string, Json>;
export type Handler = (params: Params, caller: Caller) => Promise<Json | void> | Json | void;

export interface ActionDef {
  name: string;
  description: string;
  params?: ParamSchema;
  /** owner: only the owner (approvals, mandates, settings, delete). core: Core may call it too. Default core. */
  audience?: 'owner' | 'core';
  /** false: the settings cannot hand this owner-only action to Core either (keys, connections) */
  handover?: false;
  /** owner-only actions that say themselves how far Core may use them, instead of the settings' core.allow */
  grant?: () => Grant | undefined;
  handler: Handler;
}

export class ActionError extends Error {}

export class Actions {
  private defs = new Map<string, ActionDef & { module: string }>();
  private store: Store;

  /** owner-only actions handed to Core, by action name (settings: core.allow); set by the server at start */
  grants: () => Record<string, Grant | undefined> = () => ({});

  /** what the key of a service allows now; undefined: unknown, revoked, expired or switched off (set by the gateway module) */
  services: (id: string) => ServiceRights | undefined = () => undefined;
  /** id of the project a name stands for (set by the gateway module) */
  projectId: (ref: string) => string | undefined = () => undefined;

  constructor(store: Store) {
    this.store = store;
  }

  /** What Core may do with an owner-only action: nothing (undefined), after the owner's yes, or freely. */
  grant(name: string): Grant | undefined {
    const def = this.defs.get(name);
    if (def?.handover === false) return undefined;
    if (def?.grant) return def.grant();
    const g = this.grants()[name];
    if (g !== 'ask' && g !== 'yes') return undefined;
    return g === 'yes' && ALWAYS_ASK(name) ? 'ask' : g;
  }

  private async confirm(name: string, description: string, params: Params) {
    const shown = Object.entries(params).map(([k, v]) => `${k}: ${typeof v === 'string' ? v : JSON.stringify(v, null, 1)}`).join('\n');
    const { item, answer } = this.store.ask({
      kind: 'permission', title: requestTitle(name, description), expiresAt: Date.now() + ASK_TIMEOUT_MS,
      detail: [shown.length > 1500 ? shown.slice(0, 1500) + ' …' : shown, description, `Action: ${name}. Core waits 5 minutes for your answer.`].filter(Boolean).join('\n\n'),
      options: [{ id: 'allow', label: 'Allow', style: 'primary' }, { id: 'deny', label: 'Deny', style: 'plain' }],
      data: { coreRequest: true, action: name, params },
    });
    const timer = setTimeout(() => this.store.withdrawAttention(item.id), ASK_TIMEOUT_MS);
    const choice = await answer;
    clearTimeout(timer);
    if (choice !== 'allow') throw new ActionError(choice === 'deny' ? `The owner said no to "${name}".` : `The owner did not answer the request for "${name}" in time. Tell the owner it is still open to ask again.`);
  }

  register(module: string, def: ActionDef) {
    if (this.defs.has(def.name)) throw new Error(`action ${def.name} is already registered`);
    this.defs.set(def.name, { ...def, module });
  }

  /** Take back an action the same module registered (the tools of a connected service come and go). */
  unregister(module: string, name: string) {
    if (this.defs.get(name)?.module === module) this.defs.delete(name);
  }

  private info(d: ActionDef & { module: string }): ActionInfo {
    return {
      name: d.name, description: d.description, module: d.module, audience: d.audience ?? 'core',
      params: d.params ?? { type: 'object', properties: {} }, ...(d.handover === false || d.grant ? { handover: false as const } : {}),
    };
  }

  list(audience?: 'core'): ActionInfo[] {
    return [...this.defs.values()]
      .filter((d) => !audience || (d.audience ?? 'core') === audience || !!this.grant(d.name))
      .map((d) => this.info(d));
  }

  /** The actions a connected service may call now, as it may call them. Core answering a service is given these, not its own. */
  listFor(caller: Caller): ActionInfo[] {
    const rights = caller.kind === 'service' && caller.service ? this.services(caller.service) : undefined;
    if (!rights) return [];
    return [...this.defs.values()]
      .filter((d) => (d.audience ?? 'core') === 'core' && !refusal(rights, d.name))
      .map((d) => forService(this.info(d), rights));
  }

  /** The gate for connected services: throws unless the key allows this call; returns the parameters it goes on with. */
  private admit(def: (ActionDef & { module: string }) | undefined, name: string, params: Params, caller: Caller): Params {
    const rights = caller.service ? this.services(caller.service) : undefined;
    if (!rights) throw new ActionError('The key of this service is not valid (any more).');
    const no = !def || (def.audience ?? 'core') !== 'core' ? `"${name}" is not open to connected services.` : refusal(rights, name);
    if (no) throw new ActionError(no);
    try {
      return serviceParams(this.info(def!), params, rights, this.projectId);
    } catch (e) {
      throw new ActionError((e as Error).message);
    }
  }

  has(name: string) {
    return this.defs.has(name);
  }

  async call(name: string, params: Params = {}, caller: Caller = { kind: 'system' }): Promise<Json> {
    const def = this.defs.get(name);
    if (caller.kind === 'service') params = this.admit(def, name, params, caller);
    if (!def) throw new ActionError(`Unknown action "${name}".`);
    let handed: Grant | undefined;
    if ((def.audience ?? 'core') === 'owner' && caller.kind !== 'owner' && caller.kind !== 'system') {
      handed = caller.kind === 'core' ? this.grant(name) : undefined;
      if (!handed) throw new ActionError(`"${name}" is the owner's decision and cannot be done by ${caller.kind}.`);
      // Core must not answer its own requests to the owner, or "ask" would mean nothing
      if (name === 'attention.resolve' && this.store.attention.get(String(params.id))?.data?.coreRequest) {
        throw new ActionError('This request is Core\'s own question to the owner; only the owner answers it.');
      }
      if (name === 'config.set' && OWNER_SECTIONS.has(String(params.section))) {
        throw new ActionError(`The section "${String(params.section)}" is changed by the owner only, under Settings → Connections.`);
      }
    }
    for (const key of def.params?.required ?? []) {
      if (params[key] === undefined || params[key] === null || params[key] === '') throw new ActionError(`"${name}" needs "${key}".`);
    }
    for (const [key, spec] of Object.entries(def.params?.properties ?? {})) {
      const v = params[key];
      if (v !== undefined && spec.enum && !spec.enum.includes(String(v))) {
        throw new ActionError(`"${key}" must be one of: ${spec.enum.join(', ')}.`);
      }
    }
    if (handed === 'yes' && (caller.web === 'now' || (caller.web && !def.grant))) handed = 'ask';
    if (handed === 'ask') await this.confirm(name, def.description, params);
    // a handed action runs with the owner's rights: that is what the owner switched on
    const result = (await def.handler(params, handed ? { ...caller, kind: 'owner', via: 'core' } : caller)) ?? null;
    if (caller.kind === 'core') this.store.emit('core.action', { text: name, data: { params } });
    if (caller.kind === 'service') this.store.emit('service.action', { text: name, data: { service: caller.service! } });
    return result;
  }
}
