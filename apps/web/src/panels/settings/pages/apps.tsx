// Apps: hosted apps AtlasOS starts, stops and opens. Detect finds the usual ones; Test checks the address.
import { useMemo, useState } from 'react';
import { useAtlas } from '../../../state.ts';
import { NONE, saveSection, slugFor, useAction, useSaving, useSettings } from '../model.ts';
import type { AppCfg } from '../model.ts';
import { FolderPicker } from '../picker.tsx';
import {
  ActionButton, Button, Card, ConfirmButton, Dot, Editor, Field, ItemRow, Note, Outcome, Page, SaveText, Select, Switch, Tag, TextInput,
} from '../ui.tsx';

/** app.detect answers { app, reason, configured, running, note? } per find */
type Found = { app: AppCfg; reason?: string; configured?: boolean; running?: boolean; note?: string };
type TestResult = { ok?: boolean; health?: string; status?: number | null; ms?: number | null; target?: string | null; message?: string; reason?: string };

const asFound = (r: unknown): Found[] => (Array.isArray(r) ? r : [])
  .map((x) => ((x as Found)?.app ? (x as Found) : { app: x as AppCfg }))
  .filter((f) => f.app && typeof f.app.name === 'string');

/** Leave out what is empty or the default, so the file stays short. */
const clean = (a: AppCfg): AppCfg => Object.fromEntries(Object.entries(a).filter(([k, v]) =>
  v !== '' && v !== undefined && !(k === 'gpu' && v === false) && !(k === 'keepRunning' && v === true))) as unknown as AppCfg;

const testText = (r: TestResult | undefined, error: string | undefined) => error
  ?? r?.message ?? (r?.ok ? `Answers${r.status ? ` (HTTP ${r.status})` : ''}${r.ms != null ? ` in ${Math.round(r.ms)} ms` : ''}.` : r?.reason ?? 'Does not answer.');

/** project choices from the map: value is the project's slug */
function useProjects() {
  const things = useAtlas((s) => s.things);
  return useMemo(() => Object.values(things).filter((t) => t.kind === 'project')
    .map((t) => ({ value: String(t.attrs.slug ?? t.id.replace(/^project:/, '')), label: t.name }))
    .sort((a, b) => a.label.localeCompare(b.label)), [things]);
}

export function AppsPage() {
  const data = useSettings((s) => s.data);
  const [editing, setEditing] = useState<string | null>(null);
  const [seed, setSeed] = useState<AppCfg | null>(null);
  const saving = useSaving();
  const detect = useAction<unknown>('app.detect');
  if (!data) return <Page title="Apps"><Note>Loading…</Note></Page>;
  const apps = data.value.apps;
  const write = (list: AppCfg[], what: string) => saving.run(() => saveSection('apps', list), what);
  const found = detect.result === undefined ? undefined
    : asFound(detect.result).filter((f) => !f.configured && !apps.some((a) => a.id === f.app.id || (f.app.url && a.url === f.app.url)));
  const add = (cfg: AppCfg) => write([...apps, clean({ ...cfg, id: slugFor(cfg.id || cfg.name, apps.map((a) => a.id)) })], `${cfg.name} added`);

  return (
    <Page
      title="Apps"
      intro="Self-hosted apps you start, stop and open from AtlasOS. An app without a start command is only opened."
      right={editing !== 'new' && <Button kind="pri" onClick={() => { setSeed(null); setEditing('new'); }}>Add app</Button>}
    >
      {editing === 'new' && (
        <AppEditor seed={seed ?? undefined} apps={apps} saving={saving} onCancel={() => setEditing(null)}
          onSave={async (a) => { if (await write([...apps, a], `${a.name} added`)) setEditing(null); }} />
      )}

      <Card title="Your apps" anchor="apps.list">
        {!apps.length && <p className="m-0 text-[13px] text-muted">No apps yet. Detect looks for the usual ones on this machine.</p>}
        <div className="flex flex-col gap-1.5">
          {apps.map((a) => editing === a.id ? (
            <AppEditor key={a.id} initial={a} apps={apps} saving={saving} onCancel={() => setEditing(null)}
              onSave={async (next) => { if (await write(apps.map((x) => (x.id === a.id ? next : x)), `${next.name} saved`)) setEditing(null); }}
              onRemove={async () => { if (await write(apps.filter((x) => x.id !== a.id), `${a.name} removed`)) setEditing(null); }} />
          ) : <AppRow key={a.id} app={a} onEdit={() => setEditing(a.id)} />)}
        </div>
        {editing === null && <SaveText saving={saving} />}
      </Card>

      <Card title="Detect" anchor="apps.detect" right={<ActionButton run={detect} label={found ? 'Detect again' : 'Detect'} busyLabel="Looking…" />}>
        <p className="m-0 text-[13px] text-muted">Looks for apps on this machine (your projects with a Procfile, ComfyUI, local model servers, Ollama) and lists them to add with one tap.</p>
        {detect.error && <Note level="bad">{detect.error}</Note>}
        {found && !found.length && <p className="m-0 text-[13px] text-text-2">Nothing new found.</p>}
        {found && found.length > 0 && (
          <div className="flex flex-col gap-1.5">
            {found.map((f) => (
              <ItemRow key={(f.app.id || f.app.name) + (f.app.url ?? '')} icon={<Dot tone={f.running ? 'ok' : 'idle'} />} title={f.app.name}
                sub={[f.reason ?? f.app.url ?? f.app.start, f.note].filter(Boolean).join(' · ')}
                tags={<>{f.running && <span className="text-[11.5px] text-muted">running</span>}{f.app.gpu && <Tag tone="warn">GPU</Tag>}</>}
                onClick={() => { setSeed(f.app); setEditing('new'); }}>
                <Button small busy={saving.state === 'busy'} onClick={() => void add(f.app)}>Add</Button>
              </ItemRow>
            ))}
          </div>
        )}
      </Card>
    </Page>
  );
}

