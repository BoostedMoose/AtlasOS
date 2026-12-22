// Atlas uses other services: MCP servers and plain HTTP requests, each tool only as far as the owner allows.
import { useEffect, useState } from 'react';
import { onEvent } from '../../../state.ts';
import { useAction } from '../model.ts';
import { FolderPicker } from '../picker.tsx';
import {
  Button, Card, Choice, ConfirmButton, cx, Dot, Editor, Field, ItemRow, Note, Outcome, Select, Switch, Tag, TextArea, TextInput, Unavailable,
} from '../ui.tsx';

type Kind = 'mcp' | 'command' | 'http';
type Level = 'off' | 'ask' | 'yes';
interface Param { name: string; type: 'string' | 'number' | 'boolean'; description?: string; required?: boolean }
interface Req { name: string; description: string; method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'; path: string; params: Param[] }
interface Conn { id?: string; name: string; enabled: boolean; kind: Kind; url?: string; header?: string; prefix?: string; command?: string; args?: string[]; cwd?: string; secretEnv?: string; requests?: Req[] }
interface Tool { name: string; title: string | null; description: string; params: string[]; level: Level; fresh: boolean; changed: boolean; readOnly: boolean; destructive: boolean; tokens: number }
interface View {
  id: string; name: string; problem: string | null; confirmed: boolean; connection: Conn | null; enabled: boolean;
  state: 'off' | 'idle' | 'connecting' | 'on' | 'failed'; reason: string | null; hasSecret: boolean; tools: Tool[]; tokens: number;
}
interface List { connections: View[]; tokens: number; contextTokens: number }

const KINDS: { value: Kind; label: string; help: string }[] = [
  { value: 'mcp', label: 'MCP server at an address', help: 'The service offers its tools itself. Its documentation gives an address, often ending in /mcp.' },
  { value: 'command', label: 'MCP server as a program on this computer', help: 'AtlasOS starts the program with your user rights. Only use programs you trust.' },
  { value: 'http', label: 'Simple HTTP requests', help: 'For services without MCP: you write down each request Atlas may send.' },
];
const LEVELS: { value: Level; label: string }[] = [{ value: 'off', label: 'Off' }, { value: 'ask', label: 'Atlas asks first' }, { value: 'yes', label: 'Atlas may do it' }];
const share = (tokens: number, of: number) => (of ? `${Math.max(tokens ? 1 : 0, Math.round((tokens / of) * 100))} %` : '');

export function CoreServices() {
  const list = useAction<List>('connections.list', true);
  const [editing, setEditing] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const { run } = list;
  useEffect(() => onEvent((e) => { if (e.type === 'connections.changed' || e.type === 'config.changed') void run(); }), [run]);
  if (!list.available) return <Card title="Services Atlas can use" anchor="connections.services"><Unavailable /></Card>;
  const all = list.result;
  const done = (secretDropped?: boolean) => {
    setEditing(null);
    setNote(secretDropped ? 'The address or program changed, so the stored secret was removed. Enter it again.' : '');
    void run();
  };
  return (
    <Card title="Services Atlas can use" anchor="connections.services" right={editing !== 'new' && <Button kind="pri" small onClick={() => setEditing('new')}>Add service</Button>}>
      {list.error && <Note level="bad">{list.error}</Note>}
      {note && <Note level="warn">{note}</Note>}
      {editing === 'new' && <ConnEditor onCancel={() => setEditing(null)} onDone={done} />}
      {all && !all.connections.length && editing !== 'new' && <p className="m-0 text-[13px] text-muted">No services yet.</p>}
      {all && all.tokens > 0 && (
        <p className="m-0 text-[12.5px] leading-snug text-muted">
          What is switched on takes about {all.tokens.toLocaleString()} tokens of every request to Atlas, {share(all.tokens, all.contextTokens)} of the {all.contextTokens.toLocaleString()} the local model can hold. {all.tokens > all.contextTokens / 6 ? 'That is a lot: switch off what Atlas does not need, or it will answer more slowly and forget sooner.' : ''}
        </p>
      )}
      <div className="flex flex-col gap-2">
        {all?.connections.map((c) => editing === c.id && c.connection
          ? <ConnEditor key={c.id} view={c} onCancel={() => setEditing(null)} onDone={done} />
          : <ConnRow key={c.id} c={c} contextTokens={all.contextTokens} reload={() => void run()} onEdit={() => setEditing(c.id)} />)}
      </div>
      <p className="m-0 text-[12px] leading-snug text-muted">Tools are described and answered by the service itself. Atlas is told that this is not your voice, but a service can still try to mislead it, so let Atlas ask first wherever something matters.</p>
    </Card>
  );
}

const STATE = {
  off: ['idle', 'off'], idle: ['idle', 'connects when Atlas needs it'], connecting: ['warn', 'connecting…'], on: ['ok', 'connected'], failed: ['bad', 'not connected'],
} as const;

function ConnRow({ c, contextTokens, reload, onEdit }: { c: View; contextTokens: number; reload: () => void; onEdit: () => void }) {
  const test = useAction<{ ok: boolean; message: string }>('connections.test');
  const confirm = useAction('connections.confirm');
  const remove = useAction('connections.remove');
  const unseen = c.tools.filter((t) => t.fresh || t.changed).length;
  const [open, setOpen] = useState(false);
  const on = c.tools.filter((t) => t.level !== 'off').length;
  const conn = c.connection;
  if (!conn) {
    return (
      <Note level="warn">
        <span className="font-semibold text-text">{c.name}</span>: this entry in the settings file is not valid. {c.problem}
        <div className="mt-2">{!c.id.startsWith('#') && <ConfirmButton label="Remove" confirm="Remove this entry?" busy={remove.busy} onConfirm={async () => { if (await remove.run({ id: c.id })) reload(); }} />}</div>
      </Note>
    );
  }
  const [tone, words] = conn.kind === 'http' && c.state === 'on' ? ['ok', 'on'] as const : STATE[c.state];
  return (
    <div className="flex flex-col gap-1.5">
      <ItemRow icon={<Dot tone={tone} />} title={c.name} onClick={() => setOpen(!open)}
        sub={conn.kind === 'command' ? [conn.command, ...(conn.args ?? [])].join(' ') : conn.url}
        tags={<>
          <span className="text-[11.5px] text-muted">{words}</span>
          <span className="text-[11.5px] text-muted">{on} of {c.tools.length} tools on{c.tokens ? `, ${c.tokens.toLocaleString()} tokens` : ''}</span>
          {conn.kind !== 'http' && unseen > 0 && c.confirmed && <Tag tone="warn">{unseen} to look at</Tag>}
        </>}>
        <Button kind="ghost" small busy={test.busy} onClick={async () => { await test.run({ id: c.id }); reload(); }}>Test</Button>
        <Button kind="ghost" small onClick={onEdit}>Edit</Button>
      </ItemRow>
      {(test.result || test.error) && <div className="pl-3"><Outcome ok={test.error ? false : test.result?.ok}>{test.error ?? test.result?.message}</Outcome></div>}
      {!test.result && c.reason && <div className="pl-3"><Outcome ok={false}>{c.reason}</Outcome></div>}
      {!c.confirmed && (
        <Note level="warn">
          This connection was written or changed outside this page, so it is off. Open Edit to look at it. If it is what you want, confirm it.
          <span className="mt-2 flex items-center gap-2"><Button small busy={confirm.busy} onClick={async () => { if (await confirm.run({ id: c.id })) reload(); }}>Confirm and use it</Button>{confirm.error && <span className="text-bad">{confirm.error}</span>}</span>
        </Note>
      )}
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="cursor-pointer self-start pl-3 text-[12px] font-semibold text-teal hover:underline">{open ? 'Hide tools' : `Choose tools (${c.tools.length})`}</button>
      {open && !c.tools.length && <span className="pl-3 text-[12.5px] text-muted">No tools known yet. Press Test to connect.</span>}
      {open && c.tools.map((t) => <ToolRow key={t.name} id={c.id} t={t} kind={conn.kind} locked={!c.confirmed} contextTokens={contextTokens} reload={reload} />)}
    </div>
  );
}

function ToolRow({ id, t, kind, locked, contextTokens, reload }: { id: string; t: Tool; kind: Kind; locked: boolean; contextTokens: number; reload: () => void }) {
  const set = useAction('connections.tool');
  return (
    <div className="ml-3 flex flex-col gap-1.5 rounded-[10px] border border-line bg-ground px-3 py-2">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-mono text-[12.5px] font-semibold break-all text-text">{t.name}</span>
        {kind !== 'http' && t.changed && <Tag tone="warn">changed</Tag>}
        {kind !== 'http' && t.fresh && <Tag>new</Tag>}
        {t.destructive && <Tag tone="bad">can delete</Tag>}
        {t.readOnly && <Tag>{kind === 'http' ? 'only reads' : 'says it only reads'}</Tag>}
        <span className="ml-auto text-[11.5px] text-muted" title={`${share(t.tokens, contextTokens)} of the local model's context`}>{t.tokens} tokens</span>
      </div>
      <div className="max-h-28 overflow-y-auto text-[12px] leading-snug break-words text-muted">{t.description || t.title || 'The service gives no description.'}</div>
      {t.params.length > 0 && <div className="font-mono text-[11.5px] break-words text-muted">{t.params.join(', ')}</div>}
      <div role="radiogroup" aria-label={`May Atlas use ${t.name}`} className="flex flex-wrap gap-1.5">
        {LEVELS.map((o) => {
          const on = o.value === t.level;
          return (
            <button key={o.value} type="button" role="radio" aria-checked={on} disabled={set.busy || locked}
              // a changed tool is off; choosing "off" again says it was seen
              onClick={async () => { if ((!on || t.changed || t.fresh) && await set.run({ id, tool: t.name, level: o.value })) reload(); }}
              className={cx('h-7 cursor-pointer rounded-lg border px-2.5 text-[11.5px] font-semibold disabled:cursor-default disabled:opacity-60 pointer-coarse:h-10',
                on ? 'border-teal/50 bg-teal-soft text-text' : 'border-line text-text-2 hover:border-line-2 hover:text-text')}>{o.label}</button>
          );
        })}
      </div>
      {set.error && <span className="text-[12.5px] text-bad">{set.error}</span>}
    </div>
  );
}

// ── add and edit ──

const emptyRequest = (): Req => ({ name: '', description: '', method: 'GET', path: '/', params: [] });

function ConnEditor({ view, onCancel, onDone }: { view?: View; onCancel: () => void; onDone: (secretDropped?: boolean) => void }) {
  const save = useAction<{ id: string; secretDropped: boolean }>('connections.save');
  const remove = useAction('connections.remove');
  const [c, setC] = useState<Conn>(() => ({ name: '', enabled: true, kind: 'mcp', ...view?.connection, ...(view ? { id: view.id } : {}) }));
  const [args, setArgs] = useState((c.args ?? []).join('\n'));
  const [secret, setSecret] = useState('');
  const [drop, setDrop] = useState(false);
  const set = <K extends keyof Conn>(k: K, v: Conn[K]) => setC((x) => ({ ...x, [k]: v }));
  const requests = c.requests ?? [];
  const setRequest = (i: number, r: Req | null) => set('requests', r ? requests.map((x, n) => (n === i ? r : x)) : requests.filter((_, n) => n !== i));
  const where = c.kind === 'command' ? c.command?.trim() : c.url?.trim();

  const submit = async () => {
    const connection: Conn = {
      ...c, name: c.name.trim(),
      ...(c.kind === 'command' ? { args: args.split('\n').map((a) => a.trim()).filter(Boolean) } : {}),
    };
    const r = await save.run({ connection, ...(drop ? { secret: '' } : secret.trim() ? { secret: secret.trim() } : {}) });
    if (r) onDone(r.secretDropped);
  };

  return (
    <Editor title={view ? `Edit ${view.name}` : 'Add a service for Atlas'} footer={<>
      <Button kind="pri" busy={save.busy} disabled={!c.name.trim() || !where} onClick={() => void submit()}>{view ? 'Save' : 'Add and connect'}</Button>
      <Button kind="ghost" onClick={onCancel}>Cancel</Button>
      {(save.error || remove.error) && <span className="min-w-0 text-[12.5px] text-bad">{save.error ?? remove.error}</span>}
      {view && <span className="ml-auto"><ConfirmButton label="Remove" confirm="Remove it and its secret?" busy={remove.busy} onConfirm={async () => { if (await remove.run({ id: view.id })) onDone(); }} /></span>}
    </>}>
      <Field label="Name" help="Atlas and you see its tools under this name."><TextInput value={c.name} onChange={(v) => set('name', v)} placeholder="e.g. Home Assistant" maxLength={60} /></Field>
      {!view && <Field label="How it is reached"><Choice value={c.kind} onChange={(v) => { set('kind', v); if (v === 'http' && !requests.length) set('requests', [emptyRequest()]); }} options={KINDS} /></Field>}
      {c.kind !== 'command' ? (
        <Field label="Address" help={c.kind === 'http' ? 'What all requests start with. Each request below adds its path.' : undefined}>
          <TextInput value={c.url} onChange={(v) => set('url', v)} mono inputMode="url" placeholder={c.kind === 'http' ? 'http://192.168.1.20:8123/api' : 'http://192.168.1.20:8080/mcp'} />
        </Field>
      ) : (
        <>
          <Field label="Program" help="A name such as node, npx or uvx, or the full path. It runs without a shell, and AtlasOS’s own secrets are not passed on.">
            <TextInput value={c.command} onChange={(v) => set('command', v)} mono placeholder="npx" />
          </Field>
          <Field label="Arguments, one per line" help="Exactly as given, without quotes. They are kept in the settings file, so do not put a secret here.">
            <TextArea value={args} onChange={setArgs} mono rows={4} />
          </Field>
          <Field label="Folder to start in" help="Empty: your home folder."><FolderPicker value={c.cwd ?? ''} onChange={(v) => set('cwd', v)} /></Field>
          <Field label="Variable for the secret" help="Only if the program needs a key or token: the environment variable it reads it from.">
            <TextInput value={c.secretEnv} onChange={(v) => set('secretEnv', v)} mono placeholder="e.g. API_KEY" />
          </Field>
        </>
      )}
      <Field label="Secret (key or token)" help="Kept in AtlasOS’s data folder, apart from the settings file. It is never shown again and no model sees it.">
        <TextInput type="password" autoComplete="off" value={secret} onChange={(v) => { setSecret(v); setDrop(false); }} mono
          placeholder={drop ? 'will be removed' : view?.hasSecret ? 'stored; type here to replace it' : 'none'} />
      </Field>
      {view?.hasSecret && <Switch checked={drop} onChange={(v) => { setDrop(v); if (v) setSecret(''); }} label="Remove the stored secret" />}
      {c.kind !== 'command' && (
        <Field label="Header for the secret" help={c.header && c.header.toLowerCase() !== 'authorization' ? 'Sent as this header with the secret alone.' : 'Empty: “Authorization: Bearer …”, which most services expect.'}>
          <TextInput value={c.header} onChange={(v) => set('header', v)} mono placeholder="Authorization" />
        </Field>
      )}
      {c.kind === 'http' && (
        <div className="flex flex-col gap-2">
          <span className="text-[12px] font-semibold text-text-2">Requests Atlas may send</span>
          {requests.map((r, i) => <RequestEditor key={i} r={r} onChange={(x) => setRequest(i, x)} />)}
          <div><Button small onClick={() => set('requests', [...requests, emptyRequest()])}>Add request</Button></div>
          <span className="text-[12px] leading-snug text-muted">New and changed requests start with “Atlas asks first”.</span>
        </div>
      )}
      <Switch checked={c.enabled} onChange={(v) => set('enabled', v)} label="On" help="Off: Atlas loses all its tools; your choices are kept." />
      {c.kind !== 'http' && !view && <Note>All its tools start switched off. After connecting, choose which ones Atlas may use.</Note>}
    </Editor>
  );
}

const METHODS = (['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] as const).map((value) => ({ value, label: value }));
const TYPES = [{ value: 'string' as const, label: 'text' }, { value: 'number' as const, label: 'number' }, { value: 'boolean' as const, label: 'yes / no' }];

function RequestEditor({ r, onChange }: { r: Req; onChange: (r: Req | null) => void }) {
  const set = <K extends keyof Req>(k: K, v: Req[K]) => onChange({ ...r, [k]: v });
  const param = (i: number, p: Param | null) => set('params', p ? r.params.map((x, n) => (n === i ? p : x)) : r.params.filter((_, n) => n !== i));
  return (
    <div className="flex flex-col gap-2.5 rounded-[10px] border border-line bg-ground px-3 py-2.5">
      <Field label="Name"><TextInput value={r.name} onChange={(v) => set('name', v)} mono placeholder="e.g. turn_on_light" /></Field>
      <Field label="What it does" help="Atlas chooses by this sentence."><TextInput value={r.description} onChange={(v) => set('description', v)} placeholder="Turns on the light in a room" /></Field>
      <div className="grid grid-cols-[110px_minmax(0,1fr)] gap-2">
        <Field label="Method"><Select value={r.method} onChange={(v) => set('method', v)} options={METHODS} /></Field>
        <Field label="Path"><TextInput value={r.path} onChange={(v) => set('path', v)} mono placeholder="/lights/{room}" /></Field>
      </div>
      <span className="text-[12px] leading-snug text-muted">{'{name}'} in the path takes the parameter of that name. The others go {r.method === 'GET' || r.method === 'DELETE' ? 'into the address after “?”' : 'into the body as JSON'}.</span>
      {r.params.map((p, i) => (
        <div key={i} className="flex flex-wrap items-center gap-2">
          <div className="min-w-28 flex-1"><TextInput value={p.name} onChange={(v) => param(i, { ...p, name: v })} mono placeholder="name" aria-label="Parameter name" /></div>
          <div className="w-28"><Select value={p.type} onChange={(v) => param(i, { ...p, type: v })} options={TYPES} /></div>
          <div className="min-w-40 flex-[2]"><TextInput value={p.description} onChange={(v) => param(i, { ...p, description: v })} placeholder="what it means" aria-label="Parameter description" /></div>
          <Switch checked={!!p.required} onChange={(v) => param(i, { ...p, required: v })} aria="Required" />
          <span className="text-[11.5px] text-muted">required</span>
          <Button kind="ghost" small aria-label={`Remove parameter ${p.name}`} onClick={() => param(i, null)}>Remove</Button>
        </div>
      ))}
      <div className="flex gap-2">
        <Button kind="ghost" small onClick={() => set('params', [...r.params, { name: '', type: 'string' }])}>Add parameter</Button>
        <Button kind="ghost" small onClick={() => onChange(null)}>Remove request</Button>
      </div>
    </div>
  );
}
