// Atlas permissions (two cards on the Atlas page): how far Atlas may use its own abilities, and which owner-only
// actions it is handed. Saves at once.
import { useMemo, useState } from 'react';
import { HANDOVER_WARN } from '@atlas/protocol';
import { useAtlas } from '../../../state.ts';
import { Chevron } from '../../../ui/index.tsx';
import { GROUPS, groupLevel, groupOf, levelOf, withLevel } from '../abilities.ts';
import type { Allow, OwnLevel } from '../abilities.ts';
import { saveSection, useSaving, useSettings } from '../model.ts';
import type { Obj } from '../model.ts';
import { Button, Card, cx, Note, SaveText, Select, Tag, TextInput } from '../ui.tsx';

type Level = 'none' | 'ask' | 'yes' | 'no';

const pill = (on: boolean) => cx(
  'h-7 cursor-pointer rounded-lg border px-2.5 text-[11.5px] font-semibold disabled:cursor-default disabled:opacity-60 pointer-coarse:h-10',
  on ? 'border-teal/50 bg-teal-soft text-text' : 'border-line text-text-2 hover:border-line-2 hover:text-text',
);

/** The server never lets these go beyond "ask". */
const ASK_ONLY = (name: string) => name === 'config.set' || name === 'app.add' || name === 'harness.set' || name.startsWith('access.');

const OPTIONS: { value: Level; label: string }[] = [
  { value: 'none', label: 'Owner only' },
  { value: 'ask', label: 'Atlas asks first' },
  { value: 'yes', label: 'Atlas may do it' },
];
/** what Atlas can bring to the owner for one time: without an entry it does, "no" ends that */
const ONCE_OPTIONS: { value: Level; label: string }[] = [
  { value: 'no', label: 'Owner only' },
  { value: 'none', label: 'Ask each time' },
  { value: 'yes', label: 'Atlas may do it' },
];

const allowOf = (core: unknown): Allow => {
  const a = (core as Obj | undefined)?.allow;
  return a && typeof a === 'object' && !Array.isArray(a) ? (a as Allow) : {};
};

/** Change core.allow; read as it is now ("Always allow" on a request writes it too), so every other key stays as it is. */
async function changeAllow(change: (now: Allow) => Allow) {
  await useSettings.getState().load();
  const file = useSettings.getState().data?.file.core as Obj | undefined;
  const core = { ...(file ?? {}) };
  const next = change(allowOf(file));
  if (Object.keys(next).length) core.allow = next; else delete core.allow;
  return saveSection('core', core);
}
const saveAllow = (name: string, level: OwnLevel | undefined) => changeAllow((now) => {
  const next = { ...now };
  if (level) next[name] = level; else delete next[name];
  return next;
});

const OWN: { value: OwnLevel; label: string }[] = [
  { value: 'yes', label: 'Always allow' }, { value: 'ask', label: 'Ask first' }, { value: 'no', label: 'Off' },
];

