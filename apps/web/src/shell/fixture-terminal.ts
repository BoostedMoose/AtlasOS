// ?fixture: a terminal that runs nothing. It knows a handful of commands and answers them with invented output, in the
// same pieces and at the same positions as the server would.
import type { Json, ShellId, TerminalCommand, TerminalInfo, TerminalList, TerminalRead, TerminalTasks, Thing } from '@atlas/protocol';
import { COLOUR, ESLINT, TSC_LONG } from '../panels/terminal/samples.ts';

interface Term { info: TerminalInfo; commands: TerminalCommand[]; text: string; rev: number; stop?: () => void; answer?: (line: string) => void }

const open = new Map<string, Term>();
const waiting = new Set<() => void>();
let ids = 0;

const SHELLS: TerminalList['shells'] = [{ id: 'powershell', name: 'PowerShell' }, { id: 'gitbash', name: 'Git Bash' }];
const TASKS: TerminalTasks['tasks'] = [
  { name: 'test', command: 'npm run test', detail: 'node --test', from: 'package.json' },
  { name: 'build', command: 'npm run build', detail: 'tsc && vite build', from: 'package.json' },
  { name: 'lint', command: 'npm run lint', detail: 'eslint .', from: 'package.json' },
  { name: 'dev', command: 'npm run dev', detail: 'vite', from: 'package.json' },
  { name: 'flash', command: 'make flash', detail: 'Makefile', from: 'Makefile' },
];
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

function news(t: Term) { t.rev++; for (const f of [...waiting]) f(); }
function print(t: Term, text: string) { t.text += text; news(t); }

async function play(t: Term, c: TerminalCommand) {
  let on = true;
  t.stop = () => { on = false; };
  const say = async (text: string, ms = 60) => { for (const l of text.split(/(?<=\n)/)) { if (!on) return; print(t, l); await wait(ms); } };
  const line = c.command.trim();
  let code = 0;
  if (/\btest\b/.test(line)) { await say(COLOUR); code = 1; } else if (/\bbuild\b|\btsc\b/.test(line)) { await say(TSC_LONG); code = 2; } else if (/\blint\b/.test(line)) { await say(ESLINT); code = 1; } else if (/^cd\b/.test(line)) {
    const to = line.slice(2).trim().replace(/^["']|["']$/g, ''), sep = t.info.cwd.includes('\\') ? '\\' : '/';
    if (/^([a-z]:|\/)/i.test(to)) t.info.cwd = to; else for (const part of to.split(/[\\/]/)) {
      if (part === '..') t.info.cwd = t.info.cwd.split(sep).slice(0, -1).join(sep) || sep; else if (part && part !== '.') t.info.cwd += sep + part;
    }
  } else if (/\bdev\b/.test(line)) {
    await say('\n  \x1b[32m\x1b[1mVITE\x1b[22m ready in 214 ms\x1b[39m\n\n  \x1b[32m➜\x1b[39m  Local: \x1b[36mhttp://localhost:5173/\x1b[39m\n');
    for (let i = 1; on; i++) { await wait(100); if (on && i % 25 === 0) print(t, `\x1b[2m${new Date().toLocaleTimeString('en-GB')}\x1b[22m \x1b[36m[vite]\x1b[39m page reload src/main.ts\n`); }
  } else if (/\bask\b/.test(line)) {
    print(t, 'What is your name? ');
    const name = await new Promise<string>((r) => { t.answer = r; t.stop = () => { on = false; r(''); }; });
    t.answer = undefined;
    if (on) await say(`Hello ${name}.\n`);
  } else if (/\bflood\b/.test(line)) { for (let i = 0; i < 40 && on; i++) { print(t, Array.from({ length: 100 }, (_, k) => `line ${i * 100 + k + 1} of a long output\n`).join('')); await wait(30); } } else {
    await wait(250);
    await say('Demo: nothing is run here. Try "test", "build", "lint", "dev", "ask", "flood" or "cd".\n');
  }
  c.endedAt = Date.now();
  if (on) c.code = code; else { c.code = null; c.stopped = true; }
  c.end = t.text.length;
  t.stop = undefined;
  delete t.info.running;
  news(t);
}

export async function terminalAction(name: string, p: Record<string, Json>, things: Map<string, Thing>, refuse: (text: string) => Error): Promise<Json> {
  const out = (x: unknown) => structuredClone(x) as Json;
  if (name === 'terminal.list') return out({ enabled: true, shells: SHELLS, limit: 8, terminals: [...open.values()].map((t) => t.info) } satisfies TerminalList);
  if (name === 'terminal.open') {
    const project = things.get(String(p.project)), cwd = String(project?.attrs.path ?? p.cwd ?? 'C:\\Users\\Owner');
    const t: Term = { info: { id: `t${++ids}`, title: project?.name ?? cwd.split(/[\\/]/).pop()!, shell: (p.shell as ShellId) ?? 'powershell', cwd, project: project?.id, createdAt: Date.now() }, commands: [], text: '', rev: 1 };
    open.set(t.info.id, t);
    return out(t.info);
  }
  const t = open.get(String(p.id));
  if (name === 'terminal.read') {
    const from = Number(p.from ?? 0);
    if (t && p.wait && Number(p.rev) === t.rev && from >= t.text.length) {
      await new Promise<void>((r) => { const done = () => { waiting.delete(done); clearTimeout(timer); r(); }, timer = setTimeout(done, Number(p.wait)); waiting.add(done); });
      await wait(40);
    }
    if (!t || !open.has(t.info.id)) return out({ gone: true, commands: [], from: 0, text: '', next: 0, kept: 0, rev: 0 } satisfies TerminalRead);
    return out({ info: t.info, commands: t.commands, from, text: t.text.slice(from), next: t.text.length, kept: 0, rev: t.rev } satisfies TerminalRead);
  }
  if (!t) throw refuse('This terminal has ended.');
  switch (name) {
    case 'terminal.run': {
      const command = String(p.command);
      if (t.info.running) throw refuse('A command is still running here.');
      if (!p.confirm && /\b(rm|del|Remove-Item)\b|git push|make flash/.test(command)) return { confirm: [/git push/.test(command) ? 'pushes to a remote' : /flash/.test(command) ? 'writes to a device' : 'deletes files'] };
      const c: TerminalCommand = { id: t.commands.length + 1, command, cwd: t.info.cwd, startedAt: Date.now(), at: t.text.length };
      t.commands.push(c);
      t.info.running = { id: c.id, startedAt: c.startedAt };
      news(t);
      void play(t, c);
      return { started: c.id };
    }
    case 'terminal.input': print(t, `${String(p.text ?? '')}\n`); t.answer?.(String(p.text ?? '')); return {};
    case 'terminal.interrupt': t.stop?.(); return {};
    case 'terminal.close': t.stop?.(); open.delete(t.info.id); news(t); return {};
    case 'terminal.tasks': return out({ folder: String(things.get(t.info.project ?? '')?.attrs.path ?? t.info.cwd), tasks: t.info.project ? TASKS : [] } satisfies TerminalTasks);
    default: throw refuse(`"${name}" is not available without a server (fixture mode).`);
  }
}
