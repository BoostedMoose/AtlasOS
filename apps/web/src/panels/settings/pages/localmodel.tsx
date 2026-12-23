// The local model: run by AtlasOS itself with its own llama.cpp and a model file, or by another model server.
import { useEffect, useMemo, useState } from 'react';
import { useAtlas } from '../../../state.ts';
import { NapButton, napText, useNap } from '../../../ui/nap.tsx';
import { modelFileName } from '../../../ui/talk.ts';
import { useAction } from '../model.ts';
import type { FieldState } from '../model.ts';
import { useNav } from '../nav.ts';
import { FolderPicker } from '../picker.tsx';
import { ActionButton, Button, Card, Choice, Field, Note, NumberInput, Outcome, Switch, Tag, TextInput } from '../ui.tsx';

type ModelStatus = { ok?: boolean; model?: string; contextTokens?: number; vramGb?: number; tokensPerSec?: number; reason?: string };
type ModelTest = { ok?: boolean; seconds?: number; tokensPerSec?: number; reason?: string };
type Candidate = { baseUrl: string; model?: string; models?: string[]; name?: string };
type Runtime = {
  managed: boolean; installed: { version: string; backend: string; path: string } | null; installing: boolean; steps: string[];
  state: 'running' | 'stopped' | 'starting' | 'stopping'; outdated: 'settings' | 'outside' | null; problem: string | null;
};
type ModelFile = { path: string; name: string; sizeGb: number; vision: boolean };
type FieldOf = <T>(path: string[]) => FieldState<T>;

const APP = { app: 'local-model' };
const BACKEND: Record<string, string> = { cuda: 'CUDA', vulkan: 'Vulkan', cpu: 'processor only' };

export function LocalModelCard({ field: f }: { field: FieldOf }) {
  const status = useAction<ModelStatus>('model.status', true);
  const test = useAction<ModelTest>('model.test');
  const runtime = useAction<Runtime>('model.runtime', true);
  const enabled = f<boolean>(['local', 'enabled']);
  const file = f<string>(['local', 'file']);
  const ctx = f<number>(['local', 'contextTokens']);
  const [other, setOther] = useState(false);
  const [last, setLast] = useState('');
  const own = runtime.available && !other;
  const rt = runtime.result;
  const app = useAtlas((s) => s.things['app:local-model']?.state);

  // without a file the other server is what is in use, unless the owner is about to choose one
  useEffect(() => { if (rt && !rt.managed && !file.value && status.result?.ok) setOther(true); }, [rt?.managed, status.result?.ok]);
  // a discarded draft brings the file back
  useEffect(() => { if (file.value) setOther(false); }, [file.value]);
  const busy = !!rt && (rt.installing || rt.state === 'starting' || rt.state === 'stopping');
  useEffect(() => {
    if (!busy) return;
    const t = setInterval(() => { void runtime.run(); void status.run(); }, 2000);
    return () => clearInterval(t);
  }, [busy]);
  useEffect(() => { void runtime.run(); void status.run(); }, [app]);

  return (
    <Card anchor="models.local" title="Local model" right={<ActionButton run={test} label="Test" small busyLabel="Asking…" />}>
      <Switch checked={enabled.value !== false} onChange={enabled.change} label="Use the local model"
        help="For Atlas, background jobs and local agents. Costs no subscription limit and works without internet." />
      {(status.result || status.error) && !test.result && !test.error && (
        <Outcome ok={status.error ? false : busy ? undefined : status.result?.ok}>
          {status.error ?? (status.result?.ok
            ? `${modelFileName(status.result.model ?? '') || 'A model'} is loaded${status.result.contextTokens ? ` · ${status.result.contextTokens.toLocaleString('en')} tokens context` : ''}${status.result.vramGb ? ` · ${status.result.vramGb.toFixed(1)} GB VRAM` : ''}.`
            : status.result?.reason ?? 'The model does not answer.')}
        </Outcome>
      )}
      {(test.result || test.error) && (
        <Outcome ok={test.error ? false : test.result?.ok}>
          {test.error ?? (test.result?.ok
            ? `Answered in ${test.result.seconds?.toFixed(1) ?? '?'} s${test.result.tokensPerSec ? `, ${Math.round(test.result.tokensPerSec)} tokens per second` : ''}.`
            : test.result?.reason ?? 'It did not answer.')}
        </Outcome>
      )}

      {runtime.available && (
        <Choice columns value={own ? 'own' : 'other'} options={[
          { value: 'own', label: 'AtlasOS runs it', help: 'With its own llama.cpp. You only choose the model file.' },
          { value: 'other', label: 'Another model server', help: 'Ollama, LM Studio or a llama-server of your own.' },
        ]} onChange={(v) => {
          setOther(v === 'other');
          if (v === 'other') { if (file.value) setLast(file.value); file.change(''); } else if (last) file.change(last);
        }} />
      )}
      {own ? <OwnFields f={f} rt={rt} refresh={() => { void runtime.run(); void status.run(); }} /> : <OtherFields f={f} model={status.result?.model} />}
      <Field label="Context size" field={ctx as FieldState<unknown>}
        help={own ? 'Tokens the model can read at once. More needs more video memory. Applies when the model is started again.' : 'Tokens the model can read at once. Must not exceed what the model server was started with.'}>
        <NumberInput value={ctx.value} onChange={ctx.change} min={1024} />
      </Field>
    </Card>
  );
}

