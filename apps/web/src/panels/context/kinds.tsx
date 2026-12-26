// What the selected thing is and what can be done with it, one view per kind; a generic view for kinds modules add.
import { useEffect, useMemo, useState } from 'react';
import type { Thing } from '@atlas/protocol';
import { act, useAtlas } from '../../state.ts';
import { useHandoff } from '../../ui/bus.ts';
import { DispatchForm } from '../../ui/dispatch.tsx';
import {
  attr, Btn, call, cx, Dot, Empty, Facts, FileIcon, fileKind, fire, fmtAgo, fmtDate, fmtGb, fmtSize, Gauge, go, Kind, machineOf, Md,
  message, openPanel, Pill, Sec, sessionName, Stats, statsFor, typeOf, useNow,
} from '../../ui/index.tsx';
import { openConversation } from '../../ui/talk.ts';
import { AppButtons, stateOf, ThingLog, where } from '../../ui/things.tsx';
import { RunView } from '../agents/run.tsx';
import { FileBody } from '../files/index.tsx';
import { openSettings } from '../settings/nav.ts';
import { openInProject } from '../terminal/store.ts';
import { openGit } from '../git/store.ts';
import { readable } from '../../shell/nav.ts';
import { thingOf } from '../../shell/overlay.ts';
import { NapButton, napText } from '../../ui/nap.tsx';
import type { Nap } from '../../ui/nap.tsx';
import { AgentsHere, AttrTable, Head, LIVE, originCounts, Relations, RelRow, SessionLine, stateTone, useChildren, useRelations, useSessionsOf } from './parts.tsx';

const browse = (thing: Thing) => openPanel('files', thing.id);
const showFile = (path: string) => { useHandoff.getState().showFile(path); openPanel('files'); };
const langs = (t: Thing) => (attr<string[]>(t, 'languages') ?? []).join(' · ');

function placeOf(t: Thing, things: Record<string, Thing>) {
  let p = t.parent ? things[t.parent] : undefined;
  for (let i = 0; p && i < 6 && p.kind !== 'place'; i++) p = p.parent ? things[p.parent] : undefined;
  return p;
}

function DriveRow({ d, extra }: { d: Thing; extra?: string }) {
  const used = attr<number>(d, 'usedGb') ?? 0;
  const total = attr<number>(d, 'totalGb') ?? 0;
  return (
    <button className="drow" onClick={() => go(d.id)}>
      <span className={cx('dk', /network|cifs|nfs|smb/i.test(String(attr(d, 'fsType') ?? '')) && 'net')}>{attr<string>(d, 'mount') ?? '?'}</span>
      <span className="nm">{attr<string>(d, 'label') ?? d.name}<small>{[attr<string>(d, 'fsType'), extra].filter(Boolean).join(' · ')}</small></span>
      <span className="mono mu">{total ? `${fmtGb(total - used)} free` : ''}</span>
    </button>
  );
}

function PlaceRow({ p, indent }: { p: Thing; indent?: boolean }) {
  const kids = useChildren(p.id, 'project');
  const files = attr<number>(p, 'files');
  const size = attr<number>(p, 'sizeGb');
  return (
    <button className={cx('plrow', indent && 'ind')} onClick={() => go(p.id)}>
      <FileIcon kind={attr(p, 'kind') === 'projects' ? 'par' : 'dir'} />
      <span className="nm">{p.name}<small>{attr<string>(p, 'path')}</small></span>
      <span className="ag">{attr(p, 'kind') === 'projects' ? `${kids.length} projects` : files != null ? `${files.toLocaleString('en')} files` : ''}{size != null ? ` · ${fmtGb(size)}` : ''}</span>
    </button>
  );
}

function ProjectRow({ p, now: _now }: { p: Thing; now: number }) {
  const sessions = useSessionsOf(p.id).filter((s) => LIVE.has(s.state));
  const things = useAtlas((s) => s.things);
  const waiting = sessions.some((s) => s.state === 'waiting');
  const place = placeOf(p, things);
  return (
    <button className="prow" onClick={() => go(p.id)}>
      <Dot tone={waiting ? 'warn' : sessions.length ? 'ok' : 'idle'} />
      <span className="nm">{p.name}</span>
      <span className="sl">{place?.name ?? ''}</span>
      <span className="ag">{sessions.length || '–'}</span>
    </button>
  );
}

// ── estate: nothing selected ──

