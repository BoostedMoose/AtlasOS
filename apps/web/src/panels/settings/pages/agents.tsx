// Agents and models: Claude, Codex, the local model, and what Core runs on.
import { useMemo } from 'react';
import { useAtlas } from '../../../state.ts';
import { useAction, useSaving, useSectionDraft } from '../model.ts';
import type { FieldState } from '../model.ts';
import { ActionButton, Button, Card, Choice, Field, NumberInput, Outcome, Page, SaveBar, Select, Switch, TextInput } from '../ui.tsx';

type Check = { ok?: boolean; version?: string; reason?: string };
type ModelStatus = { ok?: boolean; model?: string; contextTokens?: number; vramGb?: number; tokensPerSec?: number; reason?: string };
type ModelTest = { ok?: boolean; seconds?: number; tokensPerSec?: number; reason?: string };
type Candidate = { baseUrl: string; model?: string; models?: string[]; name?: string };

const LANGUAGES = [
  { value: 'de', label: 'Deutsch' }, { value: 'en', label: 'English' }, { value: 'fr', label: 'Français' },
  { value: 'es', label: 'Español' }, { value: 'it', label: 'Italiano' }, { value: 'nl', label: 'Nederlands' },
];

const CLAUDE_MODELS = [
  { value: '', label: 'Claude Code’s own default' },
  { value: 'opus', label: 'Opus (most capable)' },
  { value: 'sonnet', label: 'Sonnet (balanced)' },
  { value: 'haiku', label: 'Haiku (fast, light on limits)' },
];

function CliCard({ title, field, test, about }: {
  title: string;
  field: <T>(path: string[]) => FieldState<T>;
  test: ReturnType<typeof useAction<Check>>;
  about: string;
}) {
  const id = title.toLowerCase();
  const enabled = field<boolean>([id, 'enabled']);
  const path = field<string>([id, 'path']);
  const model = field<string>([id, 'model']);
  const models = id === 'claude' ? [...CLAUDE_MODELS] : [{ value: '', label: 'Codex’s own default' }];
  if (model.value && !models.some((m) => m.value === model.value)) models.push({ value: model.value, label: model.value });
  return (
    <Card title={title} right={<ActionButton run={test} label="Test" small />}>
      <Switch checked={enabled.value !== false} onChange={enabled.change} label={`Use ${title}`} help={about} />
      {(test.result || test.error) && (
        <Outcome ok={test.error ? false : test.result?.ok}>
          {test.error ?? (test.result?.ok ? `Found${test.result.version ? `, version ${test.result.version}` : ''}, and signed in.` : test.result?.reason ?? 'Not usable.')}
        </Outcome>
      )}
      <Field label="Program" field={path as FieldState<unknown>} help="Where the program is. Found on its own in the usual places.">
        <TextInput value={path.value} onChange={path.change} mono />
      </Field>
      <Field label="Default model" field={model as FieldState<unknown>} help="Used when a task does not name one.">
        {id === 'claude'
          ? <Select value={model.value ?? ''} onChange={model.change} options={models} />
          : <TextInput value={model.value} onChange={model.change} mono placeholder="Codex’s own default" />}
      </Field>
    </Card>
  );
}

