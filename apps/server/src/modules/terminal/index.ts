// A terminal for the owner in the web app. It runs commands as the owner's own user, so it is the owner's alone: every
// action is owner-only, cannot be handed to Atlas in the settings, and looks at the caller once more by itself, since an
// action handed to Atlas would arrive with the owner's rights (Caller.via). Everything is asked for by a signed-in
// browser and answered to that browser only: output is never broadcast. A browser waits in `terminal.read` until there
// is something new.
//
// All signed-in devices of the owner see the same terminals: a build started at the desk is watched on the phone, and a
// device that could open a terminal of its own gains nothing from seeing another. When a device is signed out or revoked,
// the terminals it opened and the commands it started end with it.
import { existsSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, relative, resolve } from 'node:path';
import type { Json, ParamSchema, TerminalList, TerminalRun } from '@atlas/protocol';
import { ActionError } from '../../kernel/actions.ts';
import type { Caller, Params } from '../../kernel/actions.ts';
import { defineModule } from '../../kernel/module.ts';
import type { ModuleContext } from '../../kernel/module.ts';
import { newId } from '../../kernel/store.ts';
import { commandWords } from '../agents/act.ts';
import { classify } from '../harness/shell.ts';
import { Terminal } from './session.ts';
import { findShells } from './shells.ts';
import { tasksOf } from './tasks.ts';

const MAX_TERMINALS = 8;
/** without a command or an input for this long, an idle terminal ends */
const IDLE_MS = 4 * 3_600_000;
const MAX_COMMAND = 8000;
const MAX_INPUT = 20_000;
const MAX_SCRIPT = 200 * 1024;

const inside = (root: string, path: string) => { const r = relative(root, path); return !r.startsWith('..') && !isAbsolute(r); };

/** the scripts a command names, for the classifier */
const readScript = (path: string) => { try { const s = statSync(path); return s.isFile() && s.size <= MAX_SCRIPT ? readFileSync(path, 'utf8') : undefined; } catch { return undefined; } };

