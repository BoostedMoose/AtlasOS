// Other services use Atlas: the main switch, one key per service, how to connect, and what services asked.
import { useMemo, useState } from 'react';
import type { ServiceLevel } from '@atlas/protocol';
import { useAtlas } from '../../../state.ts';
import { LEVEL_NAMES, openConversation, useTalk } from '../../../ui/talk.ts';
import { useAction } from '../model.ts';
import type { Run } from '../model.ts';
import { useNav } from '../nav.ts';
import {
  Button, Card, Choice, ConfirmButton, Dot, Editor, Field, ItemRow, Link, Note, NumberInput, Outcome, Select, Switch, Tag, TextInput, Unavailable,
} from '../ui.tsx';
import type { Option } from '../ui.tsx';
import { ago } from '../words.ts';
import { CLIENTS } from './clients.ts';
import { Copy } from './copy.tsx';

interface OpenAction { name: string; description: string; needs: 'read' | 'act'; single: string | null; projects: boolean; free: boolean }
interface Status {
  enabled: boolean; port: number; https: boolean; httpsPort: number; local: boolean; machine: string; hosts: string[];
  core: { ok: boolean; reason: string | null } | null; actions: OpenAction[];
}
interface Key {
  id: string; name: string; ends: string; level: ServiceLevel; actions: string[]; projects: string[]; local: boolean; claude: boolean; codex: boolean; perMinute: number;
  createdAt: number; expiresAt: number | null; expired: boolean; lastUsed: number | null; lastIp: string | null;
}
interface Made { id: string; name: string; key: string }
type Test = { ok: boolean; message: string };

const LEVELS: Option<ServiceLevel>[] = [
  { value: 'talk', label: LEVEL_NAMES.talk, help: 'It gets answers, but nothing in AtlasOS is looked up or done for it. Atlas can still use tools the service brings along for its own system.' },
  { value: 'read', label: LEVEL_NAMES.read, help: 'Projects with their briefings and sheets, apps, names of files, todos, reminders, the encyclopedia and this computer. Nothing is changed.' },
  { value: 'act', label: LEVEL_NAMES.act, help: 'Additionally start and stop apps (the local model too), add and tick off todos.' },
];

export function ServiceAccess() {
  const status = useAction<Status>('gateway.status', true);
  const keys = useAction<Key[]>('gateway.keys', true);
  const [made, setMade] = useState<Made | null>(null);
  if (!status.available) return <Card title="Access" anchor="connections.access"><Unavailable /></Card>;
  const s = status.result;
  if (!s) return <Card title="Access" anchor="connections.access"><Note level={status.error ? 'bad' : 'info'}>{status.error ?? 'Loading…'}</Note></Card>;
  return (
    <>
      <AccessCard status={s} reload={() => void status.run()} />
      <KeysCard status={s} keys={keys} made={made} setMade={setMade} />
      <HowCard status={s} made={made} />
      <TalksCard />
    </>
  );
}

function AccessCard({ status: s, reload }: { status: Status; reload: () => void }) {
  const enable = useAction('gateway.enable');
  const go = useNav((n) => n.go);
  return (
    <Card title="Access" anchor="connections.access">
      <Switch checked={s.enabled} disabled={enable.busy} label="Let services with a key in"
        help="Off: no key works, and answers being written stop at once. The keys are kept."
        onChange={async (on) => { await enable.run({ on }); reload(); }} />
      {enable.error && <Note level="bad">{enable.error}</Note>}
      <p className="m-0 text-[12.5px] leading-snug text-muted">
        Only devices in your own network and your VPN get in, never the internet, and nobody without a key. Do not forward this port in your router: to reach Atlas from outside, use the VPN.
      </p>
      {s.enabled && s.local && (
        <Note level="warn">AtlasOS is reachable from this computer only, so services on other devices do not get in. <Link onClick={() => go('access', null, 'access.connection')}>Change it under Access ›</Link></Note>
      )}
      {s.enabled && !s.core && <Note>Atlas itself is not open to services on this server yet. Until then a service finds only the plain models its key allows.</Note>}
      {s.enabled && s.core && !s.core.ok && <Note level="warn">Atlas cannot answer services right now: {s.core.reason ?? 'no reason given'}</Note>}
    </Card>
  );
}