export function Estate() {
  const things = useAtlas((s) => s.things);
  const now = useNow(1000);
  const sessions = useSessionsOf();
  const rels = useRelations(undefined);
  const all = useMemo(() => Object.values(things), [things]);
  const machines = all.filter((t) => t.kind === 'machine');
  const drives = all.filter((t) => t.kind === 'drive').sort((a, b) => Number(!!things[b.parent ?? '']?.attrs.local) - Number(!!things[a.parent ?? '']?.attrs.local) || a.name.localeCompare(b.name));
  const places = all.filter((t) => t.kind === 'place');
  const projects = all.filter((t) => t.kind === 'project').sort((a, b) => (Number(attr(b, 'lastActivity') ?? 0) - Number(attr(a, 'lastActivity') ?? 0)));
  const live = sessions.filter((s) => LIVE.has(s.state));
  const pending = rels.filter((r) => r.status === 'pending' || (r.origin === 'suggested' && r.status !== 'active'));
  const loosePlaces = places.filter((p) => !drives.some((d) => d.id === p.parent));
  return (
    <>
      <Head cap="Estate" right={`${machines.length} machine${machines.length === 1 ? '' : 's'} · ${places.length} places · ${projects.length} projects`} />
      <div className="cx">
        <Sec first label="Running now" right={`${live.length} agents`} />
        {live.map((s) => <SessionLine key={s.id} s={s} now={now} />)}
        {!live.length && <Empty action={<Btn sm kind="ghost" onClick={() => openConversation({ kind: 'new-agent' })}>Dispatch an agent</Btn>}>No agent is running.</Empty>}

        <Sec label="Drives & places" right={<button className="lnk" onClick={() => openSettings('places', 'add')}>+ Add folder</button>} />
        {drives.map((d) => (
          <div key={d.id}>
            <DriveRow d={d} extra={things[d.parent ?? '']?.name} />
            {places.filter((p) => p.parent === d.id).map((p) => <PlaceRow key={p.id} p={p} indent />)}
          </div>
        ))}
        {loosePlaces.map((p) => <PlaceRow key={p.id} p={p} />)}
        {!places.length && <Empty action={<Btn sm kind="ghost" onClick={() => openSettings('places', 'add')}>Add a folder</Btn>}>No places yet. Register a folder (Development, Documents, a share) and AtlasOS maps what is in it.</Empty>}

        <Sec label="Projects" right="place · agents" />
        {projects.map((p) => <ProjectRow key={p.id} p={p} now={now} />)}
        {!projects.length && <Empty>No projects found yet. A place of kind “projects” turns every subfolder with git or a build file into a project.</Empty>}

        <Sec label="Relations" right={originCounts(rels) || undefined} />
        {pending.map((r) => <RelRow key={r.id} r={r} />)}
        {!pending.length && <Empty>No suggestions waiting.</Empty>}
        <div className="sub" style={{ marginTop: 8 }}>AtlasOS detects relations from files and agent activity; the local model suggests the rest.</div>
      </div>
    </>
  );
}

// ── machine ──

function Machine({ t }: { t: Thing }) {
  const stats = useAtlas((s) => statsFor(s.stats, t.id));
  const drives = useChildren(t.id, 'drive');
  const kids = useChildren(t.id);
  const apps = kids.filter((k) => k.kind === 'app');
  const models = kids.filter((k) => k.kind === 'model');
  const now = useNow(5000);
  const g = stats?.gpu;
  return (
    <>
      <Head cap="Machine" right={attr<string>(t, 'host')} />
      <div className="cx">
        <div className="ttl">{t.name}</div>
        <div className="sub mono">{[attr<string>(t, 'os'), attr<string>(t, 'host'), attr(t, 'local') ? 'this machine' : 'remote'].filter(Boolean).join(' · ')}</div>
        {t.summary && <div className="mission">{t.summary}</div>}
        {stats ? (
          <>
            <Stats items={[['CPU', `${Math.round(stats.cpuPct)}%`], ['RAM', `${stats.ramUsedGb.toFixed(1)}/${Math.round(stats.ramTotalGb)}`], ...(g ? [['GPU', `${Math.round(g.utilPct)}%`], ['VRAM', `${g.vramUsedGb.toFixed(1)}/${Math.round(g.vramTotalGb)}`]] as [string, string][] : [])]} />
            <div className="sub mono">{g ? `${g.name}${g.holder ? ` · held by ${useAtlas.getState().things[g.holder]?.name ?? g.holder}` : ''} · ` : ''}updated {fmtAgo(stats.ts, now)}</div>
          </>
        ) : <Empty>No live numbers from this machine yet.</Empty>}
        <Sec label="Drives" right={String(drives.length)} />
        {drives.map((d) => <DriveRow key={d.id} d={d} />)}
        {!drives.length && <Empty>No drives known.</Empty>}
        {apps.length > 0 && (
          <>
            <Sec label="Hosted apps" right={String(apps.length)} />
            {apps.map((a) => (
              <div key={a.id} className="app">
                <div className="n"><Dot tone={stateTone(a)} /><button onClick={() => go(a.id)}>{a.name}</button></div>
                <div className="w">{stateOf(a)}</div>
                <AppButtons app={a} />
              </div>
            ))}
          </>
        )}
        {models.length > 0 && (
          <>
            <Sec label="Local models" />
            {models.map((m) => (
              <button key={m.id} className="row" onClick={() => go(m.id)}>
                <Dot tone={attr<boolean>(m, 'loaded') === false ? 'idle' : 'ok'} />
                <span style={{ minWidth: 0 }}><div className="n">{m.name}<small>{attr<string>(m, 'name')}</small></div></span>
                <span className="e">{attr<number>(m, 'vramGb') != null ? `${attr<number>(m, 'vramGb')} GB` : ''}</span>
              </button>
            ))}
          </>
        )}
        <Sec label="Recent" />
        <ThingLog thing={t.id} limit={12} />
      </div>
    </>
  );
}

