// One action API. Everything the UI can do is an action; Core gets the same actions as tools.
import type { ActionInfo, Json, ParamSchema } from '@atlas/protocol';
import type { Store } from './store.ts';

export interface Caller {
  /** owner: a signed-in person. core: the resident agent. agent: a working agent. system: the server itself. */
  kind: 'owner' | 'core' | 'agent' | 'system';
  session?: string;
  /** owner calls: id of the signed-in device they came from (see Access.device) */
  device?: string;
}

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

  constructor(store: Store) {
    this.store = store;
  }

  register(module: string, def: ActionDef) {
    if (this.defs.has(def.name)) throw new Error(`action ${def.name} is already registered`);
    this.defs.set(def.name, { ...def, module });
  }

  list(audience?: 'core'): ActionInfo[] {
    return [...this.defs.values()]
      .filter((d) => !audience || (d.audience ?? 'core') === audience)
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
    if ((def.audience ?? 'core') === 'owner' && caller.kind !== 'owner' && caller.kind !== 'system') {
      throw new ActionError(`"${name}" is the owner's decision and cannot be done by ${caller.kind}.`);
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
    const result = (await def.handler(params, caller)) ?? null;
    if (caller.kind === 'core') this.store.emit('core.action', { text: name, data: { params } });
    return result;
  }
}