function OwnFields({ f, rt, refresh }: { f: FieldOf; rt: Runtime | undefined; refresh: () => void }) {
  const file = f<string>(['local', 'file']);
  const autostart = f<boolean>(['local', 'autostart']);
  const autoSleep = f<boolean>(['local', 'autoSleep']);
  const args = f<string>(['local', 'args']);
  const { asleep } = useNap();
  const files = useAction<ModelFile[]>('model.files', true);
  const install = useAction('model.install');
  const start = useAction<{ message?: string }>('app.start');
  const stop = useAction('app.stop');
  const [restarting, setRestarting] = useState(false);
  const failed = install.error ?? start.error ?? stop.error;
  const up = rt?.state === 'running' || rt?.state === 'starting';
  const same = (a: string, b?: string) => a.toLowerCase() === (b ?? '').toLowerCase();

  return (
    <>
      {rt && (
        <div className="flex flex-col gap-2 rounded-[10px] border border-line bg-ground px-3 py-2">
          <div className="flex flex-wrap items-center gap-2">
            <span className="min-w-0 flex-1 text-[12.5px] text-text-2">
              {rt.installed ? <>llama.cpp <span className="font-mono">{rt.installed.version}</span> · {BACKEND[rt.installed.backend] ?? rt.installed.backend}</> : 'llama.cpp is not installed yet; AtlasOS downloads it once a model is chosen.'}
            </span>
            <Button small busy={install.busy || rt.installing} onClick={() => { void install.run().then(refresh); setTimeout(refresh, 500); }}>
              {install.busy || rt.installing ? 'Installing…' : rt.installed ? 'Update' : 'Install'}
            </Button>
            {rt.managed && !rt.problem && <NapButton />}
            {rt.managed && !rt.problem && !asleep && (up ? (
              <>
                <Button small busy={restarting} disabled={stop.busy} onClick={() => void (async () => {
                  setRestarting(true);
                  try { if (await stop.run(APP) !== undefined) await start.run(APP); } finally { setRestarting(false); refresh(); }
                })()}>Restart</Button>
                <Button small busy={stop.busy && !restarting} disabled={restarting} onClick={() => void stop.run(APP).then(refresh)}>Stop</Button>
              </>
            ) : (
              <Button small kind="pri" busy={start.busy || rt.state === 'stopping'} onClick={() => void start.run(APP).then(refresh)}>Start</Button>
            ))}
          </div>
          {rt.installing && rt.steps.length > 0 && <span className="font-mono text-[11.5px] break-words text-muted">{rt.steps[rt.steps.length - 1]}</span>}
          {asleep && <span className="text-[12px] text-muted">{napText(asleep)}.</span>}
          {rt.state === 'starting' && <span className="text-[12px] text-muted">The model is loading. A large one takes a few minutes.</span>}
          {rt.outdated === 'settings' && <span className="text-[12px] text-warn">The running model was started with other settings or an older llama.cpp. Restart it to apply the current ones.</span>}
          {rt.outdated === 'outside' && <span className="text-[12px] text-warn">The running model was started outside AtlasOS. Restart it to let AtlasOS run it.</span>}
        </div>
      )}
      {failed && <Note level="bad">{failed}</Note>}
      {start.result?.message && rt?.state === 'stopped' && <Note>{start.result.message}</Note>}

      <Field label="Model" help="A .gguf file. Of a model in several parts, the first one.">
        {files.busy && !files.result && <span className="text-[12.5px] text-muted">Looking for models…</span>}
        {(files.result ?? []).map((m) => {
          const on = same(m.path, file.value);
          return (
            <button key={m.path} type="button" aria-pressed={on} onClick={() => file.change(m.path)}
              className={`flex min-h-11 w-full cursor-pointer items-center gap-2 rounded-[10px] border px-3 py-2 text-left ${on ? 'border-teal/50 bg-teal-soft' : 'border-line bg-ground hover:border-line-2'}`}>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[13px] font-semibold text-text">{m.name}</span>
                <span className="block truncate font-mono text-[11.5px] text-muted">{m.path}</span>
              </span>
              {m.vision && <Tag>pictures</Tag>}
              <span className="font-mono text-[11px] text-muted">{m.sizeGb.toFixed(1)} GB</span>
            </button>
          );
        })}
        <div><Button small kind={files.result && !files.result.length ? 'pri' : 'default'} onClick={() => useNav.getState().go('resources', null, 'resources.models')}>Download a model</Button></div>
        <FolderPicker value={file.value ?? ''} files=".gguf" placeholder="Choose a .gguf file, or paste its path" onChange={file.change} />
      </Field>
      <Switch checked={autostart.value !== false} onChange={autostart.change} label="Start with AtlasOS"
        help="Loads the model as soon as AtlasOS runs, unless another app holds the GPU. It ends when AtlasOS is stopped." />
      <Switch checked={autoSleep.value !== false} onChange={autoSleep.change} label="Sleep while another program needs the GPU"
        help="A game, a render or an app like ComfyUI: the model finishes its answer, frees the GPU and memory, and comes back once that program is done. Browsers and video do not count." />
      <Field label="Further arguments" field={args as FieldState<unknown>} help="For llama-server, if you need them. File, address and context size are set by AtlasOS.">
        <TextInput value={args.value} onChange={args.change} mono placeholder="none" />
      </Field>
    </>
  );
}

