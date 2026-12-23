// Usage: subscription limits with the age of each value, tokens, the local model, machines and their drives.
import { useMemo } from 'react';
import type { LimitGauge, MachineStats, Thing } from '@atlas/protocol';
import { definePanel } from '../../panels.ts';
import { useAtlas } from '../../state.ts';
import { attr, bareMachine, cx, Dot, Empty, fmtAgo, fmtGb, fmtIn, Gauge, go, Panel, statsFor, toneOf, useNow, useSlot } from '../../ui/index.tsx';
import { Tokens } from './Tokens.tsx';
import './status.css';

const PROVIDER: Record<string, string> = { claude: 'Claude', codex: 'Codex', local: 'Local', gemini: 'Gemini' };
const WINDOW: Record<string, string> = { '5h': '5-hour', week: 'weekly', weekly: 'weekly', day: 'daily' };

function resetText(l: LimitGauge, now: number) {
  if (!l.resetsAt) return '';
  const d = new Date(l.resetsAt);
  if (l.resetsAt - now > 24 * 3600_000) return `resets ${d.toLocaleDateString('en-GB', { weekday: 'short' })} ${d.toTimeString().slice(0, 5)}`;
  return `resets in ${fmtIn(l.resetsAt, now)}`;
}

function Limit({ l, now }: { l: LimitGauge; now: number }) {
  const age = now - l.seenAt;
  const stale = age > 15 * 60_000;
  return (
    <Gauge
      name={`${PROVIDER[l.provider] ?? l.provider} · ${WINDOW[l.window] ?? l.window}`}
      value={l.usedPct == null ? '–' : `${Math.round(l.usedPct)}%`}
      pct={l.usedPct}
      title={`seen ${new Date(l.seenAt).toLocaleTimeString()}`}
      sub={<>{resetText(l, now)}{resetText(l, now) ? ' · ' : ''}<span className={cx(stale && 'warn')}>seen {fmtAgo(l.seenAt, now)}</span></>}
    />
  );
}

function LocalModel({ model, stats, things, sessions, note }: { model: Thing; stats?: MachineStats; things: Record<string, Thing>; sessions: number; note?: string }) {
  const vram = attr<number>(model, 'vramGb');
  const total = stats?.gpu?.vramTotalGb ?? 16;
  const tps = attr<number>(model, 'tokensPerSec') ?? stats?.gpu?.tokensPerSec;
  const holder = stats?.gpu?.holder;
  const loaded = attr<boolean>(model, 'loaded') !== false && model.state !== 'stopped' && model.state !== 'offline';
  const holderName = holder ? things[holder]?.name ?? holder.replace(/^[a-z]+:/, '') : null;
  return (
    <Gauge
      name={<button onClick={() => go(model.id)} title="Show the model">Local · {model.name}</button>}
      value={loaded ? 'no cap' : attr(model, 'asleep') ? 'asleep' : 'unloaded'}
      tone="teal"
      pct={vram != null ? (vram / total) * 100 : 0}
      sub={[
        loaded ? `${vram != null ? `${vram} GB VRAM` : ''}${tps ? ` · ${Math.round(tps)} tok/s` : ''}` : note ?? 'not loaded',
        holderName && holder !== model.id ? `GPU held by ${holderName}` : null,
        `${sessions} agent${sessions === 1 ? '' : 's'}`,
      ].filter(Boolean).join(' · ')}
    />
  );
}

function machineLine(s: MachineStats | undefined) {
  if (!s) return 'no data yet';
  if (s.gpu) return `GPU ${Math.round(s.gpu.utilPct)}% · ${s.gpu.vramUsedGb.toFixed(1)}/${Math.round(s.gpu.vramTotalGb)} GB`;
  return `CPU ${Math.round(s.cpuPct)}% · RAM ${s.ramUsedGb.toFixed(1)}/${Math.round(s.ramTotalGb)} GB`;
}