// ── drive ──

function Drive({ t }: { t: Thing }) {
  const things = useAtlas((s) => s.things);
  const places = useChildren(t.id, 'place');
  const used = attr<number>(t, 'usedGb') ?? 0;
  const total = attr<number>(t, 'totalGb') ?? 0;
  const pct = total ? (used / total) * 100 : null;
  const machine = t.parent ? things[t.parent] : undefined;
  const mount = attr<string>(t, 'mount');
  return (
    <>
      <Head cap="Drive" right={[machine?.name, mount].filter(Boolean).join(' · ')} />
      <div className="cx">
        <div className="ttl">{t.name}</div>
        <div className="sub mono">{attr<string>(t, 'fsType')}</div>
        {total > 0 && <div style={{ marginTop: 8 }}><Gauge name={`${fmtGb(used)} used of ${fmtGb(total)}`} value={`${Math.round(pct!)}%`} pct={pct} sub={`${fmtGb(total - used)} free`} /></div>}
        <Sec label="Places on this drive" right={String(places.length)} />
        {places.map((p) => <PlaceRow key={p.id} p={p} />)}
        {!places.length && <Empty action={<Btn sm kind="ghost" onClick={() => openSettings('places', 'add')}>Add a folder</Btn>}>No place registered on this drive.</Empty>}
        {mount && <><Sec label="Contents" right="name · type · size · modified" /><FolderList path={mount} /></>}
        {readable(mount, things) && <div className="acts" style={{ marginTop: 12 }}><Btn kind="ghost" onClick={() => fire('file.reveal', { path: mount })}>Open in file manager</Btn></div>}
      </div>
    </>
  );
}

// ── place ──

function FolderList({ path, limit = 40 }: { path: string; limit?: number }) {
  const [entries, setEntries] = useState<{ name: string; path: string; dir: boolean; size?: number; modified?: number }[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const now = useNow(60_000);
  const open = useAtlas((s) => readable(path, s.things));
  useEffect(() => {
    let off = false;
    setEntries(null);
    setError(null);
    act<{ entries: typeof entries }>(open ? 'file.list' : 'fs.list', { path }).then((r) => { if (!off) setEntries(r?.entries ?? []); }).catch((e) => { if (!off) { setEntries([]); setError(message(e)); } });
    return () => { off = true; };
  }, [path, open]);
  if (error) return <div className="empty bad">{error}</div>;
  if (!entries) return <Empty>Loading…</Empty>;
  const list = [...entries].sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name, undefined, { numeric: true }));
  return (
    <div className="lst">
      <div className="lh"><span /><span>Name</span><span>Type</span><span>Size</span><span>Modified</span></div>
      <div className="lb">
        {list.slice(0, limit).map((e) => (
          <button key={e.path} className="lr" disabled={!open} onClick={() => showFile(e.path)}>
            <FileIcon kind={fileKind(e.name, e.dir)} />
            <span className="nm">{e.name}</span>
            <span className="ty">{typeOf(e.name, e.dir)}</span>
            <span className="sz">{e.dir ? '' : fmtSize(e.size)}</span>
            <span className={cx('md2', e.modified && now - e.modified < 2 * 86400_000 && 'tt')}>{fmtDate(e.modified, now)}</span>
          </button>
        ))}
      </div>
      <div className="lf">{list.length > limit ? `Showing ${limit} of ${list.length} · ${open ? 'open Files for the rest' : 'the map shows more'}` : `${list.length} item${list.length === 1 ? '' : 's'}`}</div>
    </div>
  );
}

function Place({ t }: { t: Thing }) {
  const things = useAtlas((s) => s.things);
  const projects = useChildren(t.id, 'project');
  const drive = t.parent ? things[t.parent] : undefined;
  const machine = machineOf(t, things);
  const isProjects = attr(t, 'kind') === 'projects';
  const now = useNow(5000);
  const path = attr<string>(t, 'path');
  const files = attr<number>(t, 'files');
  return (
    <>
      <Head cap="Place" right={[machine?.name, drive?.name].filter(Boolean).join(' · ')} />
      <div className="cx">
        <div className="ttl">{t.name}</div>
        <div className="sub mono">{path}</div>
        {drive && <><Sec label="Drive" /><DriveRow d={drive} /></>}
        <div style={{ marginTop: 8 }}>
          <Stats items={[
            isProjects ? ['projects', String(projects.length)] : ['kind', 'files'],
            ['files', files != null ? (files >= 1e4 ? `${(files / 1000).toFixed(1)} k` : files.toLocaleString('en')) : '–'],
            ['size', fmtGb(attr<number>(t, 'sizeGb'))],
            ['zone', attr<string>(t, 'zone') ?? '–'],
          ]} />
        </div>
        <div className="mission">{isProjects
          ? 'A parent folder: every subfolder with git, a build or a package file became a project. Plain subfolders stay folders.'
          : 'A folder place: AtlasOS indexes names, sizes and dates so you can search and browse down to any file. No agents or briefings here.'}</div>
        {isProjects ? (
          <>
            <Sec label="Detected projects" right="agents" />
            {projects.map((p) => <ProjectRow key={p.id} p={p} now={now} />)}
            {!projects.length && <Empty>No projects detected in this place.</Empty>}
          </>
        ) : path ? (
          <>
            <Sec label="Folders" right="name · type · size · modified" />
            <FolderList path={path} />
          </>
        ) : null}
        <Relations id={t.id} />
        <div className="acts" style={{ marginTop: 12 }}>
          <Btn onClick={() => browse(t)}>Browse files</Btn>
          {isProjects && <Btn kind="ghost" onClick={() => fire('project.rescan', {}, 'Rescanning projects')}>Rescan</Btn>}
          {path && <Btn kind="ghost" onClick={() => fire('file.reveal', { path })}>Open in file manager</Btn>}
        </div>
      </div>
    </>
  );
}

