// Core permissions (a card on the Core page): which owner-only actions Core may be handed. Saves at once.
import { useMemo, useState } from 'react';
import { useAtlas } from '../../../state.ts';
import { saveSection, useSaving, useSettings } from '../model.ts';
import type { Obj } from '../model.ts';
import { Button, Card, cx, Note, SaveText, Tag, TextInput } from '../ui.tsx';

type Level = 'none' | 'ask' | 'yes';

/** Actions where "may do it" is risky enough to ask the owner once more. */
const WARN: Record<string, string> = {
  'attention.resolve': 'Core can then answer agents’ approval requests itself, without asking you.',
  'mandate.grant': 'Core can then give agents standing permissions on its own.',
  'proposal.accept': 'Core can then accept module proposals itself, which installs new code in AtlasOS.',
  'file.delete': 'Core can then delete files without asking you.',
  'hooks.install': 'Core can then install hooks, which run commands on your computer.',
};

/** The server never lets these go beyond "ask". */
const ASK_ONLY = (name: string) => name === 'config.set' || name === 'harness.set' || name.startsWith('access.');

const OPTIONS: { value: Level; label: string }[] = [
  { value: 'none', label: 'Owner only' },
  { value: 'ask', label: 'Core asks first' },
  { value: 'yes', label: 'Core may do it' },
];

function readAllow(): Record<string, 'ask' | 'yes'> {
  const core = useSettings.getState().data?.file.core as Obj | undefined;
  const a = core?.allow;
  return a && typeof a === 'object' && !Array.isArray(a) ? { ...(a as Record<string, 'ask' | 'yes'>) } : {};
}

