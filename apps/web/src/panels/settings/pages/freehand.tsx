// Autonomous Loop, "free" in the code (a card on the Rules page): what an agent may do without asking once the owner let its run go on alone,
// in general and per project. Kept in harness/policy.local.json; every change is saved at once.
import { useMemo, useState } from 'react';
import { FREE_ACTIONS, type FreeCommand, type FreeLevel, type FreeRules } from '@atlas/protocol';
import { act, useAtlas } from '../../../state.ts';
import { useSaving } from '../model.ts';
import { Button, Card, Choice, cx, Field, Note, SaveText, Select, Switch, TextInput, Unavailable } from '../ui.tsx';

export type Policy = Record<string, unknown>;
type Entry = { zone?: string; writeAtlas?: boolean; freeHand?: FreeRules & { offer?: boolean } };
type FreePolicy = FreeRules & { providers?: Record<string, boolean | string[]>; self?: 'copy' | 'folder'; byAtlas?: 'ask' | 'steps' | 'free' };

/** Change the policy as it is on the server now, so that nothing saved elsewhere meanwhile is lost. */
export async function changePolicy(change: (policy: Policy) => void) {
  const { policy } = await act<{ policy: Policy }>('harness.get');
  const next = structuredClone(policy);
  change(next);
  await act('harness.set', { policy: next });
}

/** The entry of one project, under whichever name the file has it; an entry that says nothing is removed. */
export function changeProject(policy: Policy, keys: string[], change: (entry: Entry) => void) {
  const projects = (policy.projects ??= {}) as Record<string, Entry>;
  const key = keys.find((k) => projects[k]) ?? keys[0];
  const entry: Entry = projects[key] ?? {};
  change(entry);
  if (entry.freeHand) {
    const f = entry.freeHand;
    if (f.rules && !Object.keys(f.rules).length) delete f.rules;
    if (f.commands && !f.commands.length) delete f.commands;
    if (f.offer !== false) delete f.offer;
    if (!Object.keys(f).length) delete entry.freeHand;
  }
  if (Object.keys(entry).length) projects[key] = entry; else delete projects[key];
}

export const projectKeys = (t: { id: string; attrs: Record<string, unknown> }) =>
  [String(t.attrs.slug ?? t.id.replace(/^project:/, '')), t.id, String(t.attrs.path ?? '')].filter(Boolean);

const LEVELS: { value: FreeLevel; label: string }[] = [
  { value: 'allow', label: 'Without asking' }, { value: 'ask', label: 'Ask me' }, { value: 'never', label: 'Never' },
];
const levelName = (l: FreeLevel) => LEVELS.find((x) => x.value === l)!.label;

const PROVIDERS = [{ id: 'claude', name: 'Claude' }, { id: 'codex', name: 'Codex' }, { id: 'local', name: 'Local model' }];

