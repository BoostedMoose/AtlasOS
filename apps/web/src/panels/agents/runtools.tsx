// What the owner can do with a run beside writing to it: let it go on after a limit, see how full its context is and
// compact it, ask for a plan first, send one of its commands or skills, and look at its MCP servers.
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { RunCommand, RunExtras, RunServer, Session } from '@atlas/protocol';
import { act, useAtlas } from '../../state.ts';
import { Btn, call, Chevron, CloseIcon, cx, fire, fmtTok, message } from '../../ui/index.tsx';
import { Popover } from '../../ui/models.tsx';
import { isLive, useTalk } from '../../ui/talk.ts';
import '../../ui/ask.css';

const has = (name: string) => useAtlas.getState().actions.some((a) => a.name === name);

/** The run stopped at a limit and nothing in the conversation offers to let it go on (any more). */
export function PauseBar({ s }: { s: Session }) {
  const asked = useAtlas((st) => st.attention.some((a) => a.state === 'open' && a.key === `run-pause:${s.id}`));
  if (!s.paused || isLive(s) || asked) return null;
  const waits = s.paused.why === 'subscription' && !!s.paused.until && s.paused.until > Date.now();
  const text = s.paused.why === 'owner' ? 'Paused by you' : s.step?.startsWith('paused') ? `P${s.step.slice(1)}` : s.paused.why === 'subscription' ? 'Paused: the subscription limit is reached' : 'Paused: a limit of this run is reached';
  return (
    <div className="pausebar" role="status">
      <span>{text}.{s.paused.auto ? ' It then goes on by itself.' : ''}</span>
      <Btn sm kind={waits ? 'plain' : 'pri'} onClick={() => fire('agent.goOn', { session: s.id })} title={waits ? 'The limit may not have reset yet' : s.paused.why === 'owner' ? 'It goes on where it stopped' : 'It goes on where it stopped, with another portion of the same size'}>{waits ? 'Try now' : 'Continue'}</Btn>
    </div>
  );
}

/** Lets the run stand still. Interrupt cuts off what runs; this lets the step end first. */
export function PauseButton({ s }: { s: Session }) {
  if (s.mandate || s.paused || !has('agent.pause')) return null;
  const pause = () => call<{ now: boolean }>('agent.pause', { session: s.id }).then((r) => useAtlas.getState().toast(r.now ? 'Paused. "Continue" lets it go on' : 'It pauses when the step that runs now is done. Press again to stop it at once'));
  return <Btn sm kind="ghost" onClick={pause} title="Let the step that runs now end, then stand still until you continue">Pause</Btn>;
}

/** How full the model's context window is. */
export function ContextRow({ s, compact }: { s: Session; compact: boolean }) {
  const c = s.context;
  if (!c?.window) return null;
  const pct = Math.min(100, Math.round((c.tokens / c.window) * 100));
  const soon = c.tokens >= (c.autoAt ?? c.window) * 0.85;
  return (
    <div className="ctxrow" title={`${c.tokens.toLocaleString()} of ${c.window.toLocaleString()} tokens${c.autoAt ? `. At ${fmtTok(c.autoAt)} the agent sums up by itself what happened so far` : ''}`}>
      <span>Context {pct}% of {fmtTok(c.window)}</span>
      <span className={cx('ctxbar', soon && 'warn')} role="meter" aria-label="Context used" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct}><i style={{ width: `${pct}%` }} /></span>
      {compact && s.controllable && has('agent.compact') && <Btn sm disabled={isLive(s)} onClick={() => fire('agent.compact', { session: s.id })} title={isLive(s) ? 'Possible when its turn is over' : 'The agent sums up what happened so far and goes on with that'}>Compact</Btn>}
    </div>
  );
}

/** Planning is on for the next message; a tap takes it back. */
export const PlanChip = ({ off }: { off: () => void }) => <button type="button" className="planchip" onClick={off} title="The agent changes nothing until you approve its plan. Tap to turn off">Plan first<CloseIcon /></button>;

interface Extras extends RunExtras { live: boolean; hooks?: boolean }
const SERVER: Record<RunServer['status'], [string, string]> = { connected: ['connected', 'ok'], failed: ['failed', 'bad'], 'needs-auth': ['needs sign-in', 'warn'], pending: ['connecting', ''], disabled: ['off', ''] };

/** The "/" button: planning, the commands and skills of the session, and its MCP servers. */
export function SlashButton({ s, draft, field, plan }: { s: Session; draft: string; field: React.RefObject<HTMLTextAreaElement | null>; plan?: { on: boolean; set: (on: boolean) => void } }) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const close = (refocus = true) => { setOpen(false); if (refocus) button.current?.focus(); };
  const pick = (c: RunCommand) => {
    // what is written already becomes what the command is about
    const text = (useTalk.getState().drafts[draft] ?? '').trim();
    useTalk.getState().setDraft(draft, `/${c.name} ${text}`);
    setOpen(false);
    setTimeout(() => { const el = field.current; el?.focus(); el?.setSelectionRange(el.value.length, el.value.length); }, 0);
  };
  return (
    <>
      <button ref={button} type="button" className="mact" aria-haspopup="dialog" aria-expanded={open} title="Commands, skills and MCP servers" aria-label="Commands, skills and MCP servers" onClick={() => setOpen(!open)}><b>/</b></button>
      {open && button.current && createPortal(<SlashMenu anchor={button.current} s={s} plan={plan} pick={pick} close={close} />, button.current.closest('.atlas-root') ?? document.body)}
    </>
  );
}