// ── keys ──

function KeysCard({ status, keys, made, setMade }: { status: Status; keys: Run<Key[]>; made: Made | null; setMade: (m: Made | null) => void }) {
  const [editing, setEditing] = useState<string | null>(null);
  const list = keys.result ?? [];
  const reload = () => void keys.run();
  return (
    <Card title="Keys, one per service" anchor="connections.keys" right={editing !== 'new' && <Button kind="pri" small onClick={() => { setMade(null); setEditing('new'); }}>New key</Button>}>
      {keys.error && <Note level="bad">{keys.error}</Note>}
      {editing === 'new' && <KeyEditor status={status} onCancel={() => setEditing(null)} onDone={(m) => { setEditing(null); if (m) setMade(m); reload(); }} />}
      {made && <NewKey made={made} onClose={() => setMade(null)} />}
      {!list.length && editing !== 'new' && <p className="m-0 text-[13px] text-muted">No keys yet. Make one for each service, so you can see who asked what and shut out a single one.</p>}
      <div className="flex flex-col gap-1.5">
        {list.map((k) => editing === k.id
          ? <KeyEditor key={k.id} initial={k} status={status} onCancel={() => setEditing(null)} onDone={() => { setEditing(null); reload(); }} onGone={() => { if (made?.id === k.id) setMade(null); }} />
          : <KeyRow key={k.id} k={k} onEdit={() => setEditing(k.id)} />)}
      </div>
    </Card>
  );
}

function KeyRow({ k, onEdit }: { k: Key; onEdit: () => void }) {
  const test = useAction<Test>('gateway.test');
  const extra = [k.actions.length ? `${k.actions.length} more` : '', k.projects.length ? `${k.projects.length === 1 ? 'one project' : `${k.projects.length} projects`} only` : '', k.local ? 'local model' : ''].filter(Boolean);
  return (
    <div className="flex flex-col gap-1">
      <ItemRow icon={<Dot tone={k.expired ? 'bad' : k.lastUsed ? 'ok' : 'idle'} />} title={k.name} onClick={onEdit}
        sub={`…${k.ends} · ${k.lastUsed ? `last used ${ago(k.lastUsed)}${k.lastIp ? ` from ${k.lastIp}` : ''}` : 'not used yet'}`}
        tags={<>
          <Tag tone={k.level === 'act' ? 'warn' : k.level === 'read' ? 'teal' : 'plain'}>{LEVEL_NAMES[k.level]}</Tag>
          {extra.length > 0 && <span className="text-[11.5px] text-muted">{extra.join(', ')}</span>}
          {(k.claude || k.codex) && <Tag tone="warn">subscription</Tag>}
          {k.expired && <Tag tone="bad">expired</Tag>}
        </>}>
        <Button kind="ghost" small busy={test.busy} onClick={() => void test.run({ id: k.id })}>Test</Button>
        <Button kind="ghost" small onClick={onEdit}>Edit</Button>
      </ItemRow>
      {(test.result || test.error) && <div className="pl-3"><Outcome ok={test.error ? false : test.result?.ok}>{test.error ?? test.result?.message}</Outcome></div>}
    </div>
  );
}

function NewKey({ made, onClose }: { made: Made; onClose: () => void }) {
  const test = useAction<Test>('gateway.test');
  return (
    <Editor title={`Key for ${made.name}`} footer={<>
      <Button busy={test.busy} onClick={() => void test.run({ id: made.id, key: made.key })}>Test key</Button>
      <Button kind="ghost" onClick={onClose}>I have copied it</Button>
    </>}>
      <Note level="warn">Copy the key now. It is shown only this once; AtlasOS keeps no readable copy.</Note>
      <Copy label="Key" value={made.key} />
      {(test.result || test.error) && <Outcome ok={test.error ? false : test.result?.ok}>{test.error ?? test.result?.message}</Outcome>}
      <span className="text-[12px] leading-snug text-muted">Until you close this, the examples under “How to connect” contain the key.</span>
    </Editor>
  );
}

const EXPIRY = [{ value: '', label: 'Never' }, { value: '30', label: 'In 30 days' }, { value: '90', label: 'In 90 days' }, { value: '365', label: 'In a year' }];