function create(ctx: ModuleContext) {
  const shells = findShells();
  const open = new Map<string, Terminal>();
  /** being opened: they count towards the limit */
  let opening = 0;
  let stopped = false;

  const enabled = () => ctx.config.value.terminal?.enabled === true;
  const projects = () => ctx.use('projects');
  const projectOf = (path: string) => projects()?.forPath(path)?.id;

  /** The registry refuses everybody else already; this holds even if a setting or a new way in should let one through. */
  function owner(caller: Caller): string {
    if (caller.kind !== 'owner' || caller.via || !caller.device) throw new ActionError('The terminal is the owner\'s alone. Open it in AtlasOS on a signed-in device.');
    if (!enabled()) throw new ActionError('The terminal is switched off (Settings → Access).');
    return caller.device;
  }

  function terminal(p: Params): Terminal {
    const t = open.get(String(p.id));
    if (!t || t.closed) throw new ActionError('This terminal has ended. Open a new one.');
    return t;
  }

  /** "from Chrome on Windows", for the log */
  async function deviceName(id: string): Promise<string> {
    try {
      const list = (await ctx.call('access.devices')) as unknown as { id: string; label?: string }[];
      return list.find((d) => d.id === id)?.label ?? '';
    } catch { return ''; }
  }

  /** For the log, which others may read and which is kept: never the command itself, it may hold a password. */
  async function record(type: 'terminal.opened' | 'terminal.run' | 'terminal.closed', t: Terminal, what: string, device?: string) {
    const name = device ? await deviceName(device) : '';
    ctx.store.emit(type, { thing: projectOf(t.cwd), text: `${what}${name ? ` (from ${name})` : ''}`, data: { terminal: t.id, ...(device ? { device } : {}) } });
  }

  async function end(t: Terminal, why: string, device?: string) {
    if (!open.delete(t.id)) return;
    await record('terminal.closed', t, why, device);
    await t.close();
  }

  const endAll = (why: string, which: (t: Terminal) => boolean = () => true) => Promise.all([...open.values()].filter(which).map((t) => end(t, why)));

  function folderOf(p: Params): string {
    if (p.project) {
      const thing = projects()?.resolve(String(p.project));
      const path = thing && projects()?.pathOf(thing.id);
      if (!path) throw new ActionError(`There is no project "${String(p.project)}".`);
      return path;
    }
    const cwd = p.cwd ? String(p.cwd) : homedir();
    if (!isAbsolute(cwd)) throw new ActionError('Give the full path of the folder to open the terminal in.');
    return resolve(cwd);
  }

  const action = (name: string, description: string, properties: ParamSchema['properties'], required: string[], handler: (p: Params, device: string) => unknown) => ctx.action({
    name: `terminal.${name}`, description, audience: 'owner', handover: false,
    params: { type: 'object', properties, ...(required.length ? { required } : {}) },
    handler: async (p, caller) => (await handler(p, owner(caller))) as Json,
  });
  const id = { type: 'string', description: 'terminal id' } as const;

  // answers also while it is switched off, so the web app can say so
  ctx.action({
    name: 'terminal.list', audience: 'owner', handover: false,
    description: 'The open terminals and the shells of this computer.',
    handler: (_p, caller) => {
      if (enabled()) owner(caller);
      else if (caller.kind !== 'owner' || caller.via) throw new ActionError('The terminal is the owner\'s alone.');
      const list: TerminalList = { enabled: enabled(), limit: MAX_TERMINALS, shells: shells.map(({ id, name }) => ({ id, name })), terminals: [...open.values()].map((t) => t.info()) };
      return list as unknown as Json;
    },
  });

  action('open', 'Open a terminal in a folder or a project.', {
    cwd: { type: 'string', description: 'full path of the folder; without it and without a project: the home folder' },
    project: { type: 'string', description: 'project id or name' },
    shell: { type: 'string', enum: shells.map((s) => s.id), description: `default: ${shells[0].id}` },
  }, [], async (p, device) => {
    const cwd = folderOf(p);
    try { if (!statSync(cwd).isDirectory()) throw new Error(); } catch { throw new ActionError(`The folder ${cwd} does not exist.`); }
    if (open.size + opening >= MAX_TERMINALS) throw new ActionError(`${MAX_TERMINALS} terminals are open already. End one first.`);
    const shell = shells.find((s) => s.id === p.shell) ?? shells[0];
    const t = new Terminal({ id: newId('term'), shell, cwd, device, projectOf });
    opening++;
    try {
      await t.begin();
    } catch (e) {
      throw new ActionError(`${shell.name} did not start: ${(e as Error).message}`);
    } finally { opening--; }
    // switched off, or the server stopped, while the shell came up
    if (stopped || !enabled()) { await t.close(); throw new ActionError('The terminal was switched off.'); }
    open.set(t.id, t);
    await record('terminal.opened', t, `Terminal opened, ${shell.name}`, device);
    return t.info();
  });

  action('run', 'Run a command in a terminal. One that deletes, pushes or changes the system is only named the first time, and runs with confirm.', {
    id, command: { type: 'string', description: 'command line' }, confirm: { type: 'boolean', description: 'run it although it is one of those' },
  }, ['id', 'command'], async (p, device): Promise<TerminalRun> => {
    const t = terminal(p);
    const command = String(p.command);
    if (!command.trim()) throw new ActionError('Type a command first.');
    if (command.length > MAX_COMMAND) throw new ActionError(`A command can have ${MAX_COMMAND} characters at most. Put longer ones into a script file.`);
    if (command.includes('\0')) throw new ActionError('The command holds a zero character.');
    if (t.busy) throw new ActionError('A command is still running here. Wait for it, end it with Ctrl+C, or open another terminal.');
    if (p.confirm !== true) {
      const project = projects()?.forPath(t.cwd);
      const verdict = classify(command, {
        cwd: t.cwd, home: homedir(), flavor: t.shell.kind === 'powershell' ? 'powershell' : 'posix', readFile: readScript,
        root: project && projects()?.pathOf(project.id),
      });
      if (verdict.level === 'owner') return { confirm: verdict.reasons.slice(0, 4) };
    }
    const { id: started } = t.run(command, device);
    await record('terminal.run', t, commandWords(command) || 'a command', device);
    return { started };
  });

  action('input', 'Type a line for the command that runs, or end its input.', {
    id, text: { type: 'string', description: 'the line' }, eof: { type: 'boolean', description: 'no more input (Ctrl+D)' },
  }, ['id'], (p) => {
    const t = terminal(p);
    const text = String(p.text ?? '');
    if (text.length > MAX_INPUT) throw new ActionError('This input is too long.');
    try { t.input(text, p.eof === true); } catch (e) { throw new ActionError((e as Error).message); }
  });

  action('interrupt', 'Ctrl+C: end the running command with everything it started, or what earlier commands left running.', { id }, ['id'], async (p) => ({ ended: await terminal(p).interrupt() }));

  action('read', 'What a terminal printed since a position, and its commands. With rev and wait it answers as soon as something new is there.', {
    id, from: { type: 'number', description: 'position to read from; without it the last part' },
    rev: { type: 'number', description: 'what the last answer gave as rev' }, wait: { type: 'number', description: 'milliseconds to wait for something new, 25000 at most' },
  }, ['id'], async (p, device) => {
    const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : undefined);
    const t = open.get(String(p.id));
    const r = await t?.read({ from: num(p.from), rev: num(p.rev), wait: num(p.wait), device });
    // signed out while it waited
    if (r && !r.gone && gone.has(device)) throw new ActionError('Please sign in.');
    return r ?? { gone: true, commands: [], from: 0, text: '', next: 0, kept: 0, rev: 0 };
  });

  action('close', 'End a terminal, what runs in it, and its history.', { id }, ['id'], async (p, device) => { await end(terminal(p), 'Terminal ended', device); });

  action('tasks', 'What a project offers to run: scripts of package.json and targets of a Makefile.', {
    project: { type: 'string', description: 'project id or name' }, id: { type: 'string', description: 'or a terminal: the project its folder lies in' },
  }, [], (p) => {
    if (!p.id) return tasksOf(folderOf(p));
    const { cwd } = terminal(p);
    const project = projects()?.forPath(cwd);
    const top = project && projects()?.pathOf(project.id);
    return tasksOf(cwd, top && existsSync(top) && inside(top, cwd) ? top : cwd);
  });

  // ── what ends terminals ──

  const gone = new Set<string>();
  ctx.store.on('access.device.revoked', (e) => {
    const device = String(e.data?.device ?? '');
    if (!device) return;
    gone.add(device);
    for (const t of open.values()) {
      t.forget(device);
      if (t.device !== device && t.runningDevice === device) void t.interrupt();
    }
    void endAll('Terminal ended: its device was signed out', (t) => t.device === device);
  });
  ctx.config.onChange(() => { if (!enabled() && open.size) void endAll('Terminal ended: switched off in the settings'); });
  const timer = setInterval(() => {
    for (const t of open.values()) {
      if (t.background) void t.refresh();
      else if (!t.busy && Date.now() - t.usedAt > IDLE_MS) void end(t, 'Terminal ended: not used for 4 hours');
    }
  }, 60_000);
  timer.unref();
  ctx.onStop(async () => {
    stopped = true;
    clearInterval(timer);
    await Promise.all([...open.values()].map((t) => t.close()));
    open.clear();
  });
}

export default defineModule({
  id: 'terminal',
  name: 'Terminal',
  description: 'A terminal for the owner on the signed-in devices. Neither Atlas nor an agent can use it.',
  setup: create,
});