// ── project ──

function Project({ t }: { t: Thing }) {
  const things = useAtlas((s) => s.things);
  const areas = useChildren(t.id, 'area');
  const kids = useChildren(t.id);
  const apps = kids.filter((k) => k.kind === 'app');
  const rels = useRelations(t.id);
  const now = useNow(30_000);
  const place = placeOf(t, things);
  const machine = machineOf(t, things);
  const path = attr<string>(t, 'path');
  const dirty = attr<number>(t, 'dirty');
  const live = useSessionsOf(t.id).filter((s) => LIVE.has(s.state));
  const lastCommit = attr<number>(t, 'lastCommit');
  const lastActivity = attr<number>(t, 'lastActivity');
  const short = (ts?: number) => (ts ? fmtAgo(ts, now).replace(' ago', '') : '–');
  const terminal = useAtlas((s) => s.actions.some((a) => a.name === 'terminal.open'));
  return (
    <>
      <Head cap="Project" right={[place?.name, machine?.name].filter(Boolean).join(' · ')} />
      <div className="cx">
        <div className="ttl">{t.name}</div>
        <div className="sub mono">{[langs(t), attr(t, 'git') ? attr<string>(t, 'branch') ?? 'git' : 'no git', attr<string>(t, 'zone') ? `zone ${attr<string>(t, 'zone')}` : null].filter(Boolean).join(' · ')}</div>
        {t.summary && !langs(t).startsWith(t.summary) && <div className="mission">{t.summary}</div>}
        <Stats items={[
          ['changes', attr(t, 'git') ? String(dirty ?? 0) : '–', dirty ? 'warn' : 'ok'],
          ['last commit', short(lastCommit)],
          ['activity', short(lastActivity)],
          ['agents', String(live.length), live.some((s) => s.state === 'waiting') ? 'warn' : undefined],
        ]} />
        {attr<boolean>(t, 'truncated') === true && (
          <div className="mission"><span className="warn">Scan truncated.</span> AtlasOS stopped counting this project early (depth 12, 20,000 files or its time limit): its file counts are lower than the real ones. The map lists deeper folders when you open them.</div>
        )}

        <div className="expo">
          <div className="hd"><span className="cap">How AtlasOS sees this project</span><span className="r">{attr(t, 'hasAtlas') ? '.atlas/ pins' : 'all detected'}</span></div>
          <div className="erow">
            <span className="k">Areas</span>
            <div>
              <div className="chipl">
                {areas.map((a) => (
                  <button key={a.id} onClick={() => go(a.id)} className={cx(a.origin === 'declared' && 'pd', a.origin === 'suggested' && 'sg')} title={a.origin ? `${a.origin}` : 'detected: top-level folder'}>
                    {a.origin === 'declared' ? '◆ ' : ''}{a.name}
                  </button>
                ))}
                {!areas.length && <span>none yet</span>}
              </div>
              {areas.length > 0 && <div className="ex">{areas.filter((a) => a.origin !== 'declared').length} detected{areas.some((a) => a.origin === 'declared') ? ` · ${areas.filter((a) => a.origin === 'declared').length} pinned` : ''}</div>}
            </div>
          </div>
          <div className="erow">
            <span className="k">Relations</span>
            <div>
              {rels.length > 0 && <div className="ex" style={{ margin: '0 0 3px' }}>{originCounts(rels)}</div>}
              {rels.map((r) => <RelRow key={r.id} r={r} self={t.id} />)}
              {!rels.length && <span className="mu">none detected yet</span>}
            </div>
          </div>
          <div className="erow"><span className="k">Found by</span><span className="mono mu" style={{ fontSize: 11 }}>{[attr(t, 'git') ? '.git' : null, attr(t, 'hasAtlas') ? '.atlas/' : null, path].filter(Boolean).join(' · ')}</span></div>
        </div>

        <AgentsHere project={t.id} />
        <div style={{ marginTop: 8 }}><DispatchForm project={t.id} compact /></div>
        {attr<boolean>(t, 'procfile') === true && !apps.length && <AddAsApp key={t.id} project={t} />}
        <div className="acts" style={{ marginTop: 8 }}>
          {path && <Btn kind="ghost" onClick={() => fire('file.open', { path })}>Open in editor</Btn>}
          {path && <Btn kind="ghost" onClick={() => fire('file.reveal', { path })}>Reveal</Btn>}
          <Btn kind="ghost" onClick={() => browse(t)}>Browse files</Btn>
          {path && terminal && <Btn kind="ghost" onClick={() => openInProject(t.id, path)}>Terminal</Btn>}
          {path && attr<boolean>(t, 'git') !== false && <Btn kind="ghost" onClick={() => openGit(t.id)}>Git</Btn>}
          {apps.map((a) => <Btn key={a.id} kind="ghost" onClick={() => go(a.id)}>App: {a.name}</Btn>)}
        </div>
        <Sec label="Recent" />
        <ThingLog thing={t.id} limit={12} />
      </div>
    </>
  );
}