function SlashMenu({ anchor, s, plan, pick, close }: { anchor: HTMLElement; s: Session; plan?: { on: boolean; set: (on: boolean) => void }; pick: (c: RunCommand) => void; close: (refocus?: boolean) => void }) {
  const [x, setX] = useState<Extras | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [servers, setServers] = useState(false);
  const [find, setFind] = useState('');
  useEffect(() => { act<Extras>('agent.extras', { session: s.id }).then(setX, (e) => setError(message(e))); }, [s.id]);
  const words = find.toLowerCase().trim();
  const list = (x?.commands ?? []).filter((c) => `${c.name} ${c.description ?? ''}`.toLowerCase().includes(words));
  const group = (title: string, of: RunCommand[]) => of.length > 0 && (
    <div role="group" aria-label={title}>
      <div className="mg"><span className="cap">{title}</span></div>
      {of.map((c) => <button key={c.name} type="button" className="mi" onClick={() => pick(c)}><span className="n">/{c.name}{c.hint && <small>{c.hint}</small>}</span>{c.description && <span className="d">{c.description}</span>}</button>)}
    </div>
  );
  return (
    <Popover anchor={anchor} label="Commands, skills and MCP servers" close={close} fit={`${!!x}${servers}`}>
      {servers && x ? <Servers s={s} x={x} back={() => setServers(false)} setHooks={(hooks) => setX({ ...x, hooks })} /> : (
        <>
          {plan && (
            <button type="button" className="mthink" role="switch" aria-checked={plan.on} onClick={() => plan.set(!plan.on)}>
              <span><span className="n">Plan first</span><span className="d">With your next message: it looks and thinks, changes nothing, and shows you a plan to approve.</span></span>
              <i className={cx('sw', plan.on && 'on')} />
            </button>
          )}
          {x && <button type="button" className="mi" onClick={() => setServers(true)}><span className="n">MCP servers</span><span className="d">{x.servers.length ? x.servers.map((v) => v.name).join(', ') : 'None reported'}</span><Chevron dir="right" /></button>}
          {!x && <div className="mg">{error ?? 'Asking the agent…'}</div>}
          {x && !x.commands.length && <div className="mwhy">The commands and skills are known once this run has worked since AtlasOS started.</div>}
          {x && x.commands.length > 8 && <div className="mfind"><input className="inp" value={find} onChange={(e) => setFind(e.target.value)} placeholder="Find a command or skill" aria-label="Find a command or skill" /></div>}
          {group('Skills', list.filter((c) => c.kind === 'skill'))}
          {group('Commands', list.filter((c) => c.kind === 'command'))}
          {x && x.commands.length > 0 && !list.length && <div className="mwhy">Nothing fits.</div>}
        </>
      )}
    </Popover>
  );
}

function Servers({ s, x, back, setHooks }: { s: Session; x: Extras; back: () => void; setHooks: (on: boolean) => void }) {
  const project = useAtlas((st) => (s.project ? st.things[s.project]?.name : undefined));
  return (
    <>
      <button type="button" className="mi" onClick={back}><span className="n">‹ MCP servers</span></button>
      <div className="mwhy">{x.servers.length ? `Programs and services that give this agent more tools. Each use goes through the rules like any other step.${x.live ? '' : ' As last reported: the agent is not running now.'}` : x.at ? 'This agent has none.' : 'Known once this run has worked since AtlasOS started.'}</div>
      {x.servers.map((v) => {
        const [word, tone] = SERVER[v.status] ?? [v.status, ''];
        return (
          <div key={v.name} className="mi" title={v.tools?.join(', ')}>
            <span className="n">{v.name}{v.scope && <small>{v.scope}</small>}</span>
            <span className={cx('st', tone)}>{word}</span>
            {(v.error || v.tools) && <span className="d">{v.error ?? `${v.tools!.length} ${v.tools!.length === 1 ? 'tool' : 'tools'}`}</span>}
          </div>
        );
      })}
      {s.project && x.hooks !== undefined && has('agent.hooks') && (
        <>
          <button type="button" className="mthink" role="switch" aria-checked={x.hooks} onClick={() => void call('agent.hooks', { project: s.project, on: !x.hooks }).then(() => setHooks(!x.hooks), () => undefined)}>
            <span><span className="n">Hooks and project servers</span><span className="d">For every Claude run in {project ?? 'this project'}, from its next start.</span></span>
            <i className={cx('sw', x.hooks && 'on')} />
          </button>
          <div className="mwhy">On: programs named in your and the project&#39;s Claude settings (hooks, servers in .mcp.json) start with a run, without a question. Off: they do not; skills, commands and CLAUDE.md still load. Off does not make a project safe that you do not trust: its other settings still load.</div>
        </>
      )}
    </>
  );
}
