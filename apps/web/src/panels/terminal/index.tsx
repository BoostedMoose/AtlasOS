// The owner's terminal: command by command, made for the phone. One tab per terminal; the tasks of the project it stands
// in are a tap away. It belongs to the owner alone: Atlas and agents have no action for it.
import { useCallback, useEffect, useMemo, useState } from 'react';
import type { ShellId, TerminalInfo, TerminalTask, TerminalTasks } from '@atlas/protocol';
import { definePanel } from '../../panels.ts';
import { act, onBack, onEvent, useAtlas } from '../../state.ts';
import { attr, Btn, Confirm, cx, Empty, Icon, useKind } from '../../ui/index.tsx';
import { JumpToEnd } from '../../ui/messages.tsx';
import { useStickToEnd } from '../../ui/scroll.ts';
import { openSettings } from '../settings/nav.ts';
import { blocks, EMPTY } from './feed.ts';
import { CommandInput } from './input.tsx';
import { CommandBlock } from './output.tsx';
import { close, follow, loadEarlier, loadList, open, run, setDraft, show, useTerminals } from './store.ts';
import { inFolder } from './typing.ts';
import './terminal.css';

function Start({ onOpened }: { onOpened?: () => void }) {
  const list = useTerminals((s) => s.list)!;
  const projects = useKind('project');
  const recent = useMemo(() => [...projects].filter((p) => attr(p, 'path')).sort((a, b) => Number(attr(b, 'lastActivity') ?? 0) - Number(attr(a, 'lastActivity') ?? 0)), [projects]);
  const [shell, setShell] = useState<ShellId>(list.shells[0]?.id);
  const [find, setFind] = useState('');
  const [busy, setBusy] = useState(false);
  const go = async (where: { project?: string; cwd?: string }) => { if (busy) return; setBusy(true); if (await open({ ...where, shell })) onOpened?.(); setBusy(false); };
  const full = list.terminals.length >= list.limit;
  const shown = recent.filter((p) => p.name.toLowerCase().includes(find.trim().toLowerCase())).slice(0, 30);
  return (
    <div className="tstart scroll">
      <p className="mu">Commands run as your own user on this computer. Only you can use the terminal, on devices you signed in; Atlas and agents cannot.</p>
      {list.shells.length > 1 && <div className="seg" role="radiogroup" aria-label="Shell">{list.shells.map((s) => <button key={s.id} type="button" role="radio" aria-checked={shell === s.id} className={cx(shell === s.id && 'on')} onClick={() => setShell(s.id)}>{s.name}</button>)}</div>}
      {full ? <Empty>{list.limit} terminals are open. End one first.</Empty> : <>
        <input className="inp" value={find} onChange={(e) => setFind(e.target.value)} placeholder="Find a project" aria-label="Find a project" autoCapitalize="none" autoCorrect="off" spellCheck={false} />
        <div className="tplaces" aria-busy={busy || undefined}>
          {!find && <button type="button" disabled={busy} onClick={() => void go({})}><b>Home folder</b></button>}
          {shown.map((p) => <button key={p.id} type="button" disabled={busy} onClick={() => void go({ project: p.id })}><b>{p.name}</b><small>{attr<string>(p, 'path')}</small></button>)}
        </div>
      </>}
    </div>
  );
}

/** Scripts and targets of the project; one whose terminal is busy runs in a new one. */
function Tasks({ t, onAsk }: { t: TerminalInfo; onAsk: (a: { command: string; why: string[] }) => void }) {
  const [found, setFound] = useState<TerminalTasks | null>(null);
  useEffect(() => {
    let off = false;
    act<TerminalTasks>('terminal.tasks', { id: t.id }).then((r) => { if (!off) setFound(r); }).catch(() => { if (!off) setFound(null); });
    return () => { off = true; };
  }, [t.id, t.cwd]);
  if (!found?.tasks.length) return null;
  const start = async (task: TerminalTask) => {
    const to = t.running ? await open({ cwd: found.folder, shell: t.shell }) : t;
    if (!to) return;
    const command = inFolder(task.command, found.folder, to.cwd, to.shell);
    const r = await run(to.id, command);
    if (!r || !('confirm' in r)) return;
    if (to.id === t.id) onAsk({ command, why: r.confirm }); else setDraft(to.id, command);
  };
  return <div className="ttasks" role="group" aria-label="Tasks of the project">{found.tasks.map((task) => <Btn key={task.from + task.name} sm title={`${task.command}: ${task.detail}`} onClick={() => start(task)}>{task.name}</Btn>)}</div>;
}