/** A project with a Procfile can go on the launchpad: first what would run, then the owner's yes. */
function AddAsApp({ project }: { project: Thing }) {
  const [plan, setPlan] = useState<{ start: string; cwd: string; url: string }>();
  const can = useAtlas((s) => s.actions.some((a) => a.name === 'app.add'));
  if (!can) return null;
  if (!plan) return <div className="acts" style={{ marginTop: 8 }}><Btn onClick={() => void call('app.plan', { project: project.id }).then((r) => setPlan(r as never)).catch(() => {})}>Add as app</Btn></div>;
  return (
    <div className="expo" style={{ marginTop: 8 }}>
      <div className="hd"><span className="cap">Add as app</span><span className="r">from its Procfile</span></div>
      <div className="erow"><span className="k">Command</span><span className="mono" style={{ overflowWrap: 'anywhere' }}>{plan.start}</span></div>
      <div className="erow"><span className="k">Folder</span><span className="mono" style={{ overflowWrap: 'anywhere' }}>{plan.cwd}</span></div>
      <div className="erow"><span className="k">Address</span><span className="mono">{plan.url}</span></div>
      <div className="acts" style={{ marginTop: 8 }}>
        <Btn onClick={() => void fire('app.add', { project: project.id, port: Number(new URL(plan.url).port) }, `${project.name} is on the launchpad`).then(() => setPlan(undefined))}>Add to the launchpad</Btn>
        <Btn kind="ghost" onClick={() => setPlan(undefined)}>Cancel</Btn>
      </div>
    </div>
  );
}

// ── area / folder ──

function Area({ t }: { t: Thing }) {
  const things = useAtlas((s) => s.things);
  const now = useNow(30_000);
  // a folder the map listed itself sits in another such folder: the overlay knows it
  const project = t.parent ? things[t.parent] ?? thingOf(t.parent) : undefined;
  const path = attr<string>(t, 'path');
  const files = attr<number>(t, 'files');
  const last = attr<number>(t, 'lastActivity');
  const open = readable(path, things);
  const touching = useSessionsOf(project?.id).filter((s) => LIVE.has(s.state));
  return (
    <>
      <Head cap={t.kind === 'area' ? 'Area · folder' : 'Folder'} right={project?.name} />
      <div className="cx">
        <div className="ttl">{t.name}</div>
        <div className="sub mono">{path}</div>
        <Stats items={[['files', files != null ? String(files) : '–'], ['changed', last ? fmtAgo(last, now).replace(' ago', '') : '–'], ['origin', t.origin ?? 'found'], ['agents', String(touching.length)]]} />
        {t.summary && <div className="mission">{t.summary}</div>}
        {t.origin === 'suggested' && <div className="mission">Suggested by the local model; confirm or correct it in the project's <span className="mono">.atlas/atlas.json</span>.</div>}
        {path && <><Sec label="Contents" right="name · type · size · modified" /><FolderList path={path} /></>}
        {open || !path ? (
          <div className="acts" style={{ marginTop: 10 }}>
            {path && <Btn kind="pri" onClick={() => fire('file.open', { path })}>Open in editor</Btn>}
            {path && <Btn kind="ghost" onClick={() => fire('file.reveal', { path })}>Reveal</Btn>}
            {/* a folder the map listed itself is not in the store: Files opens the folder it is in, with it marked */}
            <Btn kind="ghost" onClick={() => (things[t.id] || !path ? browse(t) : showFile(path))}>Browse files</Btn>
          </div>
        ) : (
          <Empty action={<Btn sm kind="ghost" onClick={() => openSettings('places', 'add')}>Add a folder</Btn>}>AtlasOS shows the names here. To open files or send agents, add the folder.</Empty>
        )}
        <Relations id={t.id} />
        <Sec label="Recent" />
        <ThingLog thing={t.id} limit={10} />
      </div>
    </>
  );
}

/** A pinned folder is the place or project it shows, or just a folder. */
function Pin({ t }: { t: Thing }) {
  const target = useAtlas((s) => s.things[attr<string>(t, 'target') ?? '']);
  return target?.kind === 'project' ? <Project t={target} /> : target?.kind === 'place' ? <Place t={target} /> : <Area t={t} />;
}

/** A subagent with its task, its reasoning and its steps, inside the run of the agent that sent it. */
function Subagent({ t }: { t: Thing }) {
  const agent = useAtlas((s) => (t.parent ? s.things[t.parent] : undefined));
  const session = String(attr(t, 'session') ?? ''), known = useAtlas((s) => !!s.sessions[session]);
  return (
    <>
      <Head cap="Subagent" right={agent?.name} />
      <div className="cx">
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}><span className="ttl">{t.name}</span>{t.state && <span style={{ marginLeft: 'auto' }}><Pill state={t.state} /></span>}</div>
        {t.summary && <div className="mission">{t.summary}</div>}
        {agent && <div className="acts" style={{ marginTop: 10 }}><Btn kind="ghost" onClick={() => go(agent.id)}>Sent by {agent.name}</Btn></div>}
      </div>
      {known && <RunView key={t.id} session={session} bare at={t.id.slice(t.id.indexOf('/') + 1)} />}
    </>
  );
}

