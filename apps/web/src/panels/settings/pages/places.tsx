// Places: the folders AtlasOS shows. Pick a folder, name it, say what is in it and how far agents may go.
import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { baseName, saveSection, slugFor, useSaving, useSettings } from '../model.ts';
import type { PlaceCfg, Zone } from '../model.ts';
import { useNav } from '../nav.ts';
import { FolderIcon, FolderPicker } from '../picker.tsx';
import { Button, Card, Choice, ConfirmButton, Editor, Field, ItemRow, Note, Origin, Page, SaveText, Select, Switch, Tag, TextInput } from '../ui.tsx';
import { KINDS, ZONES, zoneName } from '../words.ts';

const samePath = (a: string, b: string) => a.replace(/[\\/]+$/, '').toLowerCase() === b.replace(/[\\/]+$/, '').toLowerCase();

export function PlacesPage() {
  const data = useSettings((s) => s.data);
  const intent = useNav((s) => s.intent);
  const done = useNav((s) => s.done);
  const [editing, setEditing] = useState<string | null>(null);
  const [seed, setSeed] = useState<Partial<PlaceCfg> | null>(null);
  const saving = useSaving();

  useEffect(() => {
    if (intent === 'add') { setSeed(null); setEditing('new'); done(); }
  }, [intent, done]);

  if (!data) return <Page title="Folders"><Note>Loading…</Note></Page>;
  const places = data.value.places;
  const fromFile = Array.isArray(data.file.places);
  const suggestions = (data.detected?.places ?? []).filter((d) => !places.some((p) => samePath(p.path, d.path)));
  const machines = data.value.machines;
  const problemsOf = (p: PlaceCfg) => data.problems.filter((x) => x.startsWith(`Place "${p.name}"`));

  const write = (list: PlaceCfg[], what: string) => saving.run(() => saveSection('places', list), what);

  return (
    <Page
      title="Folders"
      intro="The folders AtlasOS shows on the map and indexes, also called places. Agents work only inside them, and only as far as each one allows. Below: the editor and git AtlasOS uses."
      right={editing !== 'new' && <Button kind="pri" onClick={() => { setSeed(null); setEditing('new'); }}>Add folder</Button>}
    >
      {editing === 'new' && (
        <PlaceEditor
          seed={seed ?? undefined}
          places={places}
          machines={machines}
          onCancel={() => setEditing(null)}
          onSave={async (p) => { if (await write([...places, p], `${p.name} added`)) setEditing(null); }}
          saving={saving}
        />
      )}

      <Card title="Your folders" anchor="places.list" right={<Origin field={{ set: fromFile }} />}>
        {!places.length && <p className="m-0 text-[13px] text-muted">No folders yet. Add the one that holds your projects first.</p>}
        <div className="flex flex-col gap-1.5">
          {places.map((p) => editing === p.id ? (
            <PlaceEditor
              key={p.id}
              initial={p}
              places={places}
              machines={machines}
              saving={saving}
              onCancel={() => setEditing(null)}
              onSave={async (next) => { if (await write(places.map((x) => (x.id === p.id ? next : x)), `${next.name} saved`)) setEditing(null); }}
              onRemove={async () => { if (await write(places.filter((x) => x.id !== p.id), `${p.name} removed`)) setEditing(null); }}
            />
          ) : (
            <div key={p.id} className="flex flex-col gap-1">
              <ItemRow
                icon={<FolderIcon />}
                title={p.name}
                sub={p.path}
                onClick={() => setEditing(p.id)}
                tags={(
                  <>
                    <Tag>{p.kind === 'files' ? 'files' : 'projects'}</Tag>
                    <Tag tone={p.zone === 'work' ? 'teal' : p.zone === 'request' ? 'warn' : 'plain'}>{zoneName(p.zone)}</Tag>
                    {p.contentSearch === true && <Tag>searches documents</Tag>}
                    {p.machine && <Tag>{machines.find((m) => m.id === p.machine)?.name ?? p.machine}</Tag>}
                    {problemsOf(p).length > 0 && <Tag tone="bad">missing</Tag>}
                  </>
                )}
              >
                <Button kind="ghost" small onClick={() => setEditing(p.id)}>Edit</Button>
              </ItemRow>
            </div>
          ))}
        </div>
        {editing === null && <SaveText saving={saving} />}
      </Card>

      {suggestions.length > 0 && (
        <Card title="Found on this machine">
          <div className="flex flex-col gap-1.5">
            {suggestions.map((s) => (
              <ItemRow key={s.path} icon={<FolderIcon />} title={s.name} sub={s.path}
                tags={<Tag>{s.kind}</Tag>}
                onClick={() => { setSeed(s); setEditing('new'); }}
              >
                <Button small busy={saving.state === 'busy'} onClick={() => void write([...places, { ...s, id: slugFor(s.name, places.map((p) => p.id)) }], `${s.name} added`)}>Add</Button>
              </ItemRow>
            ))}
          </div>
        </Card>
      )}

      <Programs />
    </Page>
  );
}