function OtherFields({ f, model: loaded }: { f: FieldOf; model?: string }) {
  const detect = useAction<Candidate[] | Candidate>('model.detect');
  const things = useAtlas((s) => s.things);
  const baseUrl = f<string>(['local', 'baseUrl']);
  const model = f<string>(['local', 'model']);
  const start = f<string>(['local', 'start']);
  const candidates = detect.result === undefined ? undefined : (Array.isArray(detect.result) ? detect.result : [detect.result]).filter(Boolean);
  const names = useMemo(() => {
    const out = new Set<string>();
    if (loaded) out.add(loaded);
    for (const c of candidates ?? []) for (const m of [c.model, ...(c.models ?? [])]) if (m) out.add(m);
    for (const t of Object.values(things)) if (t.kind === 'model') out.add(String(t.attrs.name ?? t.name));
    return [...out].filter((n) => n && n !== 'undefined');
  }, [loaded, candidates, things]);

  return (
    <>
      <div><ActionButton run={detect} label="Detect" small busyLabel="Looking…" /></div>
      {candidates && (
        <div className="flex flex-col gap-1.5">
          {!candidates.length && <p className="m-0 text-[13px] text-text-2">No model server found. Start it, or enter its address below.</p>}
          {candidates.map((c) => (
            <div key={c.baseUrl + (c.model ?? '')} className="flex items-center gap-2 rounded-[10px] border border-line bg-ground px-3 py-2">
              <span className="min-w-0 flex-1">
                <span className="block truncate font-mono text-[12.5px] text-text">{c.baseUrl}</span>
                {(c.model || c.name) && <span className="block truncate text-[12px] text-muted">{c.model ?? c.name}</span>}
              </span>
              <Button small onClick={() => { baseUrl.change(c.baseUrl); if (c.model) model.change(c.model); }}>Use</Button>
            </div>
          ))}
        </div>
      )}
      <Field label="Address" field={baseUrl as FieldState<unknown>} help="Of the model server. It has to speak the OpenAI API, as Ollama and llama-server do.">
        <TextInput value={baseUrl.value} onChange={baseUrl.change} mono placeholder="http://127.0.0.1:9931" inputMode="url" />
      </Field>
      <Field label="Model" field={model as FieldState<unknown>} help={names.length ? 'The ones the server reports are offered; empty means whatever is loaded.' : 'Empty means whatever is loaded.'}>
        <TextInput value={model.value} onChange={model.change} mono list="atlas-local-models" placeholder="whatever is loaded" />
        <datalist id="atlas-local-models">{names.map((m) => <option key={m} value={m} />)}</datalist>
        {names.length > 0 && (
          <div className="flex flex-wrap gap-1.5">
            {names.map((m) => (
              <button key={m} type="button" onClick={() => model.change(m)}
                className={`h-7 cursor-pointer rounded-full border px-2.5 font-mono text-[11px] pointer-coarse:h-9 ${m === model.value ? 'border-teal/50 bg-teal-soft text-teal' : 'border-line text-text-2 hover:border-line-2'}`}>
                {m}
              </button>
            ))}
          </div>
        )}
      </Field>
      <Field label="Start command" field={start as FieldState<unknown>} help="Only if AtlasOS should start and stop this server. Leave empty if it runs on its own.">
        <TextInput value={start.value} onChange={start.change} mono placeholder="e.g. ollama serve" />
      </Field>
    </>
  );
}