export function AgentsPage() {
  const providers = useSectionDraft('providers');
  const core = useSectionDraft('core', ['allow']);
  const saving = useSaving();
  const claudeTest = useAction<Check>('claude.test');
  const codexTest = useAction<Check>('codex.test');
  const status = useAction<ModelStatus>('model.status', true);
  const modelTest = useAction<ModelTest>('model.test');
  const detect = useAction<Candidate[] | Candidate>('model.detect');
  const modelThings = useAtlas((s) => s.things);

  const f = providers.field;
  const enabled = f<boolean>(['local', 'enabled']);
  const baseUrl = f<string>(['local', 'baseUrl']);
  const model = f<string>(['local', 'model']);
  const ctx = f<number>(['local', 'contextTokens']);
  const start = f<string>(['local', 'start']);
  const provider = core.field<'local' | 'claude'>(['provider']);
  const fallback = core.field<'claude' | 'none'>(['fallback']);
  const language = core.field<string>(['language']);
  const fallbackModel = core.field<string>(['fallbackModel']);

  const candidates = detect.result === undefined ? undefined : (Array.isArray(detect.result) ? detect.result : [detect.result]).filter(Boolean);
  const modelNames = useMemo(() => {
    const names = new Set<string>();
    if (status.result?.model) names.add(status.result.model);
    for (const c of candidates ?? []) {
      if (c.model) names.add(c.model);
      for (const m of c.models ?? []) names.add(m);
    }
    for (const t of Object.values(modelThings)) if (t.kind === 'model') names.add(String(t.attrs.name ?? t.name));
    return [...names].filter((n) => n && n !== 'undefined');
  }, [status.result, candidates, modelThings]);

  const dirty = providers.dirty || core.dirty;
  const languages = [...LANGUAGES];
  if (language.value && !languages.some((l) => l.value === language.value)) languages.push({ value: language.value, label: language.value });

  return (
    <Page title="Agents and models" intro="The programs agents run on. Claude and Codex use your existing logins; the local model runs on this machine's GPU.">
      <CliCard title="Claude" field={f} test={claudeTest} about="Claude Code under your Claude subscription." />
      <CliCard title="Codex" field={f} test={codexTest} about="Codex under your ChatGPT login." />

      <Card
        title="Local model"
        right={(
          <>
            <ActionButton run={detect} label="Detect" small busyLabel="Looking…" />
            <ActionButton run={modelTest} label="Test" small busyLabel="Asking…" />
          </>
        )}
      >
        <Switch checked={enabled.value !== false} onChange={enabled.change} label="Use the local model"
          help="For Core, background jobs and local agents. Costs no subscription limit and works without internet." />
        {(status.result || status.error) && !modelTest.result && !modelTest.error && (
          <Outcome ok={status.error ? false : status.result?.ok}>
            {status.error ?? (status.result?.ok
              ? `${status.result.model || 'A model'} is loaded${status.result.contextTokens ? ` · ${status.result.contextTokens.toLocaleString('en')} tokens context` : ''}${status.result.vramGb ? ` · ${status.result.vramGb.toFixed(1)} GB VRAM` : ''}.`
              : status.result?.reason ?? 'The model server does not answer.')}
          </Outcome>
        )}
        {(modelTest.result || modelTest.error) && (
          <Outcome ok={modelTest.error ? false : modelTest.result?.ok}>
            {modelTest.error ?? (modelTest.result?.ok
              ? `Answered in ${modelTest.result.seconds?.toFixed(1) ?? '?'} s${modelTest.result.tokensPerSec ? `, ${Math.round(modelTest.result.tokensPerSec)} tokens per second` : ''}.`
              : modelTest.result?.reason ?? 'It did not answer.')}
          </Outcome>
        )}
        {candidates && (
          <div className="flex flex-col gap-1.5">
            {!candidates.length && <p className="m-0 text-[13px] text-text-2">No model server found. Start llama-server or Ollama, or enter its address below.</p>}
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
        <Field label="Address" field={baseUrl as FieldState<unknown>} help="Of llama-server or Ollama (both speak the same language).">
          <TextInput value={baseUrl.value} onChange={baseUrl.change} mono placeholder="http://127.0.0.1:9931" inputMode="url" />
        </Field>
        <Field label="Model" field={model as FieldState<unknown>} help={modelNames.length ? 'The ones the server reports are offered; empty means whatever is loaded.' : 'Empty means whatever is loaded.'}>
          <TextInput value={model.value} onChange={model.change} mono list="atlas-local-models" placeholder="whatever is loaded" />
          <datalist id="atlas-local-models">{modelNames.map((m) => <option key={m} value={m} />)}</datalist>
          {modelNames.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {modelNames.map((m) => (
                <button key={m} type="button" onClick={() => model.change(m)}
                  className={`h-7 cursor-pointer rounded-full border px-2.5 font-mono text-[11px] pointer-coarse:h-9 ${m === model.value ? 'border-teal/50 bg-teal-soft text-teal' : 'border-line text-text-2 hover:border-line-2'}`}>
                  {m}
                </button>
              ))}
            </div>
          )}
        </Field>
        <Field label="Context size" field={ctx as FieldState<unknown>} help="Tokens the model can read at once. Must not exceed what the model server was started with.">
          <NumberInput value={ctx.value} onChange={ctx.change} min={1024} />
        </Field>
        <Field label="Start command" field={start as FieldState<unknown>} help="Only if Atlas should start and stop the model server itself. Leave empty if it runs on its own.">
          <TextInput value={start.value} onChange={start.change} mono placeholder="e.g. llama-server -m model.gguf --port 9931" />
        </Field>
      </Card>

      <Card title="Core">
        <Field label="Core runs on" field={provider as FieldState<unknown>}>
          <Choice value={provider.value} onChange={provider.change} options={[
            { value: 'local', label: 'Local model', help: 'Works offline and costs no subscription limit.' },
            { value: 'claude', label: 'Claude', help: 'Stronger, but uses your Claude limit.' },
          ]} />
        </Field>
        <Field label="When the local model is busy or off" field={fallback as FieldState<unknown>}>
          <Choice value={fallback.value} onChange={fallback.change} options={[
            { value: 'claude', label: 'Use Claude', help: 'For example while ComfyUI holds the GPU.' },
            { value: 'none', label: 'Wait', help: 'Core answers again once the local model is back.' },
          ]} />
        </Field>
        <Field label="Claude model for Core" field={fallbackModel as FieldState<unknown>}
          help="The Claude model Core uses when it runs on Claude, for example while the local model is down. Empty means Haiku. To have no fallback at all, choose Wait above.">
          <TextInput value={fallbackModel.value ?? ''} onChange={fallbackModel.change} mono list="atlas-core-claude-models" placeholder="haiku" />
          <datalist id="atlas-core-claude-models">
            {CLAUDE_MODELS.filter((m) => m.value).map((m) => <option key={m.value} value={m.value} />)}
          </datalist>
        </Field>
        <Field label="Language" field={language as FieldState<unknown>} help="The language Core answers in.">
          <Select value={language.value} onChange={language.change} options={languages} />
        </Field>
      </Card>

      <SaveBar
        dirty={dirty}
        saving={saving}
        onSave={() => void saving.run(async () => {
          const problems: string[] = [];
          if (providers.dirty) problems.push(...await providers.commit());
          if (core.dirty) problems.push(...await core.commit());
          return problems;
        })}
        onDiscard={() => { providers.discard(); core.discard(); }}
      />
    </Page>
  );
}
