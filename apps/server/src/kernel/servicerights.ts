// What a connected service (another program with a key of its own, see modules/gateway) may do.
// Every action a service can ever call is listed here by hand. An action that is not listed is refused, so a new
// action, or one of a module added later, stays closed until somebody decides about it. The action registry
// enforces this for every call with a service as the caller, whichever way the call came in.
import type { ActionInfo, Json, ServiceLevel } from '@atlas/protocol';

export interface ServiceRights {
  /** the name the owner gave the service */
  name: string;
  /** talk: no actions. read: look things up. act: also change things. */
  level: ServiceLevel;
  /** single actions allowed beyond the level */
  actions: string[];
  /** ids of the only projects it may touch; empty: no such limit */
  projects: string[];
}

export interface ServiceRule {
  needs: 'read' | 'act';
  /** not part of the level: the owner ticks it for a key, for the reason given */
  single?: string;
  /** what a key limited to projects may do with it: `project` = the parameter names one of them,
   *  `free` = it concerns no project; without either the action is closed for such a key */
  scope?: 'project' | 'free';
  /** parameters a service may not set */
  drop?: string[];
}

/*
 * Left out on purpose:
 *  - the owner's conversations: core.*, chat.*, agent.send and the attention list
 *  - keys, sign-in, settings, rules, mandates, memory: gateway.*, connections.*, access.*, config.*, harness.*, mandate.*, memory.*
 *  - whatever puts a question or an approval in front of the owner: agent.dispatch (its agent asks), sheet.put
 *    (a decision sheet is a question), proposal.*
 *  - whatever happens on the owner's own screen: file.open, file.reveal, app.open, map.focus
 */
export const SERVICE_ACTIONS: Readonly<Record<string, ServiceRule>> = {
  'agent.providers': { needs: 'read', scope: 'free' },
  'app.list': { needs: 'read', scope: 'free' },
  'app.test': { needs: 'read', scope: 'free', drop: ['url', 'health'] },
  'atlas.status': { needs: 'read', scope: 'free' },
  'briefing.get': { needs: 'read', scope: 'project' },
  'file.list': { needs: 'read' },
  'file.search': { needs: 'read' },
  'knowledge.read': { needs: 'read', scope: 'free' },
  'knowledge.search': { needs: 'read', scope: 'free' },
  'limits.get': { needs: 'read', scope: 'free' },
  'machine.status': { needs: 'read', scope: 'free' },
  'model.status': { needs: 'read', scope: 'free' },
  'project.list': { needs: 'read' },
  'reminder.list': { needs: 'read' },
  'sheet.get': { needs: 'read' },
  'sheet.list': { needs: 'read' },
  'todo.list': { needs: 'read', scope: 'project' },
  'usage.get': { needs: 'read', scope: 'free' },

  'web.read': { needs: 'read', scope: 'free' },
  'web.search': { needs: 'read', scope: 'free' },

  'agent.list': { needs: 'read', single: 'Titles of agent runs quote what you asked the agents to do.' },
  'app.logs': { needs: 'read', single: 'Program output can contain anything the program prints, passwords included.' },
  'documents.search': { needs: 'read', single: 'Shows text from inside your documents.' },
  'file.grep': { needs: 'read', single: 'Shows text from inside your files, including passwords written in them.' },
  'task.list': { needs: 'read', scope: 'project', single: 'Reports of finished agent runs quote what you asked for.' },
  'task.search': { needs: 'read', single: 'Reports of finished agent runs quote what you asked for.' },

  'app.start': { needs: 'act' },
  'app.stop': { needs: 'act' },
  'todo.add': { needs: 'act', scope: 'project' },
  'todo.done': { needs: 'act' },

  'briefing.set': { needs: 'act', scope: 'project', drop: ['author'], single: 'Agents read the briefing when they start, so this text reaches them.' },
  'reminder.cancel': { needs: 'act', single: 'Cancels reminders you set yourself.' },
  'reminder.set': { needs: 'act', single: 'Sends you push messages with a text the service chooses.' },
  'todo.remove': { needs: 'act', single: 'Removes todos for good.' },
};

export const serviceRule = (name: string): ServiceRule | undefined => (Object.hasOwn(SERVICE_ACTIONS, name) ? SERVICE_ACTIONS[name] : undefined);

/** null: the rights include this action; otherwise what to tell the service. */
export function refusal(rights: ServiceRights, name: string): string | null {
  const rule = serviceRule(name);
  if (!rule) return `"${name}" is not open to connected services.`;
  if (!rights.actions.includes(name)) {
    if (rights.level === 'talk') return `The key of "${rights.name}" may only talk, so "${name}" was refused. The owner decides this under Settings → Connections.`;
    if (rule.single) return `"${name}" has to be allowed for "${rights.name}" on its own, so it was refused. The owner decides this under Settings → Connections.`;
    if (rule.needs === 'act' && rights.level !== 'act') return `The key of "${rights.name}" may look things up but not change anything, so "${name}" was refused. The owner decides this under Settings → Connections.`;
  }
  if (rights.projects.length && !rule.scope) return `The key of "${rights.name}" is limited to single projects and "${name}" is not, so it was refused.`;
  return null;
}

const ownerOnly = (spec: { description?: string }) => !!spec.description?.includes('(owner only)');

/** The action as a service sees it: without the parameters it may not set. */
export function forService(info: ActionInfo, rights: ServiceRights): ActionInfo {
  const rule = serviceRule(info.name);
  const properties = Object.fromEntries(Object.entries(info.params.properties).filter(([key, spec]) => !rule?.drop?.includes(key) && !ownerOnly(spec)));
  let required = info.params.required?.filter((key) => key in properties);
  if (rights.projects.length && rule?.scope === 'project' && !required?.includes('project')) required = [...(required ?? []), 'project'];
  return { ...info, params: { type: 'object', properties, ...(required?.length ? { required } : {}) } };
}

/** The parameters a service's call goes on with. Throws a plain Error with the refusal. */
export function serviceParams(info: ActionInfo, params: Record<string, Json>, rights: ServiceRights, project: (ref: string) => string | undefined): Record<string, Json> {
  const known = forService(info, rights).params.properties;
  const out: Record<string, Json> = {};
  for (const [key, value] of Object.entries(params)) if (Object.hasOwn(known, key)) out[key] = value;
  if (rights.projects.length && serviceRule(info.name)?.scope === 'project') {
    const id = typeof out.project === 'string' && out.project.trim() ? project(out.project) : undefined;
    if (!id || !rights.projects.includes(id)) {
      throw new Error(`The key of "${rights.name}" may only touch these projects: ${rights.projects.map((p) => p.replace(/^project:/, '')).join(', ')}. Name one of them as "project".`);
    }
    // the id, so the action cannot understand the name differently than this check did
    out.project = id;
  }
  return out;
}