function Core({ t }: { t: Thing }) {
  return (
    <>
      <Head cap="Atlas" right={attr<string>(t, 'model')} />
      <div className="cx">
        <div className="ttl">{t.name}</div>
        <div className="mission">{t.state === 'running' ? 'Atlas is answering.' : 'Atlas is ready.'}</div>
        <div className="acts" style={{ marginTop: 10 }}><Btn kind="pri" onClick={() => openConversation({ kind: 'core' })}>Open conversation</Btn></div>
        <Relations id={t.id} />
      </div>
    </>
  );
}

function FileThing({ t }: { t: Thing }) {
  const path = attr<string>(t, 'path') ?? t.name;
  const things = useAtlas((s) => s.things);
  if (!readable(path, things)) {
    return (
      <>
        <Head cap="File" right={thingOf(t.parent)?.name} />
        <div className="cx">
          <div className="ttl mono" style={{ fontSize: 17 }}>{t.name}</div>
          <div className="sub mono">{path}</div>
          <Stats items={[['type', typeOf(t.name, false)], ['size', fmtSize(attr<number>(t, 'size'))]]} />
          <Empty action={<Btn sm kind="ghost" onClick={() => openSettings('places', 'add')}>Add a folder</Btn>}>To open this file, add its folder to AtlasOS.</Empty>
        </div>
      </>
    );
  }
  return (
    <>
      <Head cap="File" right={thingOf(t.parent)?.name} />
      <div className="cx">
        <div className="ttl mono" style={{ fontSize: 17 }}>{t.name}</div>
        <div className="sub mono">{path}</div>
        <FileBody file={{ name: t.name, path, dir: false, size: attr<number>(t, 'size'), modified: attr<number>(t, 'modified') }} />
        <div className="acts" style={{ marginTop: 6 }}>
          <button className="lnk" onClick={() => showFile(path)}>Show the folder in Files</button>
        </div>
        <Relations id={t.id} />
      </div>
    </>
  );
}

// ── app ──

function App({ t }: { t: Thing }) {
  const things = useAtlas((s) => s.things);
  const machine = t.parent ? things[t.parent] : undefined;
  const stats = useAtlas((s) => statsFor(s.stats, machine?.id));
  const st = stateOf(t);
  const startable = attr<boolean>(t, 'startable') !== false;
  const gpu = !!attr(t, 'gpu');
  const holder = stats?.gpu?.holder;
  const now = useNow(1000);
  const startedAt = attr<number>(t, 'startedAt');
  const restart = async () => {
    await call('app.stop', { app: t.id });
    await call('app.start', { app: t.id }, `Restarting ${t.name}`);
  };
  return (
    <>
      <Head cap="Hosted app" right={machine?.name} />
      <div className="cx">
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}><span className="ttl">{t.name}</span><span style={{ marginLeft: 'auto' }}><Pill state={st} /></span></div>
        <div className="sub mono">{attr<string>(t, 'url') ?? where(t, things)}</div>
        {t.summary && <div className="mission">{t.summary}</div>}
        <div className="acts" style={{ marginTop: 8 }}>
          <AppButtons app={t} full />
          {st === 'running' && startable && <Btn kind="ghost" sm onClick={restart}>Restart</Btn>}
        </div>
        {!startable && st !== 'running' && <div className="sub" style={{ marginTop: 6 }}>No start command configured: AtlasOS can only open it. Add one in Settings → Apps.</div>}
        <Sec label="Resource draw" right={stats ? 'live' : undefined} />
        {stats ? (
          gpu && stats.gpu ? (
            <>
              <Gauge name="GPU" value={`${Math.round(stats.gpu.utilPct)}%`} pct={stats.gpu.utilPct} />
              <Gauge name="VRAM" value={`${stats.gpu.vramUsedGb.toFixed(1)} / ${Math.round(stats.gpu.vramTotalGb)} GB`} pct={(stats.gpu.vramUsedGb / stats.gpu.vramTotalGb) * 100} />
              <div className="sub mono">{machine?.name} · {stats.gpu.name}{holder ? ` · GPU held by ${things[holder]?.name ?? holder}` : ' · GPU free'}</div>
            </>
          ) : (
            <>
              <Gauge name="CPU (machine)" value={`${Math.round(stats.cpuPct)}%`} pct={stats.cpuPct} />
              <Gauge name="RAM (machine)" value={`${stats.ramUsedGb.toFixed(1)} / ${Math.round(stats.ramTotalGb)} GB`} pct={(stats.ramUsedGb / stats.ramTotalGb) * 100} />
            </>
          )
        ) : <Empty>No live numbers from {machine?.name ?? 'its machine'}.</Empty>}
        <Facts rows={[
          ['Health', attr<string>(t, 'health') ?? 'unknown'],
          ['Started', startedAt && st === 'running' ? `${fmtAgo(startedAt, now)}` : undefined],
          ['PID', attr<number>(t, 'pid') != null ? String(attr<number>(t, 'pid')) : undefined],
          ['GPU', gpu ? 'uses the GPU' : 'no'],
        ]} />
        <Relations id={t.id} title="Used by" empty="Nothing found that uses it." />
        <Sec label="Log" />
        <ThingLog thing={t.id} limit={20} />
      </div>
    </>
  );
}

