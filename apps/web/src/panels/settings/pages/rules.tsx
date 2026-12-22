// Rules: the harness. The charter every agent reads, the policy the server enforces, and zones per project.
import { useEffect, useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import { act, useAtlas } from '../../../state.ts';
import { NONE, stable, useAction, useHas, useSaving, useSettings } from '../model.ts';
import type { Zone } from '../model.ts';
import { Button, Card, Field, Link, Note, Page, SaveText, Select, Tag, TextArea, Unavailable } from '../ui.tsx';
import { ZONES, zoneName } from '../words.ts';

type Policy = Record<string, unknown>;
type Harness = { charter?: string; policy?: Policy };

const words = (key: string) => key
  .replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' ')
  .replace(/^\w/, (c) => c.toUpperCase());

/** The policy as a readable outline: names in words, lists as chips, switches as on/off. */
function Readable({ value, depth = 0 }: { value: unknown; depth?: number }): ReactNode {
  if (value === null || value === undefined) return <span className="text-muted">none</span>;
  if (typeof value === 'boolean') return <Tag tone={value ? 'ok' : 'plain'}>{value ? 'yes' : 'no'}</Tag>;
  if (typeof value === 'number') return <span className="font-mono text-[12px] text-text">{value}</span>;
  if (typeof value === 'string') return <span className="text-[12.5px] break-words text-text">{ZONES.some((z) => z.value === value) ? zoneName(value) : value}</span>;
  if (Array.isArray(value)) {
    if (!value.length) return <span className="text-muted">none</span>;
    if (value.every((v) => typeof v !== 'object' || v === null)) {
      return (
        <span className="flex flex-wrap gap-1">
          {value.map((v, i) => <span key={i} className="rounded-full border border-line-2 px-2 py-px font-mono text-[11px] text-text-2">{String(v)}</span>)}
        </span>
      );
    }
    return <div className="flex flex-col gap-1.5">{value.map((v, i) => <div key={i} className="rounded-[10px] border border-line p-2"><Readable value={v} depth={depth + 1} /></div>)}</div>;
  }
  const entries = Object.entries(value as Record<string, unknown>);
  if (!entries.length) return <span className="text-muted">none</span>;
  return (
    <div className={depth ? 'flex flex-col gap-1.5 border-l border-line pl-3' : 'flex flex-col gap-2.5'}>
      {entries.map(([k, v]) => {
        const nested = typeof v === 'object' && v !== null && !(Array.isArray(v) && v.every((x) => typeof x !== 'object'));
        return (
          <div key={k} className={nested ? 'flex flex-col gap-1.5' : 'grid grid-cols-[minmax(110px,40%)_1fr] items-baseline gap-3'}>
            <span className={depth ? 'text-[12px] text-text-2' : 'text-[12.5px] font-semibold text-text-2'}>{words(k)}</span>
            <Readable value={v} depth={depth + 1} />
          </div>
        );
      })}
    </div>
  );
}

export function RulesPage() {
  const get = useAction<Harness>('harness.get', true);
  const canSet = useHas('harness.set');
  const h = get.result;

  return (
    <Page title="Rules" intro="The harness: the rules every agent works under, whoever started it. Only you change them here; Core and agents cannot.">
      {!get.available && <Note>The rules are not available on this server yet.</Note>}
      {get.error && <Note level="bad">{get.error}</Note>}
      {h && <Charter text={h.charter ?? ''} canSet={canSet} onSaved={() => void get.run()} />}
      {h && <PolicyCard policy={h.policy ?? {}} canSet={canSet} onSaved={() => void get.run()} />}
      <ZonesCard policy={h?.policy} canSet={canSet && !!h} onSaved={() => void get.run()} />
    </Page>
  );
}

function Charter({ text, canSet, onSaved }: { text: string; canSet: boolean; onSaved: () => void }) {
  const [draft, setDraft] = useState(text);
  const saving = useSaving();
  useEffect(() => { setDraft(text); }, [text]);
  const dirty = draft !== text;
  return (
    <Card title="Charter" anchor="rules.charter">
      <Field label="What every agent receives at start" help="One short page in plain words. Sessions started in VS Code or a terminal read it too, if the pointers are installed (Start here).">
        <TextArea value={draft} onChange={canSet ? setDraft : undefined} readOnly={!canSet} rows={12} />
      </Field>
      <div className="flex flex-wrap items-center gap-2">
        {canSet ? (
          <>
            <Button kind="pri" disabled={!dirty} busy={saving.state === 'busy'} onClick={() => void saving.run(async () => { await act('harness.set', { charter: draft }); onSaved(); }, 'Charter saved')}>Save charter</Button>
            {dirty && <Button kind="ghost" onClick={() => setDraft(text)}>Discard</Button>}
            <SaveText dirty={dirty} saving={saving} />
          </>
        ) : <Unavailable text="Changing the rules is not available on this server yet." />}
      </div>
    </Card>
  );
}

