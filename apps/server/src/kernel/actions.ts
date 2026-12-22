// One action API. Everything the UI can do is an action; Atlas gets the same actions as tools.
import { HANDOVER_WARN } from '@atlas/protocol';
import type { ActionInfo, Json, ParamSchema } from '@atlas/protocol';
import type { Store } from './store.ts';
import { forService, refusal, serviceParams } from './servicerights.ts';
import type { ServiceRights } from './servicerights.ts';

export interface Caller {
  /** owner: a signed-in person. core: the resident agent. agent: a working agent. system: the server itself.
   *  service: another program with a key of its own; also Atlas while it answers one (servicerights.ts says what it may do) */
  kind: 'owner' | 'core' | 'agent' | 'system' | 'service';
  session?: string;
  /** service calls: id of the key; its rights are looked up at every call */
  service?: string;
  /** how many hops between AtlasOS and connected services led to this call (see modules/connections/depth.ts) */
  depth?: number;
  /** owner calls: id of the signed-in device they came from (see Access.device) */
  device?: string;
  /** Atlas has text from the web before it, read for this request or earlier in the conversation. Actions handed to it
   *  freely are then asked for; tools of connected services only when it was read for this request. */
  web?: 'now' | 'earlier';
  /** set when Atlas does an owner-only action the owner handed to it (settings: core.allow) */
  via?: 'core';
  /** Atlas's call has to wait for the owner's yes, and the action asks itself (ActionDef.asksItself) */
  ask?: boolean;
  /** the owner has said yes to this very call */
  confirmed?: boolean;
}

/** What Atlas may do with an action it has as a tool: just do it, ask each time, or not at all. */
export type CoreLevel = 'yes' | 'ask' | 'no';

/** How far the owner handed an owner-only action to Atlas: ask = every call waits for the owner's yes; yes = Atlas just does it. */
export type Grant = 'ask' | 'yes';
/** Actions that could widen Atlas's own rights (settings, rules, sign-in): Atlas never does these without the owner's yes. */
const ALWAYS_ASK = (name: string) => name === 'config.set' || name === 'harness.set' || name.startsWith('access.');
/** Settings Atlas cannot change even when the owner would say yes: who reaches AtlasOS and what AtlasOS connects to. */
const OWNER_SECTIONS = new Set(['gateway', 'connections']);
const ASK_TIMEOUT_MS = 5 * 60_000;
/** why Atlas asks although the owner always allows it */
export const WEB_WHY = 'You always allow this. Atlas asks anyway because it has read text from the web in this conversation, which could have asked for it.';

