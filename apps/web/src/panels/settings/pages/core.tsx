// Atlas: the resident assistant. Where it runs, how it answers, and what it may do for you.
import { useAction, useSectionDraft } from '../model.ts';
import type { FieldState } from '../model.ts';
import { ActionButton, Card, Choice, Field, Outcome, Page, SaveBar, Select, Switch, TextInput } from '../ui.tsx';
import { CLAUDE_MODELS } from '../words.ts';
import { CoreAbilities, CorePermissions } from './corepermissions.tsx';

const LANGUAGES = [
  { value: 'de', label: 'Deutsch' }, { value: 'en', label: 'English' }, { value: 'fr', label: 'Français' },
  { value: 'es', label: 'Español' }, { value: 'it', label: 'Italiano' }, { value: 'nl', label: 'Nederlands' },
];

export function CorePage() {
  // `allow` is saved by the permissions card on its own, so the draft leaves it as the file has it
  const core = useSectionDraft('core', ['allow']);
  const provider = core.field<'local' | 'claude'>(['provider']);
  const fallback = core.field<'claude' | 'none'>(['fallback']);
  const language = core.field<string>(['language']);
  const fallbackModel = core.field<string>(['fallbackModel']);
  const think = core.field<boolean>(['think']);
  const languages = [...LANGUAGES];
  if (language.value && !languages.some((l) => l.value === language.value)) languages.push({ value: language.value, label: language.value });

  return (
    <Page title="Atlas" intro="The assistant that runs on your computer and answers you in AtlasOS. The models themselves are set up under Models.">
      <Card title="Where Atlas runs" anchor="core.runs">
        <Field label="Atlas runs on" field={provider as FieldState<unknown>}>
          <Choice value={provider.value} onChange={provider.change} options={[
            { value: 'local', label: 'Local model', help: 'Works offline and costs no subscription limit.' },
            { value: 'claude', label: 'Claude', help: 'Stronger, but uses your Claude limit.' },
          ]} />
        </Field>
        <Field label="When the local model is busy or off" field={fallback as FieldState<unknown>}>
          <Choice value={fallback.value} onChange={fallback.change} options={[
            { value: 'claude', label: 'Use Claude', help: 'For example while ComfyUI holds the GPU.' },
            { value: 'none', label: 'Wait', help: 'Atlas answers again once the local model is back.' },
          ]} />
        </Field>
        <Field label="Claude model for Atlas" field={fallbackModel as FieldState<unknown>}
          help="The Claude model Atlas uses when it runs on Claude, for example while the local model is down. Empty means Haiku. To have no fallback at all, choose Wait above.">
          <TextInput value={fallbackModel.value ?? ''} onChange={fallbackModel.change} mono list="atlas-core-claude-models" placeholder="haiku" />
          <datalist id="atlas-core-claude-models">
            {CLAUDE_MODELS.filter((m) => m.value).map((m) => <option key={m.value} value={m.value} />)}
          </datalist>
        </Field>
      </Card>

      <Card title="How Atlas answers" anchor="core.answers">
        <Field label="Language" field={language as FieldState<unknown>} help="The language Atlas answers in.">
          <Select value={language.value} onChange={language.change} options={languages} />
        </Field>
        <Field label="Reasoning" field={think as FieldState<unknown>}>
          <Switch checked={think.value === true} onChange={think.change} label="Atlas shows its reasoning"
            help="Atlas thinks before it answers and you can read what it thought. The local model answers noticeably slower with it." />
        </Field>
      </Card>

      <SaveBar dirty={core.dirty} saving={core.saving} onSave={() => void core.save()} onDiscard={core.discard} />

      <WebCard />
      <CoreAbilities />
      <CorePermissions />
    </Page>
  );
}

function WebCard() {
  const web = useSectionDraft('web');
  const enabled = web.field<boolean>(['enabled']);
  const engine = web.field<'duckduckgo' | 'searxng'>(['engine']);
  const address = web.field<string>(['searxngUrl']);
  const test = useAction<{ ok?: boolean; hits?: number; seconds?: number; reason?: string }>('web.test');
  const on = enabled.value !== false;
  return (
    <Card title="Web search" anchor="core.web" right={on && !web.dirty && <ActionButton run={test} label="Test" small busyLabel="Searching…" />}>
      <Switch checked={on} onChange={enabled.change} label="Atlas and chats may use the internet"
        help="They search and read public pages when a question needs it; each chat has a switch of its own in its model menu. The search words go to the search engine. Your home network cannot be reached this way." />
      {on && (
        <Field label="Search with" field={engine as FieldState<unknown>}>
          <Choice value={engine.value} onChange={engine.change} options={[
            { value: 'duckduckgo', label: 'DuckDuckGo', help: 'No account needed. Many searches in a row can be refused for a while.' },
            { value: 'searxng', label: 'Your own SearXNG', help: 'A search server you run yourself.' },
          ]} />
        </Field>
      )}
      {on && engine.value === 'searxng' && (
        <Field label="Address of SearXNG" field={address as FieldState<unknown>} help="It has to allow JSON answers (search.formats in its settings.yml).">
          <TextInput value={address.value ?? ''} onChange={address.change} mono placeholder="http://192.168.1.10:8888" />
        </Field>
      )}
      {(test.result || test.error) && (
        <Outcome ok={test.error ? false : test.result?.ok}>
          {test.error ?? (test.result?.ok ? `Works: ${test.result.hits} results in ${test.result.seconds?.toFixed(1)} s.` : test.result?.reason ?? 'The search did not work.')}
        </Outcome>
      )}
      <SaveBar dirty={web.dirty} saving={web.saving} onSave={() => void web.save()} onDiscard={web.discard} />
    </Card>
  );
}