function KeyEditor({ initial, status, onCancel, onDone, onGone }: { initial?: Key; status: Status; onCancel: () => void; onDone: (made?: Made) => void; onGone?: () => void }) {
  const save = useAction<{ key?: string; service?: Key }>(initial ? 'gateway.update' : 'gateway.create');
  const revoke = useAction('gateway.revoke');
  const [name, setName] = useState(initial?.name ?? '');
  const [level, setLevel] = useState<ServiceLevel>(initial?.level ?? 'talk');
  const [actions, setActions] = useState<string[]>(initial?.actions ?? []);
  const [projects, setProjects] = useState<string[]>(initial?.projects ?? []);
  const [local, setLocal] = useState(initial?.local ?? false);
  const [claude, setClaude] = useState(initial?.claude ?? false);
  const [codex, setCodex] = useState(initial?.codex ?? false);
  const [perMinute, setPerMinute] = useState(initial?.perMinute ?? 20);
  const [days, setDays] = useState(initial ? 'keep' : '');
  const [more, setMore] = useState(!!(initial?.actions.length || initial?.projects.length || initial?.local || initial?.claude || initial?.codex));
  const things = useAtlas((s) => s.things);
  const all = useMemo(() => Object.values(things).filter((t) => t.kind === 'project').map((t) => ({ id: t.id, name: t.name })).sort((a, b) => a.name.localeCompare(b.name)), [things]);
  const known = [...all, ...projects.filter((p) => !all.some((x) => x.id === p)).map((p) => ({ id: p, name: `${p.replace(/^project:/, '')} (not found)` }))];
  const inLevel = (a: OpenAction) => !a.single && (level === 'act' || (level === 'read' && a.needs === 'read'));
  const included = status.actions.filter(inLevel);
  const others = status.actions.filter((a) => !inLevel(a));
  const toggle = (list: string[], v: string) => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);
  const lost = projects.length ? status.actions.filter((a) => (inLevel(a) || actions.includes(a.name)) && !a.projects && !a.free) : [];

  const submit = async () => {
    const r = await save.run({
      ...(initial ? { id: initial.id } : {}), name: name.trim(), level, actions, projects, local, claude, codex, perMinute, ...(days === 'keep' ? {} : { days: Number(days || 0) }),
    });
    if (r) onDone(r.key && r.service ? { id: r.service.id, name: r.service.name, key: r.key } : undefined);
  };

  return (
    <Editor title={initial ? `Edit ${initial.name}` : 'New key'} footer={<>
      <Button kind="pri" disabled={!name.trim()} busy={save.busy} onClick={() => void submit()}>{initial ? 'Save' : 'Make key'}</Button>
      <Button kind="ghost" onClick={onCancel}>Cancel</Button>
      {(save.error || revoke.error) && <span className="min-w-0 text-[12.5px] text-bad">{save.error ?? revoke.error}</span>}
      {initial && <span className="ml-auto"><ConfirmButton label="Revoke" confirm="Shut this service out for good?" busy={revoke.busy} onConfirm={async () => { if (await revoke.run({ id: initial.id })) { onGone?.(); onDone(); } }} /></span>}
    </>}>
      <Field label="Service" help="Its conversations are listed under this name."><TextInput value={name} onChange={setName} placeholder="e.g. Home Assistant" maxLength={60} /></Field>
      <Field label="What it may do" help="A service is never treated as you. It cannot reach your conversations, approvals, keys, rules or settings, and what goes beyond its key is refused without asking you.">
        <Choice value={level} onChange={setLevel} options={LEVELS} />
      </Field>
      {included.length > 0 && <Included actions={included} />}
      <Field label="Expires">
        <Select value={days} onChange={setDays} options={[...(initial ? [{ value: 'keep', label: initial.expiresAt ? `On ${new Date(initial.expiresAt).toLocaleDateString()} (as it is)` : 'Never (as it is)' }] : []), ...EXPIRY.filter((e) => !initial || e.value || initial.expiresAt)]} />
      </Field>
      {!more ? (
        <button type="button" onClick={() => setMore(true)} className="cursor-pointer self-start text-[12px] font-semibold text-teal hover:underline">More: single actions, projects, other models, requests per minute</button>
      ) : (
        <>
          <Field label="Single actions on top" help="Not part of the level above; tick only what this service needs.">
            <div className="flex flex-col gap-1.5">
              {others.map((a) => (
                <Tick key={a.name} on={actions.includes(a.name)} onChange={() => setActions(toggle(actions, a.name))} title={a.name} mono
                  text={a.single ? `${a.description} ${a.single}` : a.description} tag={a.needs === 'act' ? 'changes things' : undefined} />
              ))}
            </div>
          </Field>
          {known.length > 0 && (
            <Field label="Only these projects" help={projects.length ? undefined : 'None ticked: all projects.'}>
              <div className="flex max-h-52 flex-col gap-1.5 overflow-y-auto">
                {known.map((p) => <Tick key={p.id} on={projects.includes(p.id)} onChange={() => setProjects(toggle(projects, p.id))} title={p.name} />)}
              </div>
            </Field>
          )}
          {lost.length > 0 && <Note>With a limit to projects, these are closed because they cannot be limited: <span className="font-mono text-[12px]">{lost.map((a) => a.name).join(', ')}</span></Note>}
          <Switch checked={local} onChange={setLocal} label="May use the plain local model" help="As “local”, next to “atlas”: the bare model, without Atlas, its rules and its abilities. Most services do not need it." />
          <Switch checked={claude} onChange={setClaude} label="May use Claude" help="As a plain model, and for Atlas when Atlas runs on Claude. It counts against your subscription." />
          <Switch checked={codex} onChange={setCodex} label="May use Codex" help="As a plain model. It counts against your subscription." />
          <Field label="Requests per minute"><NumberInput value={perMinute} onChange={setPerMinute} min={1} max={600} /></Field>
        </>
      )}
    </Editor>
  );
}