function Drives({ machine, things }: { machine: string; things: Thing[] }) {
  const drives = things.filter((t) => t.kind === 'drive' && t.parent === machine);
  return (
    <>
      {drives.map((d) => {
        const used = attr<number>(d, 'usedGb') ?? 0;
        const total = attr<number>(d, 'totalGb') ?? 0;
        const u = total ? used / total : 0;
        return (
          <button key={d.id} className="dmini" onClick={() => go(d.id)}>
            <span className={cx('dk', /network|cifs|nfs|smb/i.test(String(attr(d, 'fsType') ?? '')) && 'net')}>{attr<string>(d, 'mount') ?? '?'}</span>
            <span className="nm">{attr<string>(d, 'label') ?? d.name} <small>{String(attr(d, 'fsType') ?? '').split(/[·,]/).pop()?.trim()}</small></span>
            <span className="mb"><i className={cx(u > 0.85 && 'warn')} style={{ width: `${Math.round(u * 100)}%` }} /></span>
            <span className="fr">{total ? fmtGb(total - used) : '–'}</span>
          </button>
        );
      })}
    </>
  );
}

function Gauges({ drives }: { drives: boolean }) {
  const limits = useAtlas((s) => s.limits);
  const stats = useAtlas((s) => s.stats);
  const thingsMap = useAtlas((s) => s.things);
  const sessions = useAtlas((s) => s.sessions);
  const now = useNow(15_000);
  const things = useMemo(() => Object.values(thingsMap), [thingsMap]);
  const machines = useMemo(() => things.filter((t) => t.kind === 'machine').sort((a, b) => Number(!!b.attrs.local) - Number(!!a.attrs.local) || a.name.localeCompare(b.name)), [things]);
  const models = useMemo(() => things.filter((t) => t.kind === 'model'), [things]);
  const localAgents = Object.values(sessions).filter((s) => s.provider === 'local' && ['running', 'starting', 'waiting'].includes(s.state)).length;
  const order = (l: LimitGauge) => (l.provider === 'claude' ? 0 : l.provider === 'codex' ? 1 : 2) * 10 + (l.window === '5h' ? 0 : 1);
  // the local model has no cap: its row below says how it is; its limit entry only carries a note
  const sorted = [...limits].filter((l) => !(l.provider === 'local' && models.length)).sort((a, b) => order(a) - order(b));
  const localNote = limits.find((l) => l.provider === 'local')?.note;
  const machineIds = new Set(machines.map((m) => bareMachine(m.id)));
  const orphanStats = Object.values(stats).filter((s) => !machineIds.has(bareMachine(s.machine)));

  return (
    <div className="pb">
      <section className="usec" aria-label="Subscriptions">
      <span className="cap">Subscriptions</span>
      {sorted.map((l) => <Limit key={`${l.provider}:${l.window}`} l={l} now={now} />)}
      {!sorted.length && <Empty>No limit values yet. Claude's arrive while a session runs; Codex's when its login answers.</Empty>}
      </section>
      <Tokens full={drives} />
      <section className="usec" aria-label="Computers">
      <span className="cap">{machines.length > 1 ? 'Computers' : 'This computer'}</span>
      {models.map((m) => <LocalModel key={m.id} model={m} stats={statsFor(stats, m.parent) ?? Object.values(stats).find((s) => s.gpu)} things={thingsMap} sessions={localAgents} note={localNote} />)}
      {machines.map((m) => {
        const s = statsFor(stats, m.id);
        return (
          <div key={m.id}>
            <button className="mrow" onClick={() => go(m.id)} title={s ? `CPU ${Math.round(s.cpuPct)}% · RAM ${s.ramUsedGb.toFixed(1)}/${Math.round(s.ramTotalGb)} GB` : undefined}>
              <span className="n"><Dot tone={s ? (Date.now() - s.ts > 120_000 ? 'idle' : toneOf(m.state ?? 'ok')) : 'idle'} />{m.name}</span>
              <span className="v">{machineLine(s)}</span>
            </button>
            {drives && <Drives machine={m.id} things={things} />}
          </div>
        );
      })}
      {orphanStats.map((s) => (
        <div key={s.machine} className="mrow"><span className="n"><Dot />{bareMachine(s.machine)}</span><span className="v">{machineLine(s)}</span></div>
      ))}
      </section>
    </div>
  );
}

function Status() {
  const slot = useSlot();
  if (slot === 'rail') return <Panel title="Usage & machines" right="live"><Gauges drives={false} /></Panel>;
  return <Gauges drives />;
}

export default definePanel({
  id: 'status',
  title: 'Usage',
  slot: 'dock',
  order: 35,
  icon: 'M4 18a8 8 0 1 1 16 0M12 18l4-6',
  component: Status,
});