/** "Delete a file or folder of a place: it is moved …" → "Atlas wants to delete a file or folder of a place" */
export function requestTitle(name: string, description: string): string {
  const what = description.split(/[:;(]|,\s|\.(?:\s|$)/)[0].trim();
  if (!what || /^(the|a|an|what|whether|which|public)\b/i.test(what)) return `Atlas wants to use "${name}"`;
  return `Atlas wants to ${what[0].toLowerCase()}${what.slice(1)}`;
}

export type Params = Record<string, Json>;
export type Handler = (params: Params, caller: Caller) => Promise<Json | void> | Json | void;

export interface ActionDef {
  name: string;
  description: string;
  params?: ParamSchema;
  /** owner: only the owner (approvals, mandates, settings, delete). core: Atlas may call it too. Default core. */
  audience?: 'owner' | 'core';
  /** audience core: Atlas asks the owner before each call, unless the settings (core.allow) say otherwise. For what sets
   *  something going or changes files; looking things up stays free. */
  asks?: true;
  /** the handler puts the question to the owner itself when `caller.ask` is set, because it has more to offer than yes and no */
  asksItself?: true;
  /** false: the settings cannot hand this owner-only action to Atlas either (keys, connections) */
  handover?: false;
  /** owner-only actions that say themselves how far Atlas may use them, instead of the settings' core.allow */
  grant?: () => Grant | undefined;
  handler: Handler;
}

export class ActionError extends Error {}

export class Actions {
  private defs = new Map<string, ActionDef & { module: string }>();
  private store: Store;

  /** owner-only actions handed to Atlas, by action name (settings: core.allow); set by the server at start */
  grants: () => Record<string, CoreLevel | undefined> = () => ({});

  /** saves the owner's "Always allow" (settings: core.allow); set by the server at start */
  saveAlways?: (name: string) => void;

  /** what the key of a service allows now; undefined: unknown, revoked, expired or switched off (set by the gateway module) */
  services: (id: string) => ServiceRights | undefined = () => undefined;
  /** id of the project a name stands for (set by the gateway module) */
  projectId: (ref: string) => string | undefined = () => undefined;

  constructor(store: Store) {
    this.store = store;
  }

  /** What Atlas may do with an owner-only action: nothing (undefined), after the owner's yes, or freely. */
  grant(name: string): Grant | undefined {
    const def = this.defs.get(name);
    if (def?.handover === false) return undefined;
    if (def?.grant) return def.grant();
    const g = this.grants()[name];
    if (g !== 'ask' && g !== 'yes') return undefined;
    return g === 'yes' && ALWAYS_ASK(name) ? 'ask' : g;
  }

  /** What Atlas may do with an action that is open to it. */
  coreLevel(name: string): CoreLevel {
    const def = this.defs.get(name);
    const set = this.grants()[name];
    return set === 'yes' || set === 'ask' || set === 'no' ? set : def?.asks ? 'ask' : 'yes';
  }

  /** "Always allow" on a request only where that setting would end the asking: not when web text or a free hand is the
   *  reason, and not for what the settings page asks about twice or never lets go. */
  offersAlways(name: string): boolean {
    const def = this.defs.get(name);
    if (!def || !this.saveAlways) return false;
    if ((def.audience ?? 'core') === 'core') return this.coreLevel(name) === 'ask';
    return !def.grant && this.grant(name) === 'ask' && !ALWAYS_ASK(name) && !HANDOVER_WARN[name];
  }

  /** The owner chose "Always allow". The call goes on even if the setting could not be saved. */
  always(name: string) {
    try { this.saveAlways?.(name); } catch (e) { this.store.notice('"Always allow" could not be saved', (e as Error).message, undefined, { level: 2, key: 'core:always' }); }
  }

  /** Put Atlas's call to the owner; throws unless they say yes. `why`: the reason, where the settings alone would not ask. */
  async confirm(name: string, description: string, params: Params, why?: string) {
    const shown = Object.entries(params).map(([k, v]) => `${k}: ${typeof v === 'string' ? v : JSON.stringify(v, null, 1)}`).join('\n');
    const { item, answer } = this.store.ask({
      kind: 'permission', title: requestTitle(name, description), expiresAt: Date.now() + ASK_TIMEOUT_MS,
      detail: [why, shown.length > 1500 ? shown.slice(0, 1500) + ' …' : shown, description, `Action: ${name}. Atlas waits 5 minutes for your answer.`].filter(Boolean).join('\n\n'),
      options: [
        { id: 'allow', label: 'Allow', style: 'primary' },
        ...(!why && this.offersAlways(name) ? [{ id: 'always', label: 'Always allow' }] : []),
        { id: 'deny', label: 'Deny', style: 'danger' },
      ],
      data: { coreRequest: true, action: name, params },
    });
    const timer = setTimeout(() => this.store.withdrawAttention(item.id), ASK_TIMEOUT_MS);
    const choice = await answer;
    clearTimeout(timer);
    if (choice === 'always') this.always(name);
    else if (choice !== 'allow') throw new ActionError(choice === 'deny' ? `The owner said no to "${name}".` : `The owner did not answer the request for "${name}" in time. Tell the owner it is still open to ask again.`);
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
      ...(d.asks ? { asks: true as const } : {}),
    };
  }

  list(audience?: 'core'): ActionInfo[] {
    return [...this.defs.values()]
      .filter((d) => !audience || ((d.audience ?? 'core') === 'core' ? this.coreLevel(d.name) !== 'no' : !!this.grant(d.name)))
      .map((d) => this.info(d));
  }

  /** The actions a connected service may call now, as it may call them. Atlas answering a service is given these, not its own. */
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
    // the owner may keep Atlas from an action, or want to be asked, also where it is open to Atlas
    const level = caller.kind === 'core' && (def.audience ?? 'core') === 'core' ? this.coreLevel(name) : 'yes';
    if (level === 'no') throw new ActionError(`The owner switched "${name}" off for Atlas (Settings → Atlas). Tell the owner to do it themselves.`);
    if ((def.audience ?? 'core') === 'owner' && caller.kind !== 'owner' && caller.kind !== 'system') {
      handed = caller.kind === 'core' ? this.grant(name) : undefined;
      if (!handed) throw new ActionError(`"${name}" is the owner's decision and cannot be done by ${caller.kind}.`);
      // Atlas must not answer its own requests to the owner, or "ask" would mean nothing
      if (name === 'attention.resolve' && this.store.attention.get(String(params.id))?.data?.coreRequest) {
        throw new ActionError('This request is Atlas\'s own question to the owner; only the owner answers it.');
      }
      // allowing one step may be handed to Atlas; opening a whole run may not
      if (name === 'attention.resolve' && /^free(:|$)/.test(String(params.option))) throw new ActionError('Only the owner starts an Autonomous Loop.');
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
    const web = handed === 'yes' && (caller.web === 'now' || (caller.web && !def.grant));
    if (handed === 'ask' || web) await this.confirm(name, def.description, params, web ? WEB_WHY : undefined);
    // the same for what sets something going: a page it read could have asked for it
    if (level === 'ask' || (level === 'yes' && caller.kind === 'core' && caller.web && def.asks)) {
      if (def.asksItself) caller = { ...caller, ask: true };
      else { await this.confirm(name, def.description, params, level === 'yes' ? WEB_WHY : undefined); caller = { ...caller, confirmed: true }; }
    }
    // a handed action runs with the owner's rights: that is what the owner switched on
    const result = (await def.handler(params, handed ? { ...caller, kind: 'owner', via: 'core' } : caller)) ?? null;
    if (caller.kind === 'core') this.store.emit('core.action', { text: name, data: { params } });
    if (caller.kind === 'service') this.store.emit('service.action', { text: name, data: { service: caller.service! } });
    return result;
  }
}