export function FreeHandCard({ policy, canSet, onSaved }: { policy: Policy; canSet: boolean; onSaved: () => void }) {
  const things = useAtlas((s) => s.things);
  const saving = useSaving();
  const [where, setWhere] = useState('');
  const free = (policy.freeHand ?? {}) as FreePolicy;
  const entries = (policy.projects ?? {}) as Record<string, Entry>;
  const projects = useMemo(() => Object.values(things).filter((t) => t.kind === 'project').sort((a, b) => a.name.localeCompare(b.name)), [things]);
  const project = projects.find((p) => p.id === where);
  const keys = project ? projectKeys(project) : [];
  const own = project ? entries[keys.find((k) => entries[k]) ?? '']?.freeHand ?? {} : undefined;
  const rules = (own ?? free).rules ?? {};
  const commands = (own ?? free).commands ?? [];
  const off = own?.offer === false;
  const busy = saving.state === 'busy' || !canSet;

  const save = (change: (scope: FreePolicy & { offer?: boolean }) => void) => saving.run(async () => {
    await changePolicy((p) => {
      if (project) changeProject(p, keys, (e) => change((e.freeHand ??= {})));
      else change((p.freeHand ??= {}) as FreePolicy);
    });
    onSaved();
  });
  const setRule = (id: string, level: FreeLevel | '') => save((s) => {
    const next = { ...s.rules };
    if (level) next[id] = level; else delete next[id];
    s.rules = next;
  });
  const setCommands = (next: FreeCommand[]) => save((s) => { s.commands = next; });
  const general = (id: string) => free.rules?.[id] ?? FREE_ACTIONS.find((a) => a.id === id)!.level;

  return (
    <Card title="Autonomous Loop" anchor="rules.freehand" right={<SaveText saving={saving} />}>
      <p className="m-0 text-[12.5px] leading-snug text-muted">
        You can let a single run work as an Autonomous Loop: when Atlas asks to start it, when you start it yourself, or from any of its questions.
        It then works in its project without asking for each step. Here you decide what that covers. It never covers changes outside the project,
        to these rules or to Git’s configuration.
      </p>
      <Field label="Agents Atlas starts">
        <Choice value={free.byAtlas ?? 'ask'} onChange={(v) => { if (!busy) void saving.run(async () => { await changePolicy((p) => { ((p.freeHand ??= {}) as FreePolicy).byAtlas = v; }); onSaved(); }); }} options={[
          { value: 'ask', label: 'Ask me once per task', help: 'When Atlas starts an agent or hands one a new task, you choose once: Autonomous Loop or a question for each step. After that the agent works in its project without further questions about ordinary work.' },
          { value: 'steps', label: 'Ask me for each step', help: 'You can still choose the Autonomous Loop when Atlas asks to start one, or later from any of its questions.' },
          { value: 'free', label: 'Autonomous Loop', help: 'They work without asking for each step, with the rules below. Where no loop is possible, they ask. Whether Atlas may start agents without asking you is set under Atlas → When Atlas asks first.' },
        ]} />
      </Field>
      <Field label="Applies to">
        <Select value={where} onChange={setWhere}
          options={[{ value: '', label: 'All projects' }, ...projects.map((p) => ({ value: p.id, label: `${p.name}${keysHave(entries, projectKeys(p)) ? ' (own rules)' : ''}` }))]} />
      </Field>
      {project && (
        <Switch checked={!off} disabled={busy} onChange={(on) => void save((s) => { s.offer = on; })} label={`Autonomous Loop possible in ${project.name}`}
          help="Off: agents in this project always ask, or work under a mandate." />
      )}

      {!off && (
        <>
          <div className="flex flex-col gap-1.5">
            {FREE_ACTIONS.map((a) => {
              const level = project ? rules[a.id] ?? '' : general(a.id);
              return (
                <div key={a.id} className="grid grid-cols-1 items-center gap-x-3 gap-y-1.5 rounded-[10px] border border-line bg-ground px-3 py-2 @md:grid-cols-[minmax(0,1fr)_190px]">
                  <span className="min-w-0">
                    <span className="block text-[13px] font-semibold text-text">{a.label}</span>
                    <span className="block text-[12px] leading-snug text-muted">{a.help}</span>
                  </span>
                  <Select<FreeLevel | ''> value={level} disabled={busy} aria={`${a.label}: how far`} onChange={(v) => void setRule(a.id, v)}
                    options={project ? [{ value: '', label: `As in general (${levelName(general(a.id)).toLowerCase()})` }, ...LEVELS] : LEVELS} />
                </div>
              );
            })}
          </div>
          <Commands key={where} list={commands} busy={busy} onChange={setCommands} />
        </>
      )}

      {!project && (
        <>
          <Field label="Who may run as an Autonomous Loop">
            <div className="flex flex-col gap-1.5">
              {PROVIDERS.map((p) => (
                <Provider key={p.id} name={p.name} value={free.providers?.[p.id] ?? false} busy={busy}
                  onChange={(v) => void save((s) => { s.providers = { ...s.providers, [p.id]: v }; })} />
              ))}
            </div>
          </Field>
          <Field label="When the project is AtlasOS itself">
            <Choice value={free.self ?? 'copy'} onChange={(v) => { if (!busy) void save((s) => { s.self = v; }); }} options={[
              { value: 'copy', label: 'Work in a copy', help: 'The running installation is not touched. The result is tested and waits for your yes under Proposals.' },
              { value: 'folder', label: 'Work right in the folder', help: 'Changes apply to the installation you are using; a mistake can stop AtlasOS. For the code that checks these rules it still asks.' },
            ]} />
          </Field>
        </>
      )}
      {!canSet && <Unavailable text="Changing the rules is not available on this server yet." />}
    </Card>
  );
}

