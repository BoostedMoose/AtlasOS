// One action API. Everything the UI can do is an action; Core gets the same actions as tools.
import type { ActionInfo, Json, ParamSchema } from '@atlas/protocol';
import type { Store } from './store.ts';

export interface Caller {
  /** owner: a signed-in person. core: the resident agent. agent: a working agent. system: the server itself. */
  kind: 'owner' | 'core' | 'agent' | 'system';
  session?: string;
  /** owner calls: id of the signed-in device they came from (see Access.device) */
  device?: string;
  /** set when Core does an owner-only action the owner handed to it (settings: core.allow) */
  via?: 'core';
}

/** How far the owner handed an owner-only action to Core: ask = every call waits for the owner's yes; yes = Core just does it. */
export type Grant = 'ask' | 'yes';
/** Actions that could widen Core's own rights (settings, rules, sign-in): Core never does these without the owner's yes. */
const ALWAYS_ASK = (name: string) => name === 'config.set' || name === 'harness.set' || name.startsWith('access.');
const ASK_TIMEOUT_MS = 5 * 60_000;

export type Params = Record<string, Json>;
export type Handler = (params: Params, caller: Caller) => Promise<Json | void> | Json | void;

export interface ActionDef {
  name: string;
  description: string;
  params?: ParamSchema;
  /** owner: only the owner (approvals, mandates, settings, delete). core: Core may call it too. Default core. */
  audience?: 'owner' | 'core';
  handler: Handler;
}

export class ActionError extends Error {}

export class Actions {
  private defs = new Map<string, ActionDef & { module: string }>();
  private store: Store;

  /** owner-only actions handed to Core, by action name (settings: core.allow); set by the server at start */
  grants: () => Record<string, Grant | undefined> = () => ({});

  constructor(store: Store) {
    this.store = store;
  }

  /** What Core may do with an owner-only action: nothing (undefined), after the owner's yes, or freely. */
  grant(name: string): Grant | undefined {
    const g = this.grants()[name];
    if (g !== 'ask' && g !== 'yes') return undefined;
    return g === 'yes' && ALWAYS_ASK(name) ? 'ask' : g;
  }

  private async confirm(name: string, description: string, params: Params) {
    const shown = JSON.stringify(params, null, 1);
    const { item, answer } = this.store.ask({
      kind: 'permission', title: `Core wants to do: ${name}`,
      detail: `${description}\n\n${shown.length > 1500 ? shown.slice(0, 1500) + ' …' : shown}`,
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

  list(audience?: 'core'): ActionInfo[] {
    return [...this.defs.values()]
      .filter((d) => !audience || (d.audience ?? 'core') === audience || !!this.grant(d.name))
      .map((d) => ({
        name: d.name, description: d.description, module: d.module, audience: d.audience ?? 'core',
        params: d.params ?? { type: 'object', properties: {} },
      }));
  }

  has(name: string) {
    return this.defs.has(name);
  }

  async call(name: string, params: Params = {}, caller: Caller = { kind: 'system' }): Promise<Json> {
    const def = this.defs.get(name);
    if (!def) throw new ActionError(`Unknown action "${name}".`);
    let handed: Grant | undefined;
    if ((def.audience ?? 'core') === 'owner' && caller.kind !== 'owner' && caller.kind !== 'system') {
      handed = caller.kind === 'core' ? this.grant(name) : undefined;
      if (!handed) throw new ActionError(`"${name}" is the owner's decision and cannot be done by ${caller.kind}.`);
      // Core must not answer its own requests to the owner, or "ask" would mean nothing
      if (name === 'attention.resolve' && this.store.attention.get(String(params.id))?.data?.coreRequest) {
        throw new ActionError('This request is Core\'s own question to the owner; only the owner answers it.');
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
    if (handed === 'ask') await this.confirm(name, def.description, params);
    // a handed action runs with the owner's rights: that is what the owner switched on
    const result = (await def.handler(params, handed ? { ...caller, kind: 'owner', via: 'core' } : caller)) ?? null;
    if (caller.kind === 'core') this.store.emit('core.action', { text: name, data: { params } });
    return result;
  }
}
