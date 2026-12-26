// Agents & chats: how the live views behave in this browser.
import { touchOnly, usePrefs } from '../../../prefs.ts';
import { useSectionDraft } from '../model.ts';
import type { FieldState } from '../model.ts';
import { useNav } from '../nav.ts';
import { Card, Field, Link, NumberInput, Page, SaveBar, Select, Switch, Tag } from '../ui.tsx';
import { languagesWith } from '../words.ts';

/** The languages, and where every run pauses: settings of the server. */
function ForAll() {
  const n = useSectionDraft('agents', ['withHooks']);
  const limit = (key: string) => n.field<number>(['limits', key]);
  const after = n.field<boolean>(['continueAfterReset']);
  const files = n.field<string>(['filesLanguage']);
  // the same setting as on the page Atlas; `allow` is not touched here
  const core = useSectionDraft('core', ['allow']);
  const talk = core.field<string>(['language']);
  const field = (key: string, label: string, help: string) => {
    const f = limit(key);
    return <Field label={label} field={f as FieldState<unknown>} help={help}><NumberInput value={f.value} onChange={f.change} min={0} /></Field>;
  };
  return (
    <>
      <Card title="Language · all devices" anchor="agents.language">
        <Field label="Atlas and agents write to you in" field={talk as FieldState<unknown>}
          help="Messages, questions, plans and reports, whatever language a task or a file is in. Agents that are already running keep theirs. The pages and buttons of AtlasOS are English.">
          <Select value={talk.value} onChange={talk.change} options={languagesWith(talk.value)} />
        </Field>
        <Field label="Agents write files in" field={files as FieldState<unknown>}
          help="New files, documentation, code comments and commit messages. Text that is there already stays as it is, and a project's own instructions go first.">
          <Select value={files.value ?? ''} onChange={files.change} options={[{ value: '', label: 'As the project has it' }, ...languagesWith(files.value)]} />
        </Field>
      </Card>
      <Card title="Limits for each run · all devices" anchor="agents.limits">
        <p className="m-0 text-[12.5px] leading-snug text-text-2">A run that reaches one of these pauses, and you are asked whether it goes on. They count from your last message to it, and 0 means no limit. They are far above normal work and meant for a run that goes in circles while nobody looks. A run under a mandate has the budget of the mandate instead.</p>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          {field('steps', 'Steps', 'Each use of a tool, those of subagents too.')}
          {field('minutes', 'Working time in minutes', 'Waiting for you does not count.')}
          {field('costUsd', 'Cost in US dollars', 'Claude: what the work would cost at API prices. A subscription is not charged for it.')}
          {field('tokens', 'Tokens', 'Codex and the local model, which name no cost.')}
        </div>
      </Card>
      <Card title="Subscription limit · all devices" anchor="agents.reset">
        <Field label="After the reset" field={after as FieldState<unknown>}>
          <Switch checked={after.value === true} onChange={after.change} label="Go on by itself after the reset"
            help="A run that the limit of your Claude or Codex subscription stopped goes on as soon as that limit has reset. Off: you are told then and decide." />
        </Field>
      </Card>
      <SaveBar dirty={n.dirty || core.dirty} saving={core.dirty ? core.saving : n.saving} onSave={() => void (async () => { if (core.dirty) await core.save(); if (n.dirty) await n.save(); })()} onDiscard={() => { n.discard(); core.discard(); }} />
    </>
  );
}

export function AgentsPage() {
  const follow = usePrefs((s) => s.followNewAgents);
  const reasoning = usePrefs((s) => s.reasoningOpen);
  const chosen = usePrefs((s) => s.enterSends);
  const byDevice = chosen === null;
  const enter = chosen ?? !touchOnly();
  const setPref = usePrefs((s) => s.setPref);
  const go = useNav((s) => s.go);
  return (
    <Page title="Agents & chats" intro="How agents and chats show up while they work, which language they use, and where a run pauses.">
      <Card title="On this device" anchor="agents.device" right={<Tag>this browser only</Tag>}>
        <Switch checked={follow} onChange={(v) => setPref('followNewAgents', v)} label="Follow new agents"
          help="Open the live view of an agent as soon as it starts." />
        <Switch checked={reasoning} onChange={(v) => setPref('reasoningOpen', v)} label="Show reasoning unfolded"
          help="Off: what a model thought before answering is one line; a click on it shows the rest." />
        <Switch checked={enter} onChange={(v) => setPref('enterSends', v)} label="Enter sends"
          help={<>Off: Enter starts a new line and the arrow button sends. Ctrl+Enter always sends. {byDevice ? `Not set: ${touchOnly() ? 'off on a touch screen like this one' : 'on with a keyboard like this one'}.` : <Link onClick={() => setPref('enterSends', null)}>Decide by device</Link>}</>} />
        <p className="m-0 text-[12px] leading-snug text-muted">These apply at once. Your phone and your other browsers keep their own choice.</p>
      </Card>

      <ForAll />

      <Card title="Set elsewhere">
        <Elsewhere to="Models" onClick={() => go('models')}>Which model an agent uses when the task names none.</Elsewhere>
        <Elsewhere to="Rules" onClick={() => go('rules')}>What every agent is told, and what it may not do.</Elsewhere>
        <Elsewhere to="Folders" onClick={() => go('places')}>Where agents may work at all.</Elsewhere>
      </Card>
    </Page>
  );
}

function Elsewhere({ to, onClick, children }: { to: string; onClick: () => void; children: string }) {
  return (
    <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
      <span className="min-w-0 flex-1 text-[12.5px] leading-snug text-text-2">{children}</span>
      <Link onClick={onClick}>{to} ›</Link>
    </div>
  );
}
