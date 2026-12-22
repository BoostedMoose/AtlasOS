// Models: the programs and model servers that do the thinking: Claude, Codex and the local model.
import { useAction, useSectionDraft } from '../model.ts';
import type { FieldState } from '../model.ts';
import { ActionButton, Card, Field, Outcome, Page, SaveBar, Select, Switch, TextInput } from '../ui.tsx';
import { CLAUDE_MODELS } from '../words.ts';
import { LocalModelCard } from './localmodel.tsx';

type Check = { ok?: boolean; version?: string; reason?: string };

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
    <Card title={title} anchor={`models.${id}`} right={<ActionButton run={test} label="Test" small />}>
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

export function ModelsPage() {
  const providers = useSectionDraft('providers');
  const claudeTest = useAction<Check>('claude.test');
  const codexTest = useAction<Check>('codex.test');
  const f = providers.field;

  return (
    <Page title="Models" intro="The programs and models that do the work. Claude and Codex use your existing logins; the local model runs on this machine's GPU. What Atlas runs on is set under Atlas.">
      <CliCard title="Claude" field={f} test={claudeTest} about="Claude Code under your Claude subscription." />
      <CliCard title="Codex" field={f} test={codexTest} about="Codex under your ChatGPT login." />

      <LocalModelCard field={f} />

      <SaveBar dirty={providers.dirty} saving={providers.saving} onSave={() => void providers.save()} onDiscard={providers.discard} />
    </Page>
  );
}