function PlaceEditor({ initial, seed, places, machines, onSave, onCancel, onRemove, saving }: {
  initial?: PlaceCfg;
  seed?: Partial<PlaceCfg>;
  places: PlaceCfg[];
  machines: { id: string; name: string }[];
  onSave: (p: PlaceCfg) => void;
  onCancel: () => void;
  onRemove?: () => void;
  saving: ReturnType<typeof useSaving>;
}) {
  const start = initial ?? seed;
  const [path, setPath] = useState(start?.path ?? '');
  const [name, setName] = useState(start?.name ?? '');
  const [named, setNamed] = useState(!!start?.name);
  const [kind, setKind] = useState<PlaceCfg['kind']>(start?.kind ?? 'projects');
  const [zone, setZone] = useState<Zone>(start?.zone ?? 'work');
  const [zoned, setZoned] = useState(!!start?.zone);
  const [machine, setMachine] = useState(start?.machine ?? '');
  const [contentSearch, setContentSearch] = useState(start?.contentSearch === true);

  const others = places.filter((p) => p.id !== initial?.id);
  const twin = path ? others.find((p) => samePath(p.path, path)) : undefined;
  const ready = path.trim() && name.trim() && !twin;

  const pick = (p: string) => {
    setPath(p);
    if (!named) setName(baseName(p));
  };

  return (
    <Editor
      title={initial ? `Edit ${initial.name}` : 'Add a folder'}
      footer={(
        <>
          <Button kind="pri" disabled={!ready} busy={saving.state === 'busy'} onClick={() => onSave({
            id: initial?.id ?? slugFor(name, others.map((p) => p.id)),
            name: name.trim(), path: path.trim(), kind, zone,
            ...(machine ? { machine } : {}),
            ...(contentSearch ? { contentSearch: true } : {}),
          })}>
            {initial ? 'Save folder' : 'Add folder'}
          </Button>
          <Button kind="ghost" onClick={onCancel}>Cancel</Button>
          <SaveText saving={saving} />
          {onRemove && <span className="ml-auto"><ConfirmButton label="Remove" confirm="Remove from AtlasOS? The folder stays on disk." onConfirm={onRemove} busy={saving.state === 'busy'} /></span>}
        </>
      )}
    >
      <Field label="Folder">
        <FolderPicker value={path} onChange={pick} autoOpen={!initial && !seed} />
      </Field>
      {twin && <Note level="warn">This folder is already registered as “{twin.name}”.</Note>}
      <Field label="Name" help="Shown on the map.">
        <TextInput value={name} onChange={(v) => { setName(v); setNamed(true); }} placeholder="e.g. Development" />
      </Field>
      <Field label="What is in it">
        <Choice value={kind} options={KINDS} columns onChange={(k) => { setKind(k); if (!zoned) setZone(k === 'files' ? 'read' : 'work'); }} />
      </Field>
      <Field label="What agents may do here">
        <Choice value={zone} options={ZONES} columns onChange={(z) => { setZone(z); setZoned(true); }} />
      </Field>
      <Switch
        checked={contentSearch}
        onChange={setContentSearch}
        label="Search inside documents"
        help="Reads the text of documents here (text files, PDF and the like) so searches also find words inside them. Off by default."
      />
      {(machines.length > 0 || machine) && (
        <Field label="Machine" help="For a folder of another machine, reached here through a mapped drive or a mount.">
          <Select value={machine} onChange={setMachine} options={[{ value: '', label: 'This machine' }, ...machines.map((m) => ({ value: m.id, label: m.name }))]} />
        </Field>
      )}
    </Editor>
  );
}

/** The programs AtlasOS calls for files and projects (top-level settings: editor, git). */
function Programs() {
  return (
    <Card title="Programs" anchor="places.programs">
      <TopText
        section="editor"
        label="Editor command"
        placeholder='code "{path}"'
        help={<>Opens a file or folder when you choose “Open in editor”. <span className="font-mono">{'{path}'}</span> is replaced by the path.</>}
      />
      <TopText section="git" label="Git" placeholder="git" help="Reads branch, changes and last commit of your projects." />
    </Card>
  );
}

function TopText({ section, label, help, placeholder }: { section: 'editor' | 'git'; label: string; help: ReactNode; placeholder: string }) {
  const data = useSettings((s) => s.data)!;
  const current = String(data.value[section] ?? '');
  const detected = data.detected?.[section];
  const own = typeof data.file[section] === 'string' ? (data.file[section] as string) : undefined;
  const [text, setText] = useState(own ?? current);
  const saving = useSaving();
  useEffect(() => { setText(own ?? current); }, [own, current]);
  const set = own !== undefined && own !== detected;
  const dirty = text !== (own ?? current);
  return (
    <div className="flex flex-col gap-2">
      <Field
        label={label}
        help={help}
        field={{ value: text, set, detected, change: setText, reset: () => void saving.run(() => saveSection(section, detected ?? placeholder), 'Detected value in use') }}
      >
        <TextInput value={text} onChange={setText} mono placeholder={placeholder} />
      </Field>
      {(dirty || saving.state !== 'idle') && (
        <div className="flex flex-wrap items-center gap-2">
          {dirty && <Button kind="pri" busy={saving.state === 'busy'} disabled={!text.trim()} onClick={() => void saving.run(() => saveSection(section, text.trim()))}>Save</Button>}
          {dirty && <Button kind="ghost" onClick={() => setText(own ?? current)}>Discard</Button>}
          <SaveText dirty={dirty} saving={saving} />
        </div>
      )}
    </div>
  );
}