function PolicyCard({ policy, canSet, onSaved }: { policy: Policy; canSet: boolean; onSaved: () => void }) {
  const [raw, setRaw] = useState<string | null>(null);
  const saving = useSaving();
  const parsed = useMemo(() => {
    if (raw === null) return { ok: true as const };
    try {
      const v = JSON.parse(raw);
      return typeof v === 'object' && v && !Array.isArray(v) ? { ok: true as const, v } : { ok: false as const, why: 'The policy must be one JSON object.' };
    } catch (e) {
      return { ok: false as const, why: (e as Error).message };
    }
  }, [raw]);
  const shown = { ...policy };
  delete shown.zones;
  return (
    <Card title="Policy" anchor="rules.policy" right={canSet && raw === null && <Link onClick={() => setRaw(JSON.stringify(policy, null, 2))}>edit as text</Link>}>
      <p className="m-0 text-[12.5px] leading-snug text-muted">The same rules as the charter, as settings the server enforces. Delete, move, push, publish and system-wide installs always stay your decision.</p>
      {raw === null ? <Readable value={shown} /> : (
        <>
          <TextArea value={raw} onChange={setRaw} mono rows={16} />
          {!parsed.ok && <Note level="bad">This is not valid JSON yet: {parsed.why}</Note>}
          <div className="flex flex-wrap items-center gap-2">
            <Button kind="pri" disabled={!parsed.ok || stable(parsed.v) === stable(policy)} busy={saving.state === 'busy'}
              onClick={async () => { if (parsed.ok && await saving.run(async () => { await act('harness.set', { policy: parsed.v }); onSaved(); }, 'Policy saved')) setRaw(null); }}>
              Save policy
            </Button>
            <Button kind="ghost" onClick={() => setRaw(null)}>Cancel</Button>
            <SaveText saving={saving} />
          </div>
        </>
      )}
      {raw === null && <SaveText saving={saving} />}
    </Card>
  );
}

/** Zone per project: by default the place's zone; an exception is kept in policy.zones under the project's slug. */
function ZonesCard({ policy, canSet, onSaved }: { policy?: Policy; canSet: boolean; onSaved: () => void }) {
  const things = useAtlas((s) => s.things);
  const places = useSettings((s) => s.data?.value.places ?? NONE);
  const saving = useSaving();
  const zones = (policy?.zones && typeof policy.zones === 'object' && !Array.isArray(policy.zones) ? policy.zones : {}) as Record<string, Zone>;

  const groups = useMemo(() => {
    const projects = Object.values(things).filter((t) => t.kind === 'project').sort((a, b) => a.name.localeCompare(b.name));
    const by = new Map<string, typeof projects>();
    for (const p of projects) {
      const key = p.parent ?? '';
      by.set(key, [...(by.get(key) ?? []), p]);
    }
    return [...by.entries()];
  }, [things]);

  const placeOf = (parent: string) => {
    const id = parent.replace(/^place:/, '');
    return places.find((p) => p.id === id || `place:${p.id}` === parent);
  };

  const setZone = (keys: string[], slug: string, zone: Zone | '') => saving.run(async () => {
    const next = { ...zones };
    for (const k of keys) delete next[k];
    if (zone) next[slug] = zone;
    await act('harness.set', { policy: { ...(policy ?? {}), zones: next } });
    onSaved();
  }, 'Zone saved');

  return (
    <Card title="Zones per project" anchor="rules.zones" right={<SaveText saving={saving} />}>
      <p className="m-0 text-[12.5px] leading-snug text-muted">A project follows its place unless you set it apart here, for example a folder of tax papers that agents touch only on request.</p>
      {!groups.length && <p className="m-0 text-[13px] text-muted">No projects found yet. They appear once a place of kind “projects” has been scanned.</p>}
      {groups.map(([parent, projects]) => {
        const place = placeOf(parent);
        return (
          <div key={parent} className="flex flex-col gap-1">
            <div className="flex items-center gap-2 pt-1">
              <span className="text-[12px] font-semibold text-text-2">{place?.name ?? (things[parent]?.name || 'Other')}</span>
              {place && <span className="text-[11.5px] text-muted">place: {zoneName(place.zone)}</span>}
            </div>
            {projects.map((p) => {
              const slug = String(p.attrs.slug ?? p.id.replace(/^project:/, ''));
              const keys = [slug, p.id, String(p.attrs.path ?? '')].filter((k) => k && zones[k] !== undefined);
              const own = keys.length ? zones[keys[0]] : undefined;
              const inherited = place?.zone ?? (p.attrs.zone as Zone | undefined);
              return (
                <div key={p.id} className="grid grid-cols-[minmax(0,1fr)_minmax(150px,46%)] items-center gap-3 rounded-[10px] border border-line bg-ground py-1.5 pr-1.5 pl-3">
                  <span className="min-w-0">
                    <span className="block truncate text-[13px] font-semibold text-text">{p.name}</span>
                    {own && <span className="text-[11.5px] text-teal">set apart from the place</span>}
                  </span>
                  <Select
                    value={own ?? ''}
                    disabled={!canSet || saving.state === 'busy'}
                    onChange={(z) => void setZone(keys, slug, z as Zone | '')}
                    options={[{ value: '', label: `Like the place${inherited ? ` (${zoneName(inherited)})` : ''}` }, ...ZONES.map((z) => ({ value: z.value, label: z.label }))]}
                  />
                </div>
              );
            })}
          </div>
        );
      })}
      {!canSet && groups.length > 0 && <Unavailable text="Changing zones per project is not available on this server yet." />}
    </Card>
  );
}