function Screen({ t }: { t: TerminalInfo }) {
  const feed = useTerminals((s) => s.feeds[t.id]) ?? EMPTY;
  const [ask, setAsk] = useState<{ command: string; why: string[] } | null>(null);
  useEffect(() => follow(t.id), [t.id]);
  const list = useMemo(() => blocks(feed), [feed]);
  const { end, away, jump } = useStickToEnd(feed);
  const again = useCallback((command: string) => { setDraft(t.id, command); setAsk(null); }, [t.id]);
  const before = useCallback(() => loadEarlier(t.id), [t.id]);
  const sign = t.shell === 'powershell' ? '>' : '$';
  return (
    <>
      <div className="tscreen scroll">
        <div className="tcol">
          {!list.length && <div className="mu tnote">{t.cwd}</div>}
          {list.map((b, i) => <CommandBlock key={b.command.id} b={b} sign={sign} home={list[i - 1]?.command.cwd !== b.command.cwd ? b.command.cwd : undefined} onAgain={again} onEarlier={before} />)}
          {!!t.background && !t.running && <div className="tnote">{t.background === 1 ? 'A process' : `${t.background} processes`} started here still {t.background === 1 ? 'runs' : 'run'} in the background. <Btn sm kind="ghost" onClick={() => act('terminal.interrupt', { id: t.id })}>End {t.background === 1 ? 'it' : 'them'}</Btn></div>}
          <div ref={end} />
          {away && <div className="jumpbox"><JumpToEnd onClick={jump} /></div>}
        </div>
      </div>
      <Tasks t={t} onAsk={setAsk} />
      {!t.running && list.length > 0 && list[list.length - 1].command.cwd !== t.cwd && <div className="tcwd here">{t.cwd}</div>}
      <CommandInput t={t} commands={feed.commands} ask={ask} setAsk={setAsk} onRun={jump} />
    </>
  );
}

function Terminal() {
  const { list, problem, current } = useTerminals();
  const online = useAtlas((s) => s.connection === 'online');
  const [adding, setAdding] = useState(false);
  const [ending, setEnding] = useState(false);
  useEffect(() => {
    if (online) void loadList();
    // another device opened or ended one, or started something
    const offEvent = onEvent((e) => { if (e.type.startsWith('terminal.') || e.type === 'config.changed') void loadList(); });
    const offBack = onBack(() => void loadList());
    return () => { offEvent(); offBack(); };
  }, [online]);
  const t = list?.terminals.find((x) => x.id === current);
  useEffect(() => { setAdding(false); setEnding(false); }, [current]);

  if (!list) return <div className="pb"><Empty>{problem ? (/^Unknown action/.test(problem) ? 'This AtlasOS server has no terminal yet. Restart AtlasOS once (Settings → Advanced).' : problem) : 'Loading…'}</Empty></div>;
  if (!list.enabled) return <div className="pb"><Empty action={<Btn sm kind="ghost" onClick={() => openSettings('access', null, 'access.terminal')}>Open Settings</Btn>}>The terminal is switched off.</Empty></div>;
  const choose = adding || !t;
  return (
    <div className="term">
      {list.terminals.length > 0 && (
        <div className="ttabs">
          <div className="ttabrow" role="tablist" aria-label="Terminals">
            {list.terminals.map((x) => (
              <button key={x.id} type="button" role="tab" aria-selected={!choose && x.id === current} className={cx(!choose && x.id === current && 'on')} title={x.cwd} onClick={() => { show(x.id); setAdding(false); }}>
                {x.running && <i className="dot teal" />}{x.title}
              </button>
            ))}
          </div>
          <button type="button" className={cx('ib', choose && 'on')} aria-label="New terminal" onClick={() => setAdding(!adding)}><Icon d="M12 5v14M5 12h14" /></button>
          {t && !choose && <Btn sm kind="ghost" onClick={() => (t.running || t.background ? setEnding(true) : close(t.id))}>End</Btn>}
        </div>
      )}
      {ending && t && !choose && <div className="tend"><Confirm text="Something still runs here. End it together with the terminal?" label="End" onCancel={() => setEnding(false)} onGo={() => close(t.id)} /></div>}
      {choose ? <Start onOpened={() => setAdding(false)} /> : <Screen key={t.id} t={t} />}
    </div>
  );
}

export default definePanel({ id: 'terminal', title: 'Terminal', slot: 'dock', order: 35, wide: true, icon: 'M4 5h16v14H4zM7.5 9.5l3 2.5-3 2.5M12.5 15h4', component: Terminal });