export function CorePermissions() {
  const actions = useAtlas((s) => s.actions);
  const data = useSettings((s) => s.data);
  const saving = useSaving();
  const [query, setQuery] = useState('');
  const [pending, setPending] = useState<string | null>(null);
  const [all, setAll] = useState(false);

  const allow = useMemo(() => {
    const a = (data?.file.core as Obj | undefined)?.allow;
    return a && typeof a === 'object' && !Array.isArray(a) ? (a as Record<string, 'ask' | 'yes'>) : {};
  }, [data]);

  const owner = useMemo(() => actions.filter((a) => a.audience === 'owner' && a.handover !== false && !a.name.includes(':')).sort((a, b) => a.name.localeCompare(b.name)), [actions]);
  const handed = owner.filter((a) => allow[a.name] === 'ask' || allow[a.name] === 'yes');
  const unknown = Object.keys(allow).filter((k) => !owner.some((a) => a.name === k));

  const q = query.trim().toLowerCase();
  // the full list is long: unasked, only what is handed to Core shows
  const shown = q ? owner.filter((a) => a.name.toLowerCase().includes(q) || a.description.toLowerCase().includes(q) || a.module.toLowerCase().includes(q))
    : all ? owner : handed;
  const groups = useMemo(() => {
    const m = new Map<string, typeof owner>();
    for (const a of shown) m.set(a.module, [...(m.get(a.module) ?? []), a]);
    return [...m.entries()].sort(([x], [y]) => x.localeCompare(y));
  }, [shown]);

  const set = async (name: string, level: Level) => {
    setPending(null);
    // read the core section as it is now, so every other key stays as it is
    const core = { ...((useSettings.getState().data?.file.core as Obj | undefined) ?? {}) };
    const next = readAllow();
    if (level === 'none') delete next[name]; else next[name] = level;
    if (Object.keys(next).length) core.allow = next; else delete core.allow;
    await saving.run(() => saveSection('core', core));
  };

  const choose = (name: string, level: Level) => {
    if (level === 'yes' && WARN[name]) setPending(name);
    else void set(name, level);
  };

  return (
    <Card title="What Core may do" anchor="core.permissions" right={<SaveText saving={saving} />}>
      <p className="m-0 text-[12.5px] leading-snug text-muted">
        Some actions belong to you alone, like answering approvals or deleting files. You can hand single ones to Core. A handed action runs with your rights.
        Core can be talked into using it by text it reads, such as files or agent reports, so hand over as little as you can. Changes here apply at once.
      </p>
      <span className="text-[13px] font-semibold text-text">
        {handed.length === 0 ? 'No actions are handed to Core.' : `${handed.length} of ${owner.length} actions are handed to Core.`}
      </span>
      {unknown.length > 0 && <Note level="warn">The settings file also lists {unknown.join(', ')}, which {unknown.length === 1 ? 'is' : 'are'} not an owner action on this server. {unknown.length === 1 ? 'It is' : 'They are'} kept as they are.</Note>}
      <TextInput value={query} onChange={setQuery} placeholder="Search actions by name, description or module" aria-label="Search actions" />

      {owner.length === 0 && <Note>The list of actions has not arrived yet.</Note>}
      {owner.length > 0 && q && groups.length === 0 && <Note>No action matches “{query}”.</Note>}

      {groups.map(([module, list]) => (
        <div key={module} className="flex flex-col gap-2">
          <span className="label">{module}</span>
            {list.map((a) => {
              const level: Level = allow[a.name] === 'ask' || allow[a.name] === 'yes' ? allow[a.name] : 'none';
              const askOnly = ASK_ONLY(a.name);
              const shownLevel: Level = askOnly && level === 'yes' ? 'ask' : level;
              const options = askOnly ? OPTIONS.filter((o) => o.value !== 'yes') : OPTIONS;
              return (
                <div key={a.name} className="flex flex-col gap-1.5 rounded-[10px] border border-line bg-ground px-3 py-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-[12.5px] font-semibold text-text">{a.name}</span>
                    {shownLevel !== 'none' && <Tag tone={shownLevel === 'yes' ? 'warn' : 'teal'}>{shownLevel === 'yes' ? 'Core may do it' : 'Core asks first'}</Tag>}
                  </div>
                  <div className="text-[12px] leading-snug text-muted">{a.description}</div>
                  <div role="radiogroup" aria-label={`Who may run ${a.name}`} className="flex flex-wrap gap-1.5">
                    {options.map((o) => {
                      const on = o.value === shownLevel;
                      return (
                        <button
                          key={o.value}
                          type="button"
                          role="radio"
                          aria-checked={on}
                          disabled={saving.state === 'busy'}
                          onClick={() => { if (!on) choose(a.name, o.value); }}
                          className={cx(
                            'h-7 cursor-pointer rounded-lg border px-2.5 text-[11.5px] font-semibold disabled:cursor-default disabled:opacity-60 pointer-coarse:h-10',
                            on ? 'border-teal/50 bg-teal-soft text-text' : 'border-line text-text-2 hover:border-line-2 hover:text-text',
                          )}
                        >{o.label}</button>
                      );
                    })}
                  </div>
                  {askOnly && (
                    <div className="text-[11.5px] leading-snug text-muted">
                      This one can change AtlasOS’s own settings, rules or sign-in, so Core always asks you first, even if the file says otherwise.
                    </div>
                  )}
                  {pending === a.name && (
                    <div className="flex flex-wrap items-center gap-2 rounded-lg border border-warn/45 px-2.5 py-2">
                      <span className="min-w-0 flex-1 text-[12.5px] leading-snug text-text-2">{WARN[a.name]} Allow this?</span>
                      <Button kind="danger" small onClick={() => void set(a.name, 'yes')}>Yes, Core may do it</Button>
                      <Button kind="ghost" small onClick={() => setPending(null)}>Cancel</Button>
                    </div>
                  )}
                </div>
              );
            })}
        </div>
      ))}

      {!q && owner.length > 0 && (
        <div>
          <Button kind="ghost" aria-expanded={all} onClick={() => setAll(!all)}>{all ? 'Show only what is handed over' : `Show all ${owner.length} actions`}</Button>
        </div>
      )}
    </Card>
  );
}
