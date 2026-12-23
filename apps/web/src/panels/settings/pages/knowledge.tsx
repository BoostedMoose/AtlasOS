// Knowledge: offline archives (Kiwix .zim) Atlas can look things up in without the internet.
import { useEffect, useState } from 'react';
import { saveSection, slugFor, useAction, useSaving, useSectionDraft, useSettings } from '../model.ts';
import type { FieldState, SourceCfg } from '../model.ts';
import { useNav } from '../nav.ts';
import { FolderIcon, FolderPicker } from '../picker.tsx';
import {
  ActionButton, Button, Card, ConfirmButton, Editor, Field, ItemRow, Note, NumberInput, Outcome, Page, SaveBar, SaveText, Switch, Tag, TextInput, Unavailable,
} from '../ui.tsx';

type SourceState = { id: string; name: string; path: string; sizeGb?: number; running?: boolean; enabled?: boolean; problem?: string; books?: { title: string; articles?: number }[] };
type Status = { ok?: boolean; sources?: SourceState[]; reason?: string; tool?: { found?: boolean; path?: string }; installing?: boolean };
type Found = { path: string; name?: string; title?: string; sizeGb?: number; added?: boolean; suggestion?: { id?: string; name?: string } };

const nameFromFile = (path: string) => {
  const file = path.replace(/[\\/]+$/, '').split(/[\\/]/).pop() ?? path;
  return file.replace(/\.zim$/i, '').replace(/_\d{4}-\d{2}$/, '').replace(/[_-]+/g, ' ').replace(/^\w/, (c) => c.toUpperCase());
};

const asFound = (r: unknown): Found[] => {
  const list = Array.isArray(r) ? r : Array.isArray((r as { files?: unknown })?.files) ? (r as { files: unknown[] }).files : [];
  return list.map((x) => (typeof x === 'string' ? { path: x } : (x as Found)));
};
const noteOf = (r: unknown) => (r && typeof r === 'object' && !Array.isArray(r) ? (r as { note?: string }).note : undefined);
const articles = (s?: SourceState) => s?.books?.reduce((n, b) => n + (b.articles ?? 0), 0) ?? 0;