// ── agent ──

function Agent({ t }: { t: Thing }) {
  const fromId = t.id.replace(/^agent:/, '');
  const known = useAtlas((s) => !!s.sessions[fromId]);
  const session = known ? fromId : String(attr(t, 'session') ?? fromId);
  return (
    <>
      <Head cap="Agent workflow" right={session} />
      <RunView key={session} session={session} />
    </>
  );
}

// ── model ──

function Model({ t }: { t: Thing }) {
  const things = useAtlas((s) => s.things);
  const machine = t.parent ? things[t.parent] : undefined;
  const stats = useAtlas((s) => statsFor(s.stats, machine?.id));
  const [test, setTest] = useState<string | null>(null);
  const loaded = attr<boolean>(t, 'loaded') !== false;
  const run = async () => {
    setTest(null);
    const r = await call<{ ok: boolean; seconds?: number; tokensPerSec?: number; reason?: string }>('model.test');
    setTest(r.ok ? `Answered in ${r.seconds?.toFixed(1)} s · ${Math.round(r.tokensPerSec ?? 0)} tok/s` : `Failed: ${r.reason ?? 'no answer'}`);
  };
  const holder = stats?.gpu?.holder;
  const nap = attr<Nap | null>(t, 'asleep');
  return (
    <>
      <Head cap="Local model" right={machine?.name} />
      <div className="cx">
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}><span className="ttl">{t.name}</span><span style={{ marginLeft: 'auto' }}><Pill state={loaded ? 'running' : 'stopped'} /></span></div>
        <div className="sub mono">{attr<string>(t, 'name')}</div>
        <Stats items={[
          ['VRAM', attr<number>(t, 'vramGb') != null ? `${attr<number>(t, 'vramGb')} GB` : '–'],
          ['context', attr<number>(t, 'contextTokens') ? `${Math.round(Number(attr(t, 'contextTokens')) / 1024)}k` : '–'],
          ['tok/s', attr<number>(t, 'tokensPerSec') ? String(Math.round(Number(attr(t, 'tokensPerSec')))) : '–'],
          ['cap', 'none', 'tt'],
        ]} />
        {nap && <div className="mission">{napText(nap)}.</div>}
        <div className="mission">Runs on {machine?.name ?? 'this machine'}'s GPU: costs no subscription limit and keeps Atlas working offline.{holder && holder !== t.id ? ` The GPU is held by ${things[holder]?.name ?? holder} right now.` : ''}</div>
        <Facts rows={[['Endpoint', attr<string>(t, 'baseUrl')]]} />
        <div className="acts" style={{ marginTop: 10 }}><Btn onClick={() => run().catch(() => undefined)}>Test</Btn><NapButton />{test && <span className="sub" style={{ alignSelf: 'center' }}>{test}</span>}</div>
        <Sec label="Recent" />
        <ThingLog thing={t.id} limit={10} />
      </div>
    </>
  );
}

// ── memory ──

function Memory({ t }: { t: Thing }) {
  const things = useAtlas((s) => s.things);
  const [edit, setEdit] = useState<string | null>(null);
  const id = String(attr(t, 'id') ?? t.id.replace(/^memory:/, ''));
  const status = attr<string>(t, 'status') ?? 'active';
  const owner = t.parent ? things[t.parent] : undefined;
  const save = async () => {
    await call('memory.edit', { id, text: edit }, 'Memory updated');
    setEdit(null);
  };
  return (
    <>
      <Head cap="Memory" right={`${attr<string>(t, 'layer') ?? 'atlas'} layer`} />
      <div className="cx">
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <span className="ttl">{t.name}</span>
          <span style={{ marginLeft: 'auto' }}><Kind tone={status === 'active' ? 'ok' : 'warn'}>{status === 'check' ? 'to check' : status}</Kind></span>
        </div>
        <div className="sub">{owner ? <>about <button className="tt" onClick={() => go(owner.id)}>{owner.name}</button></> : null}{t.origin ? ` · ${t.origin}` : ''}</div>
        {edit === null ? <div className="memtext">{attr<string>(t, 'text') ?? t.summary}</div> : (
          <textarea className="inp" rows={4} value={edit} onChange={(e) => setEdit(e.target.value)} style={{ marginTop: 8 }} aria-label="Memory text" />
        )}
        {status === 'check' && <div className="sub">It may be outdated: {typeof t.attrs.why === 'string' ? t.attrs.why : 'the files it refers to changed since it was written'}.</div>}
        <div className="acts" style={{ marginTop: 8 }}>
          {edit === null ? (
            <>
              {status !== 'active' && <Btn kind="pri" onClick={() => fire('memory.confirm', { id }, 'Memory confirmed')}>Confirm</Btn>}
              <Btn kind="ghost" onClick={() => setEdit(String(attr(t, 'text') ?? ''))}>Edit</Btn>
              <Btn kind="ghost" onClick={() => fire('memory.dismiss', { id }, 'Memory dismissed')}>{status === 'active' ? 'Remove' : 'Dismiss'}</Btn>
            </>
          ) : (
            <>
              <Btn kind="pri" onClick={() => save().catch(() => undefined)}>Save</Btn>
              <Btn kind="ghost" onClick={() => setEdit(null)}>Cancel</Btn>
            </>
          )}
        </div>
        <Relations id={t.id} title="Used by" empty="No project uses it yet." />
      </div>
    </>
  );
}