const keysHave = (entries: Record<string, Entry>, keys: string[]) => keys.some((k) => entries[k]?.freeHand);

/** Rules for single commands, in front of the kinds above. */
function Commands({ list, busy, onChange }: { list: FreeCommand[]; busy: boolean; onChange: (next: FreeCommand[]) => Promise<boolean> }) {
  const [text, setText] = useState('');
  const [level, setLevel] = useState<FreeLevel>('ask');
  const match = text.trim().replace(/\s+/g, ' ');
  const bad = match === '*' ? 'Name a command; * alone would mean everything.' : undefined;
  const add = async () => {
    if (!match || bad || busy) return;
    if (await onChange([...list.filter((c) => c.match !== match), { match, do: level }])) setText('');
  };
  return (
    <Field label="Exceptions for single commands"
      help={<>These go before the list above. “Ask me” and “Never” hold for everything that begins with the command. “Without asking” holds for exactly this command, or with <span className="font-mono">*</span> at the end for everything that begins with it, such as <span className="font-mono">git push origin dev</span> or <span className="font-mono">npm run *</span>.</>}>
      <div className="flex flex-col gap-1.5">
        {list.map((c) => (
          <div key={c.match} className="flex flex-wrap items-center gap-2 rounded-[10px] border border-line bg-ground py-1.5 pr-1.5 pl-3">
            <span className="min-w-[120px] flex-1 font-mono text-[12.5px] break-all">{c.match}</span>
            <span className="w-[150px]"><Select value={c.do} disabled={busy} aria={`${c.match}: how far`} options={LEVELS} onChange={(v) => void onChange(list.map((x) => (x === c ? { ...x, do: v } : x)))} /></span>
            <Button kind="ghost" small disabled={busy} aria-label={`Remove ${c.match}`} onClick={() => void onChange(list.filter((x) => x !== c))}>Remove</Button>
          </div>
        ))}
        <div className="flex flex-wrap gap-2">
          <span className="min-w-[160px] flex-1"><TextInput value={text} onChange={setText} mono placeholder="git push origin main" aria-label="Command"
            onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void add(); } }} /></span>
          <span className="w-[150px]"><Select value={level} onChange={setLevel} options={LEVELS} aria="How far for the new command" /></span>
          <Button onClick={() => void add()} disabled={!match || !!bad || busy} className="h-9">Add</Button>
        </div>
        {bad && <Note level="warn">{bad}</Note>}
      </div>
    </Field>
  );
}

/** Off, every model, or only models whose name contains one of these words. */
function Provider({ name, value, busy, onChange }: { name: string; value: boolean | string[]; busy: boolean; onChange: (v: boolean | string[]) => void }) {
  const [only, setOnly] = useState<string | null>(null);
  const mode = only !== null || Array.isArray(value) ? 'some' : value ? 'all' : 'none';
  const text = only ?? (Array.isArray(value) ? value.join(', ') : '');
  const list = text.split(',').map((x) => x.trim()).filter(Boolean);
  return (
    <div className="flex flex-col gap-1.5 rounded-[10px] border border-line bg-ground px-3 py-2">
      <div className="grid grid-cols-[minmax(0,1fr)_190px] items-center gap-3">
        <span className="text-[13px] font-semibold text-text">{name}</span>
        <Select value={mode} disabled={busy} aria={`${name}: Autonomous Loop`} onChange={(m) => { if (m === 'some') setOnly(''); else { setOnly(null); onChange(m === 'all'); } }}
          options={[{ value: 'all', label: 'Every model' }, { value: 'some', label: 'Only some models' }, { value: 'none', label: 'Never' }]} />
      </div>
      {mode === 'some' && (
        <div className={cx('flex gap-2')}>
          <TextInput value={text} onChange={setOnly} mono placeholder="opus, sonnet" aria-label={`Models of ${name}`} />
          <Button className="h-9" disabled={busy || only === null || !list.length} onClick={() => { onChange(list); setOnly(null); }}>Save</Button>
        </div>
      )}
    </div>
  );
}