export function KnowledgePage() {
  const data = useSettings((s) => s.data);
  const intent = useNav((s) => s.intent);
  const done = useNav((s) => s.done);
  const status = useAction<Status>('knowledge.status', true);
  const detect = useAction<unknown>('knowledge.detect');
  const install = useAction<{ ok?: boolean; reason?: string }>('knowledge.install');
  const tool = useSectionDraft('knowledge', ['sources']);
  const saving = useSaving();
  const [editing, setEditing] = useState<string | null>(null);

  useEffect(() => {
    if (intent === 'detect' && detect.available) { void detect.run(); done(); }
  }, [intent, detect.available]);

  if (!data) return <Page title="Knowledge"><Note>Loading…</Note></Page>;
  const sources = data.value.knowledge.sources;
  const fileKnowledge = (data.file.knowledge ?? {}) as Record<string, unknown>;
  const write = (list: SourceCfg[], what: string) => saving.run(async () => {
    const r = await saveSection('knowledge', { ...(useSettings.getState().data?.file.knowledge as object ?? fileKnowledge), sources: list });
    void status.run();
    return r;
  }, what);
  const add = (path: string, name?: string) => write([...sources, {
    id: slugFor(name || nameFromFile(path), sources.map((s) => s.id)), name: name || nameFromFile(path), path, enabled: true,
  }], `${name || nameFromFile(path)} added`);
  const found = detect.result === undefined ? undefined
    : asFound(detect.result).filter((f) => !f.added && !sources.some((s) => s.path.toLowerCase() === f.path.toLowerCase()));
  const stateOf = (s: SourceCfg) => status.result?.sources?.find((x) => x.id === s.id || x.path === s.path);
  const port = tool.field<number>(['port']);

  return (
    <Page
      title="Knowledge"
      intro="Offline archives Atlas can look things up in, such as all of Wikipedia. They come as Kiwix .zim files."
      right={editing !== 'new' && <Button kind="pri" onClick={() => setEditing('new')}>Add archive</Button>}
    >
      <Card title="Status" anchor="knowledge.status" right={<ActionButton run={status} label="Check" small />}>
        {!status.available && <p className="m-0 text-[13px] text-muted">The knowledge module is not on this server yet; archives you add here are used once it is.</p>}
        {(status.result || status.error) && (
          <Outcome ok={status.error ? false : status.result?.ok}>
            {status.error ?? (status.result?.ok
              ? `Ready. ${status.result.sources?.length ?? 0} ${status.result.sources?.length === 1 ? 'archive is' : 'archives are'} served.`
              : status.result?.reason ?? 'Not ready.')}
          </Outcome>
        )}
        {status.result?.tool && !status.result.tool.found && !install.result && (install.available ? (
          <div className="flex flex-wrap items-center gap-2">
            <ActionButton run={install} label="Install the Kiwix server tool" kind="pri" busyLabel="Installing…" onDone={() => void status.run()} />
            <span className="text-[12px] text-muted">Downloads kiwix-serve into the AtlasOS folder; nothing is installed system-wide.</span>
          </div>
        ) : <Unavailable text="Installing the Kiwix server tool is not available on this server yet." />)}
        {install.error && <Note level="bad">{install.error}</Note>}
        {install.result && <Outcome ok={install.result.ok !== false}>{install.result.ok !== false ? 'The Kiwix server tool is installed.' : install.result.reason}</Outcome>}
        {status.result?.tool?.found && <p className="m-0 text-[12px] text-muted">Kiwix server tool: <span className="font-mono break-all text-text-2">{status.result.tool.path}</span></p>}
      </Card>

      {editing === 'new' && (
        <SourceEditor sources={sources} saving={saving} onCancel={() => setEditing(null)}
          onSave={async (s) => { if (await add(s.path, s.name)) setEditing(null); }} />
      )}

      <Card title="Archives" anchor="knowledge.list">
        {!sources.length && <p className="m-0 text-[13px] text-muted">None yet. Download one, or let Detect look for .zim files on this machine.</p>}
        <div><Button small kind={sources.length ? 'default' : 'pri'} onClick={() => useNav.getState().go('resources', null, 'resources.archives')}>Download an archive</Button></div>
        <div className="flex flex-col gap-1.5">
          {sources.map((s) => editing === s.id ? (
            <SourceEditor key={s.id} initial={s} sources={sources} saving={saving} onCancel={() => setEditing(null)}
              onSave={async (next) => { if (await write(sources.map((x) => (x.id === s.id ? next : x)), `${next.name} saved`)) setEditing(null); }}
              onRemove={async () => { if (await write(sources.filter((x) => x.id !== s.id), `${s.name} removed`)) setEditing(null); }} />
          ) : (
            <div key={s.id} className="flex flex-col gap-1">
            <ItemRow
              icon={<FolderIcon tone="file" />}
              title={s.name}
              sub={s.path}
              onClick={() => setEditing(s.id)}
              tags={(() => {
                const st = stateOf(s);
                return (
                  <>
                    {!s.enabled ? <Tag>off</Tag> : st ? <Tag tone={st.running ? 'ok' : st.problem ? 'bad' : 'plain'}>{st.running ? 'ready' : st.problem ? 'problem' : 'not ready'}</Tag> : null}
                    {st?.sizeGb ? <span className="font-mono text-[11px] text-muted">{st.sizeGb.toFixed(1)} GB</span> : null}
                    {articles(st) > 0 && <span className="font-mono text-[11px] text-muted">{articles(st).toLocaleString('en')} articles</span>}
                  </>
                );
              })()}
            >
              <Switch checked={s.enabled} aria={`${s.name} on`} onChange={(v) => void write(sources.map((x) => (x.id === s.id ? { ...x, enabled: v } : x)), `${s.name} ${v ? 'on' : 'off'}`)} />
            </ItemRow>
            {s.enabled && stateOf(s)?.problem && <p className="m-0 pl-3 text-[12px] text-warn">{stateOf(s)?.problem}</p>}
            </div>
          ))}
        </div>
        {editing === null && <SaveText saving={saving} />}
      </Card>

      <Card title="Detect" anchor="knowledge.detect" right={<ActionButton run={detect} label={found ? 'Detect again' : 'Detect'} small busyLabel="Looking…" />}>
        <p className="m-0 text-[13px] text-muted">Looks for .zim files in your places and on your drives.</p>
        {detect.error && <Note level="bad">{detect.error}</Note>}
        {found && !found.length && <p className="m-0 text-[13px] text-text-2">No new archives found.</p>}
        {noteOf(detect.result) && <Note level="warn">{noteOf(detect.result)}</Note>}
        {found && found.length > 0 && (
          <div className="flex flex-col gap-1.5">
            {found.map((f) => (
              <ItemRow key={f.path} icon={<FolderIcon tone="file" />} title={f.title ?? f.name ?? nameFromFile(f.path)} sub={f.path}
                tags={f.sizeGb !== undefined ? <span className="font-mono text-[11px] text-muted">{f.sizeGb.toFixed(1)} GB</span> : undefined}>
                <Button small busy={saving.state === 'busy'} onClick={() => void add(f.path, f.suggestion?.name ?? f.title ?? f.name)}>Add</Button>
              </ItemRow>
            ))}
          </div>
        )}
      </Card>

      <Card title="Kiwix server tool" anchor="knowledge.tool">
        <p className="m-0 text-[13px] text-muted">AtlasOS brings its own copy of kiwix-serve, which reads the archives, and downloads it when it is missing.</p>
        <Field label="Port" field={port as FieldState<unknown>} help="Where kiwix-serve listens on this machine; only AtlasOS talks to it.">
          <NumberInput value={port.value} onChange={port.change} min={1} max={65535} />
        </Field>
        <SaveBar dirty={tool.dirty} saving={tool.saving} onSave={() => void tool.save()} onDiscard={tool.discard} />
      </Card>
    </Page>
  );
}