function AppRow({ app, onEdit }: { app: AppCfg; onEdit: () => void }) {
  const thing = useAtlas((s) => s.things[`app:${app.id}`]);
  const machines = useSettings((s) => s.data?.value.machines ?? NONE);
  const test = useAction<TestResult>('app.test');
  const state = String(thing?.attrs.state ?? thing?.state ?? '');
  const health = String(thing?.attrs.health ?? '');
  const tone = state === 'running' || health === 'up' ? 'ok' : state === 'starting' || state === 'stopping' ? 'warn' : health === 'down' ? 'bad' : 'idle';
  return (
    <div className="flex flex-col gap-1">
      <ItemRow
        icon={<Dot tone={tone} />}
        title={app.name}
        sub={app.url || app.start || 'no address'}
        onClick={onEdit}
        tags={(
          <>
            {state && <span className="text-[11.5px] text-muted">{state}</span>}
            {app.gpu && <Tag tone="warn">GPU</Tag>}
            {app.machine && <Tag>{machines.find((m) => m.id === app.machine)?.name ?? app.machine}</Tag>}
          </>
        )}
      >
        {test.available && <Button kind="ghost" small busy={test.busy} onClick={() => void test.run({ app: app.id })}>Test</Button>}
        <Button kind="ghost" small onClick={onEdit}>Edit</Button>
      </ItemRow>
      {(test.result || test.error) && (
        <div className="pl-3">
          <Outcome ok={test.error ? false : test.result?.ok}>{testText(test.result, test.error)}</Outcome>
        </div>
      )}
    </div>
  );
}