function Included({ actions }: { actions: OpenAction[] }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="flex flex-col gap-1.5">
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="cursor-pointer self-start text-[12px] font-semibold text-teal hover:underline">{open ? 'Hide' : 'Show'} the {actions.length} actions this includes</button>
      {open && actions.map((a) => <div key={a.name} className="text-[12px] leading-snug text-muted"><span className="font-mono text-text-2">{a.name}</span> {a.description}</div>)}
    </div>
  );
}

function Tick({ on, onChange, title, text, tag, mono }: { on: boolean; onChange: () => void; title: string; text?: string; tag?: string; mono?: boolean }) {
  return (
    <label className="grid cursor-pointer grid-cols-[16px_1fr] items-start gap-2.5 rounded-[10px] border border-line bg-ground px-3 py-2 hover:border-line-2">
      <input type="checkbox" checked={on} onChange={onChange} className="mt-0.5 size-4 accent-teal-fill" />
      <span className="min-w-0">
        <span className="flex flex-wrap items-center gap-2"><span className={mono ? 'font-mono text-[12.5px] font-semibold text-text' : 'text-[13px] font-semibold text-text'}>{title}</span>{tag && <Tag tone="warn">{tag}</Tag>}</span>
        {text && <span className="block text-[12px] leading-snug text-muted">{text}</span>}
      </span>
    </label>
  );
}

// ── how to connect ──

const at = (scheme: string, host: string, port: number) => `${scheme}://${host}:${port}`;