/** What is open to Atlas anyway, in a few groups: always allowed, asked for, or switched off. */
export function CoreAbilities() {
  const actions = useAtlas((s) => s.actions);
  const data = useSettings((s) => s.data);
  const saving = useSaving();
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState<string[]>([]);
  const allow = allowOf(data?.file.core);
  const groups = useMemo(() => {
    const own = actions.filter((a) => a.audience === 'core' && !a.description.includes('(owner only)'))
      .sort((a, b) => Number(!!b.asks) - Number(!!a.asks) || a.name.localeCompare(b.name));
    return GROUPS.map((g) => ({ ...g, list: own.filter((a) => groupOf(a.name) === g) })).filter((g) => g.list.length);
  }, [actions]);
  const q = query.trim().toLowerCase();
  const found = q ? groups.map((g) => ({ ...g, list: g.list.filter((a) => `${a.name} ${a.description}`.toLowerCase().includes(q)) })).filter((g) => g.list.length) : groups;
  const busy = saving.state === 'busy';
  return (
    <Card title="When Atlas asks first" anchor="core.asks" right={<SaveText saving={saving} />}>
      <p className="m-0 text-[12.5px] leading-snug text-muted">
        “Ask first”: Atlas looks things up on its own and asks before it sets something going. “Always allow” on a request is saved here too.
        Once Atlas has read web pages in a conversation, it asks again before it sets something going, because a page could have told it to.
      </p>
      <TextInput value={query} onChange={setQuery} placeholder="Search what Atlas can do" aria-label="Search what Atlas can do" />
      {q && !found.length && <Note>Nothing matches “{query}”.</Note>}
      <div className="flex flex-col gap-1.5">
        {found.map((g) => {
          const whole = groups.find((x) => x.id === g.id)!.list;
          const level = groupLevel(whole, allow);
          const shown = !!q || open.includes(g.id);
          const levels = whole.some((a) => a.asks) ? OWN : OWN.filter((o) => o.value !== 'ask');
          return (
            <div key={g.id} className="rounded-[10px] border border-line bg-ground">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-2 px-3 py-2">
                <button type="button" aria-expanded={shown} disabled={!!q} onClick={() => setOpen(shown ? open.filter((x) => x !== g.id) : [...open, g.id])}
                  className="flex min-w-[200px] flex-1 cursor-pointer items-center gap-2.5 text-left disabled:cursor-default">
                  <Chevron dir={shown ? 'down' : 'right'} />
                  <span className="min-w-0">
                    <span className="block text-[13px] font-semibold text-text">{g.title}</span>
                    <span className="block text-[12px] leading-snug text-muted">{g.hint}</span>
                  </span>
                </button>
                <div role="radiogroup" aria-label={`${g.title}: how far`} className="flex flex-wrap items-center gap-1.5">
                  {!level && <Tag>Mixed</Tag>}
                  {levels.map((o) => (
                    <button key={o.value} type="button" role="radio" aria-checked={level === o.value} disabled={busy}
                      onClick={() => { if (level !== o.value) void saving.run(() => changeAllow((now) => withLevel(whole, o.value, now))); }}
                      className={pill(level === o.value)}>{o.label}</button>
                  ))}
                </div>
              </div>
              {shown && (
                <div className="flex flex-col border-t border-line">
                  {g.list.map((a) => (
                    <div key={a.name} className="grid grid-cols-1 items-center gap-x-3 gap-y-1.5 px-3 py-1.5 @md:grid-cols-[minmax(0,1fr)_150px]">
                      <span className="min-w-0">
                        <span className="block font-mono text-[12px] font-semibold text-text">{a.name}</span>
                        <span className="line-clamp-2 text-[12px] leading-snug text-muted">{a.description}</span>
                      </span>
                      <Select<OwnLevel> value={levelOf(a, allow)} disabled={busy} aria={`${a.name}: how far`} options={OWN}
                        onChange={(v) => void saving.run(() => changeAllow((now) => withLevel([a], v, now, true)))} />
                    </div>
                  ))}
                </div>
              )}
            </div>
          );
        })}
      </div>
      {allow['agent.dispatch'] === 'yes' && <Note level="warn">Atlas starts agents without asking. Whether they then ask you for each step or work as an Autonomous Loop is set under Rules → Autonomous Loop.</Note>}
    </Card>
  );
}