function AppEditor({ initial, seed, apps, onSave, onCancel, onRemove, saving }: {
  initial?: AppCfg; seed?: AppCfg; apps: AppCfg[]; onSave: (a: AppCfg) => void; onCancel: () => void; onRemove?: () => void;
  saving: ReturnType<typeof useSaving>;
}) {
  const machines = useSettings((s) => s.data?.value.machines ?? NONE);
  const projects = useProjects();
  const test = useAction<TestResult>('app.test');
  const start = initial ?? seed;
  const [a, setA] = useState<AppCfg>({ id: '', name: '', ...start });
  const [more, setMore] = useState(!!(start?.stop || start?.health || start?.project));
  const set = <K extends keyof AppCfg>(k: K, v: AppCfg[K]) => setA((x) => ({ ...x, [k]: v }));
  const others = apps.filter((x) => x.id !== initial?.id);
  const projectOptions = [{ value: '', label: 'None' }, ...projects];
  if (a.project && !projects.some((p) => p.value === a.project)) projectOptions.push({ value: a.project, label: a.project });

  return (
    <Editor
      title={initial ? `Edit ${initial.name}` : 'Add an app'}
      footer={(
        <>
          <Button kind="pri" disabled={!a.name.trim() || (!a.url?.trim() && !a.start?.trim())} busy={saving.state === 'busy'}
            onClick={() => onSave(clean({ ...a, name: a.name.trim(), id: initial?.id ?? slugFor(a.id || a.name, others.map((x) => x.id)) }))}>
            {initial ? 'Save app' : 'Add app'}
          </Button>
          {test.available && (
            <Button busy={test.busy} disabled={!a.url?.trim()} onClick={() => void test.run({ url: a.url?.trim(), ...(a.health?.trim() ? { health: a.health.trim() } : {}) })}>Test address</Button>
          )}
          <Button kind="ghost" onClick={onCancel}>Cancel</Button>
          <SaveText saving={saving} />
          {onRemove && <span className="ml-auto"><ConfirmButton label="Remove" confirm="Remove this app from AtlasOS?" onConfirm={onRemove} busy={saving.state === 'busy'} /></span>}
        </>
      )}
    >
      <Field label="Name"><TextInput value={a.name} onChange={(v) => set('name', v)} placeholder="e.g. ComfyUI" /></Field>
      <Field label="Address" help="Where it opens. AtlasOS also checks here whether it is up.">
        <TextInput value={a.url} onChange={(v) => set('url', v)} mono placeholder="http://127.0.0.1:8188" inputMode="url" />
      </Field>
      {(test.result || test.error) && <Outcome ok={test.error ? false : test.result?.ok}>{testText(test.result, test.error)}</Outcome>}
      {a.procfile ? (
        <Note>Starts with <span className="mono">{a.start}</span> in <span className="mono">{a.cwd}</span>. This comes from the Procfile of its project; when it changes there, you are asked at the next start. The app gets the port of the address above. Keep that port: what a browser stores for the app hangs on it.</Note>
      ) : (
        <Field label="Start command" help="Leave empty for an app that is only opened, not started by AtlasOS.">
          <TextInput value={a.start} onChange={(v) => set('start', v)} mono placeholder="e.g. run_nvidia_gpu.bat" />
        </Field>
      )}
      {!a.procfile && a.start?.trim() && (
        <Field label="Working folder" help="The folder the start command runs in.">
          <FolderPicker value={a.cwd ?? ''} onChange={(v) => set('cwd', v)} />
        </Field>
      )}
      <Switch checked={!!a.gpu} onChange={(v) => set('gpu', v)} label="Uses the GPU exclusively"
        help="AtlasOS does not run it together with the local model: starting one asks to stop the other." />
      {a.start?.trim() && (
        <Switch checked={a.keepRunning !== false} onChange={(v) => set('keepRunning', v)} label="Keeps running when AtlasOS stops"
          help="Off: AtlasOS ends the app when AtlasOS itself is stopped." />
      )}
      {machines.length > 0 && (
        <Field label="Machine">
          <Select value={a.machine ?? ''} onChange={(v) => set('machine', v)} options={[{ value: '', label: 'This machine' }, ...machines.map((m) => ({ value: m.id, label: m.name }))]} />
        </Field>
      )}
      {!more ? (
        <button type="button" onClick={() => setMore(true)} className="cursor-pointer self-start text-[12px] font-semibold text-teal hover:underline">More: stop command, health check, project</button>
      ) : (
        <>
          <Field label="Stop command" help="Leave empty to end the process AtlasOS started.">
            <TextInput value={a.stop} onChange={(v) => set('stop', v)} mono />
          </Field>
          <Field label="Health path" help="Added to the address to check that the app is up. Empty means the address itself.">
            <TextInput value={a.health} onChange={(v) => set('health', v)} mono placeholder="/" />
          </Field>
          <Field label="Project" help="The project this app belongs to; it is drawn there on the map.">
            <Select value={a.project ?? ''} onChange={(v) => set('project', v)} options={projectOptions} />
          </Field>
        </>
      )}
    </Editor>
  );
}