function SourceEditor({ initial, sources, onSave, onCancel, onRemove, saving }: {
  initial?: SourceCfg; sources: SourceCfg[]; onSave: (s: SourceCfg) => void; onCancel: () => void; onRemove?: () => void;
  saving: ReturnType<typeof useSaving>;
}) {
  const [path, setPath] = useState(initial?.path ?? '');
  const [name, setName] = useState(initial?.name ?? '');
  const [named, setNamed] = useState(!!initial);
  const twin = sources.find((s) => s.id !== initial?.id && s.path.toLowerCase() === path.trim().toLowerCase());
  return (
    <Editor
      title={initial ? `Edit ${initial.name}` : 'Add an archive'}
      footer={(
        <>
          <Button kind="pri" disabled={!path.trim() || !name.trim() || !!twin} busy={saving.state === 'busy'}
            onClick={() => onSave({ id: initial?.id ?? '', name: name.trim(), path: path.trim(), enabled: initial?.enabled ?? true })}>
            {initial ? 'Save archive' : 'Add archive'}
          </Button>
          <Button kind="ghost" onClick={onCancel}>Cancel</Button>
          <SaveText saving={saving} />
          {onRemove && <span className="ml-auto"><ConfirmButton label="Remove" confirm="Remove from AtlasOS? The file stays on disk." onConfirm={onRemove} busy={saving.state === 'busy'} /></span>}
        </>
      )}
    >
      <Field label="Archive" help="A .zim file, or a folder: every .zim file in it is served.">
        <FolderPicker value={path} files=".zim" autoOpen={!initial} placeholder="Choose a .zim file or folder, or paste its path"
          onChange={(p) => { setPath(p); if (!named) setName(nameFromFile(p)); }} />
      </Field>
      {twin && <Note level="warn">This archive is already added as “{twin.name}”.</Note>}
      <Field label="Name" help="How Atlas and the map call it.">
        <TextInput value={name} onChange={(v) => { setName(v); setNamed(true); }} placeholder="e.g. Wikipedia (English)" />
      </Field>
    </Editor>
  );
}