export function CorePermissions() {
  const actions = useAtlas((s) => s.actions);
  const data = useSettings((s) => s.data);
  const saving = useSaving();
  const [query, setQuery] = useState('');
  const [pending, setPending] = useState<string | null>(null);
  const [all, setAll] = useState(false);

  const allow = useMemo(() => allowOf(data?.file.core), [data]);

  const owner = useMemo(() => actions.filter((a) => a.audience === 'owner' && a.handover !== false && !a.name.includes(':')).sort((a, b) => a.name.localeCompare(b.name)), [actions]);
  // an entry "ask" means the same as none where Atlas asks each time anyway
  const handed = owner.filter((a) => allow[a.name] === 'yes' || (allow[a.name] === 'ask' && !a.once) || (allow[a.name] === 'no' && a.once));
  const unknown = Object.keys(allow).filter((k) => !actions.some((a) => a.name === k));

  const q = query.trim().toLowerCase();
  // the full list is long: unasked, only what is handed to Atlas shows
  const shown = q ? owner.filter((a) => a.name.toLowerCase().includes(q) || a.description.toLowerCase().includes(q) || a.module.toLowerCase().includes(q))
    : all ? owner : handed;
  const groups = useMemo(() => {
    const m = new Map<string, typeof owner>();
    for (const a of shown) m.set(a.module, [...(m.get(a.module) ?? []), a]);
    return [...m.entries()].sort(([x], [y]) => x.localeCompare(y));
  }, [shown]);

  const set = async (name: string, level: Level) => {
    setPending(null);
    await saving.run(() => saveAllow(name, level === 'none' ? undefined : level));
  };

  const choose = (name: string, level: Level) => {
    if (level === 'yes' && HANDOVER_WARN[name]) setPending(name);
    else void set(name, level);
  };

  return (
    <Card title="What you hand over to Atlas" anchor="core.permissions" right={<SaveText saving={saving} />}>
      <p className="m-0 text-[12.5px] leading-snug text-muted">
        Some actions belong to you alone, like deleting files or changing settings. When you ask Atlas for one, it shows you “Allow once” and “Decline”.
        Here you can let it do single ones without asking, or keep them to yourself. Atlas can be talked into using it by text it reads, such as files or agent reports, so hand over as little as you can. Changes here apply at once.
      </p>
      <span className="text-[13px] font-semibold text-text">
        {handed.length === 0 ? 'Atlas asks you each time.' : `You changed ${handed.length} of ${owner.length} actions.`}
      </span>
      {unknown.length > 0 && <Note level="warn">The settings file also lists {unknown.join(', ')}, which this server does not have. {unknown.length === 1 ? 'It is' : 'They are'} kept as they are.</Note>}
      <TextInput value={query} onChange={setQuery} placeholder="Search actions by name, description or module" aria-label="Search actions" />

      {owner.length === 0 && <Note>The list of actions has not arrived yet.</Note>}
      {owner.length > 0 && q && groups.length === 0 && <Note>No action matches “{query}”.</Note>}

      {groups.map(([module, list]) => (
        <div key={module} className="flex flex-col gap-2">
          <span className="label">{module}</span>
            {list.map((a) => {
              const given = allow[a.name];
              const level: Level = a.once && given === 'ask' ? 'none' : given === 'no' && !a.once ? 'none' : given ?? 'none';
              const askOnly = ASK_ONLY(a.name);
              const shownLevel: Level = askOnly && level === 'yes' ? (a.once ? 'none' : 'ask') : level;
              const options = (a.once ? ONCE_OPTIONS : OPTIONS).filter((o) => !askOnly || o.value !== 'yes');
              return (
                <div key={a.name} className="flex flex-col gap-1.5 rounded-[10px] border border-line bg-ground px-3 py-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-[12.5px] font-semibold text-text">{a.name}</span>
                    {shownLevel !== 'none' && <Tag tone={shownLevel === 'yes' ? 'warn' : 'teal'}>{shownLevel === 'yes' ? 'Atlas may do it' : shownLevel === 'no' ? 'Owner only' : 'Atlas asks first'}</Tag>}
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
                          className={pill(on)}
                        >{o.label}</button>
                      );
                    })}
                  </div>
                  {askOnly && (
                    <div className="text-[11.5px] leading-snug text-muted">
                      This one can change AtlasOS’s own settings, rules or sign-in, so Atlas always asks you first, even if the file says otherwise.
                    </div>
                  )}
                  {pending === a.name && (
                    <div className="flex flex-wrap items-center gap-2 rounded-lg border border-warn/45 px-2.5 py-2">
                      <span className="min-w-0 flex-1 text-[12.5px] leading-snug text-text-2">{HANDOVER_WARN[a.name]} Allow this?</span>
                      <Button kind="danger" small onClick={() => void set(a.name, 'yes')}>Yes, Atlas may do it</Button>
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
          <Button kind="ghost" aria-expanded={all} onClick={() => setAll(!all)}>{all ? 'Show only what you changed' : `Show all ${owner.length} actions`}</Button>
        </div>
      )}
    </Card>
  );
}