function HowCard({ status: s, made }: { status: Status; made: Made | null }) {
  const go = useNav((n) => n.go);
  const plain = [...(s.local ? [] : s.hosts), 'localhost'].map((h) => ({ value: at('http', h, s.port), label: h === 'localhost' ? `${at('http', h, s.port)} (programs on this computer)` : at('http', h, s.port) }));
  const secure = s.https ? [{ value: at('https', s.machine.toLowerCase(), s.httpsPort), label: `${at('https', s.machine.toLowerCase(), s.httpsPort)} (encrypted)` }] : [];
  const options = [...plain, ...secure];
  const [base, setBase] = useState(options[0].value);
  const [client, setClient] = useState(CLIENTS[0].id);
  const [model, setModel] = useState(s.core ? 'atlas' : 'local');
  const guide = CLIENTS.find((c) => c.id === client)!;
  const target = { base, model, key: made?.key ?? 'YOUR-KEY' };
  const open = base.startsWith('http://') && !base.includes('//localhost');
  return (
    <Card title="How to connect" anchor="connections.how">
      <div className="grid gap-3 @xl:grid-cols-2">
        <Field label="Address"><Select value={base} onChange={setBase} options={options} /></Field>
        <Field label="Model"><Select value={model} onChange={setModel} options={[
          ...(s.core ? [{ value: 'atlas', label: 'atlas — Atlas with its abilities' }] : []), { value: 'local', label: 'local — the plain local model, if the key allows it' },
          { value: 'claude', label: 'claude — if the key allows it' }, { value: 'codex', label: 'codex — if the key allows it' },
        ]} /></Field>
      </div>
      {open && (
        <Note level="warn">
          Over plain HTTP the key travels through your network readable: anyone who can listen there can copy it. {s.https
            ? <>Prefer the encrypted address {secure[0].label.split(' ')[0]}. Its certificate is made by AtlasOS itself, so the other program has to be told to trust it, and it is valid for that name only, not for an IP address.</>
            : <>An encrypted address appears here once HTTPS is on. <Link onClick={() => go('access', null, 'access.connection')}>HTTPS under Access ›</Link></>}
        </Note>
      )}
      {base.startsWith('https://') && <Note>The certificate is made by AtlasOS itself. Many programs refuse it until you add <span className="font-mono text-[12px]">data/cert/cert.pem</span> to the certificates they trust.</Note>}
      <Copy label="Address for OpenAI-compatible programs" value={`${base}/v1`} />
      <Copy label="Address for MCP clients" value={`${base}/mcp`} />
      <Field label="Steps for"><Select value={client} onChange={setClient} options={CLIENTS.map((c) => ({ value: c.id, label: c.label }))} /></Field>
      <ol className="m-0 flex list-decimal flex-col gap-1 pl-5 text-[13px] leading-snug text-text-2">{guide.steps(target).map((x) => <li key={x} className="break-words">{x}</li>)}</ol>
      {guide.code && <Copy label="Example" value={guide.code(target)} block />}
      <div className="flex flex-col gap-1.5 text-[12.5px] leading-snug text-muted">
        <p className="m-0">
          Atlas takes its time on the local model: expect up to a minute for a short answer and several minutes when it looks things up or the computer is busy. You always go first; a service waits up to five minutes for its turn.
          Switch streaming on in the other program if you can, and give it a time limit of at least ten minutes. Atlas never reasons at length for services, because that makes it several times slower.
        </p>
        <p className="m-0">
          A program in a Docker container on this computer uses <span className="font-mono text-text-2">host.docker.internal</span> in place of localhost. AtlasOS answers only to names it knows, so add that name first. <Link onClick={() => go('access', null, 'access.connection')}>Further names under Access ›</Link>
        </p>
      </div>
    </Card>
  );
}

// ── what services asked ──

function TalksCard() {
  const talks = useAtlas((s) => s.serviceTalks);
  const list = Object.values(talks).sort((a, b) => b.updatedAt - a.updatedAt);
  return (
    <Card title="What services asked" anchor="connections.talks" right={list.length > 0 && <Link onClick={() => { useTalk.setState({ filter: 'services' }); openConversation({ kind: 'service', id: list[0].id }); }}>All in History ›</Link>}>
      <p className="m-0 text-[12.5px] leading-snug text-muted">You can read along in History under “Services” and stop an answer there. Atlas does not know about them when it talks to you, and services never see your conversations. The newest 300 are kept.</p>
      {!list.length && <p className="m-0 text-[13px] text-muted">Nothing yet.</p>}
      <div className="flex flex-col gap-1.5">
        {list.slice(0, 5).map((t) => (
          <ItemRow key={t.id} icon={<Dot tone={t.running ? 'teal' : 'idle'} />} title={t.title} onClick={() => openConversation({ kind: 'service', id: t.id })}
            sub={`${t.name} · ${t.via === 'mcp' ? 'used actions (MCP)' : `asked ${t.model}`} · ${t.running ? 'answering now' : ago(t.updatedAt)}`} />
        ))}
      </div>
    </Card>
  );
}