// ── knowledge ──

function Knowledge({ t }: { t: Thing }) {
  const [q, setQ] = useState('');
  const [hits, setHits] = useState<{ title: string; snippet: string; ref: string; source: string }[] | null>(null);
  const [article, setArticle] = useState<{ title: string; text: string; url?: string } | null>(null);
  const search = async () => {
    if (!q.trim()) return;
    setArticle(null);
    setHits(await call('knowledge.search', { query: q.trim(), limit: 8 }));
  };
  const articles = attr<number>(t, 'articles');
  return (
    <>
      <Head cap="Knowledge" right={useAtlas.getState().things[t.parent ?? '']?.name} />
      <div className="cx">
        <div className="ttl">{t.name}</div>
        <div className="sub mono">{attr<string>(t, 'path')}</div>
        <Stats items={[['articles', articles ? (articles >= 1e6 ? `${(articles / 1e6).toFixed(1)}M` : articles.toLocaleString('en')) : '–'], ['size', fmtGb(attr<number>(t, 'sizeGb'))], ['title', attr<string>(t, 'title') ?? '–'], ['state', t.state ?? '–']]} />
        <form className="steer" onSubmit={(e) => { e.preventDefault(); search().catch(() => undefined); }}>
          <input className="inp" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search offline, e.g. ISO 15765" aria-label="Search the archive" />
          <Btn onClick={() => search().catch(() => undefined)}>Search</Btn>
        </form>
        {hits && !article && (
          <div style={{ marginTop: 8 }}>
            {hits.map((h) => (
              <button key={h.ref} className="row" style={{ gridTemplateColumns: 'minmax(0,1fr)' }} onClick={() => call<{ title: string; text: string; url?: string }>('knowledge.read', { ref: h.ref, maxChars: 4000 }).then(setArticle).catch(() => undefined)}>
                <span style={{ minWidth: 0 }}><div className="n">{h.title}</div><div className="d">{h.snippet}</div></span>
              </button>
            ))}
            {!hits.length && <Empty>Nothing found.</Empty>}
          </div>
        )}
        {article && (
          <div className="box">
            <div className="hd"><b>{article.title}</b><span className="r"><button className="lnk" onClick={() => setArticle(null)}>back</button></span></div>
            <Md text={article.text} />
          </div>
        )}
      </div>
    </>
  );
}

// ── anything else ──

function Generic({ t }: { t: Thing }) {
  const things = useAtlas((s) => s.things);
  const kids = useChildren(t.id);
  const parent = t.parent ? things[t.parent] : undefined;
  return (
    <>
      <Head cap={t.kind} right={parent?.name} />
      <div className="cx">
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}><span className="ttl">{t.name}</span>{t.state && <span style={{ marginLeft: 'auto' }}><Pill state={t.state} /></span>}</div>
        <div className="sub mono">{t.id}{t.source ? ` · from ${t.source}` : ''}</div>
        {t.summary && <div className="mission">{t.summary}</div>}
        <AttrTable thing={t} />
        {kids.length > 0 && (
          <>
            <Sec label="Contains" right={String(kids.length)} />
            {kids.slice(0, 30).map((k) => (
              <button key={k.id} className="row" onClick={() => go(k.id)}>
                <Dot tone={stateTone(k)} />
                <span style={{ minWidth: 0 }}><div className="n">{k.name}<small>{k.kind}</small></div>{k.summary && <div className="d">{k.summary}</div>}</span>
                <span className="e" />
              </button>
            ))}
          </>
        )}
        <Relations id={t.id} />
        <Sec label="Recent" />
        <ThingLog thing={t.id} limit={10} />
      </div>
    </>
  );
}

export const VIEWS: Record<string, (p: { t: Thing }) => React.ReactNode> = {
  machine: Machine, drive: Drive, place: Place, project: Project, area: Area, folder: Area, file: FileThing, pin: Pin,
  app: App, agent: Agent, model: Model, memory: Memory, knowledge: Knowledge, subagent: Subagent, core: Core,
};

export { Generic };
