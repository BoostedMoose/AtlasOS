// Resources: the models and archives AtlasOS has, getting more, and the one folder they lie in.
import { useEffect, useState } from 'react';
import type { KeyboardEvent, ReactNode } from 'react';
import { baseName, saveSection, slugFor, useAction, useSaving, useSettings } from '../model.ts';
import type { Run } from '../model.ts';
import { useNav } from '../nav.ts';
import { FolderPicker } from '../picker.tsx';
import { Button, Card, ConfirmButton, Note, Page, SaveText, Select, Spinner, Tag, TextInput, Unavailable } from '../ui.tsx';

interface Model { path: string; name: string; sizeGb: number; vision: boolean; used: boolean }
interface Archive { path: string; name: string; bytes: number; used: boolean }
/** the first one is in effect; AtlasOS's own follows when another was chosen */
interface Folder { path: string; active: boolean; own: boolean; freeBytes: number | null; models: Model[]; archives: Archive[] }
interface Download { id: string; kind: string; title: string; dir: string; state: 'running' | 'paused' | 'failed' | 'done'; reason?: string; bytes: number; got: number; perSec: number }
export interface Resources { folders: Folder[]; downloads: Download[]; standard: { repo: string; variant: string; title: string; about: string; bytes: number; there: boolean } }
interface Repo { repo: string; downloads: number }
interface Variant { id: string; bytes: number; vision: boolean }
interface Offer { file: string; title: string; summary: string; language: string; flavour: string; date: string; articles: number; bytes: number }

export const gb = (bytes: number) => (bytes < 1e8 ? `${Math.max(1, Math.round(bytes / 1e6))} MB` : `${(bytes / 1e9).toFixed(1)} GB`);
const FLAVOUR: Record<string, string> = { maxi: 'with pictures', nopic: 'without pictures', mini: 'introductions only' };
const LANGUAGES = [
  ['deu', 'German'], ['eng', 'English'], ['fra', 'French'], ['spa', 'Spanish'], ['ita', 'Italian'], ['nld', 'Dutch'], ['pol', 'Polish'], ['por', 'Portuguese'], ['tur', 'Turkish'], ['ukr', 'Ukrainian'], ['', 'All languages'],
].map(([value, label]) => ({ value, label }));

const time = (s: number) => (s < 90 ? 'about a minute' : s < 5400 ? `${Math.round(s / 60)} min` : `${(s / 3600).toFixed(1)} h`);

/** The list, asked for again while something is downloaded. */
export function useResources() {
  const list = useAction<Resources>('resources.list', true);
  const busy = list.result?.downloads.some((d) => d.state === 'running');
  useEffect(() => {
    if (!list.available) return;
    const t = setInterval(() => void list.run(), busy ? 2000 : 15_000);
    return () => clearInterval(t);
  }, [busy, list.available, list.run]);
  return list;
}

function Row({ title, sub, tags, children }: { title: ReactNode; sub?: ReactNode; tags?: ReactNode; children?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-[10px] border border-line bg-ground px-3 py-2">
      <span className="min-w-[60%] flex-1">
        <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[13px] font-semibold break-words text-text">{title}{tags}</span>
        {sub && <span className="mt-0.5 block text-[12px] leading-snug break-words text-muted">{sub}</span>}
      </span>
      {children && <span className="ml-auto flex items-center gap-2">{children}</span>}
    </div>
  );
}
const Size = ({ bytes }: { bytes: number }) => <span className="font-mono text-[11px] font-normal text-muted">{gb(bytes)}</span>;

function DownloadRow({ d, refresh }: { d: Download; refresh: () => void }) {
  const pause = useAction('resources.pause');
  const resume = useAction('resources.resume');
  const cancel = useAction('resources.cancel');
  const then = (r: Run<unknown>) => void r.run({ id: d.id }).then(refresh);
  const part = d.bytes ? d.got / d.bytes : 0;
  const error = pause.error ?? resume.error ?? cancel.error;
  const say = d.state === 'done' ? `Done · ${gb(d.bytes)}`
    : [`${gb(d.got)} of ${gb(d.bytes)}`, d.state === 'paused' ? 'paused' : d.state === 'failed' ? 'stopped' : d.got >= d.bytes ? 'checking' : d.perSec ? `${(d.perSec / 1e6).toFixed(0)} MB/s · ${time((d.bytes - d.got) / d.perSec)} left` : 'starting'].join(' · ');
  return (
    <div className="flex flex-col gap-2 rounded-[10px] border border-line bg-ground px-3 py-2.5">
      <div className="flex flex-wrap items-center gap-2">
        <span className="min-w-0 flex-1 text-[13px] font-semibold break-words text-text">{d.title}</span>
        {d.state === 'running' && <Button small busy={pause.busy} onClick={() => then(pause)}>Pause</Button>}
        {(d.state === 'paused' || d.state === 'failed') && <Button small kind="pri" busy={resume.busy} onClick={() => then(resume)}>Go on</Button>}
        {d.state === 'done' ? <Button small kind="ghost" onClick={() => then(cancel)}>Clear</Button>
          : <ConfirmButton label="Cancel" confirm="Remove what is there so far?" busy={cancel.busy} onConfirm={() => then(cancel)} />}
      </div>
      <div className="h-[5px] overflow-hidden rounded-full bg-card-3" role="progressbar" aria-valuenow={Math.round(part * 100)} aria-valuemin={0} aria-valuemax={100} aria-label={d.title}>
        <div className="h-full rounded-full bg-teal-fill transition-[width]" style={{ width: `${part * 100}%` }} />
      </div>
      <span className="font-mono text-[11.5px] text-muted">{say}</span>
      {d.reason && <Note level="warn"><span className="[overflow-wrap:anywhere]">{d.reason}</span></Note>}
      {error && <Note level="bad">{error}</Note>}
    </div>
  );
}

/** Starts downloads and remembers which button was pressed. */
function useDownload(refresh: () => void) {
  const run = useAction<{ id: string }>('resources.download');
  const [at, setAt] = useState<{ key: string; params: Record<string, unknown> }>();
  const start = (key: string, params: Record<string, unknown>) => { setAt({ key, params }); return run.run(params).then(refresh); };
  return {
    error: run.error,
    /** the last one once more */
    again: async () => { if (at) await start(at.key, at.params); },
    button: (key: string, params: Record<string, unknown>, main = false) => (
      <Button small kind={main ? 'pri' : 'default'} busy={run.busy && at?.key === key} disabled={run.busy} onClick={() => void start(key, params)}>Download</Button>
    ),
  };
}
type Get = ReturnType<typeof useDownload>;

export const noSpace = (error?: string) => !!error?.startsWith('Not enough space');

/** The one folder for models and archives; '' is AtlasOS's own. */
const chooseFolder = (path: string, refresh: () => void) => async () => { const p = await saveSection('resources', path ? { folder: path } : {}); refresh(); return p; };

/** A download did not fit: choose a folder on another drive right here, and it goes there. */
function NoSpace({ get, refresh }: { get: Get; refresh: () => void }) {
  const saving = useSaving();
  const [path, setPath] = useState('');
  return (
    <Card title="Not enough space">
      <Note level="warn"><span className="[overflow-wrap:anywhere]">{get.error}</span></Note>
      <p className="m-0 text-[13px] leading-snug text-muted">Choose a folder on another drive. From then on models and archives both go there; what you have already stays where it is and goes on working.</p>
      <FolderPicker value={path} onChange={setPath} placeholder="Choose a folder, or paste its path" />
      <div><Button kind="pri" disabled={!path.trim()} onClick={async () => { if (await saving.run(chooseFolder(path.trim(), refresh))) await get.again(); }}>Use this folder and download</Button></div>
      <SaveText saving={saving} />
    </Card>
  );
}

function SearchBox({ value, onChange, onSearch, busy, placeholder, label }: { value: string; onChange: (v: string) => void; onSearch: () => void; busy: boolean; placeholder: string; label: string }) {
  return (
    <div className="flex gap-2">
      <TextInput value={value} onChange={onChange} placeholder={placeholder} aria-label={label} enterKeyHint="search" onKeyDown={(e: KeyboardEvent) => { if (e.key === 'Enter') onSearch(); }} />
      <Button busy={busy} onClick={onSearch}>Search</Button>
    </div>
  );
}

function ModelSizes({ repo, get }: { repo: string; get: Get }) {
  const sizes = useAction<Variant[]>('resources.search', { kind: 'model', repo });
  if (sizes.error) return <Note level="bad">{sizes.error}</Note>;
  if (!sizes.result) return <span className="px-3 text-[12.5px] text-muted"><Spinner /> Looking up the sizes…</span>;
  return (
    <div className="flex flex-col gap-1.5 pl-3">
      <span className="text-[12px] leading-snug text-muted">The same model, more or less compressed. Larger answers better; graphics and main memory together have to be larger than the file.</span>
      {sizes.result.map((v) => <Row key={v.id} title={v.id} tags={<><Size bytes={v.bytes} />{v.vision && <Tag>pictures</Tag>}</>}>{get.button(`${repo}/${v.id}`, { kind: 'model', repo, variant: v.id })}</Row>)}
    </div>
  );
}

function Models({ r, get, refresh }: { r: Resources; get: Get; refresh: () => void }) {
  const go = useNav((s) => s.go);
  const search = useAction<Repo[]>('resources.search');
  const saving = useSaving();
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState('');
  const models = r.folders.flatMap((f) => f.models);
  const coming = r.downloads.some((d) => d.state !== 'done' && d.title === r.standard.title);
  const use = (path: string) => saving.run(async () => {
    const own = (useSettings.getState().data?.file.providers ?? {}) as Record<string, object>;
    const problems = await saveSection('providers', { ...own, local: { ...own.local, file: path } });
    refresh();
    // a model that runs has to be started again; the button for it is there
    go('models', null, 'models.local');
    return problems;
  });
  return (
    <Card title="Models" anchor="resources.models">
      {!r.standard.there && !coming && (
        <Row title={r.standard.title} tags={<><Tag tone="teal">recommended</Tag><Size bytes={r.standard.bytes} /></>} sub={r.standard.about}>
          {get.button('standard', { kind: 'model' }, true)}
        </Row>
      )}
      {models.map((m) => (
        <Row key={m.path} title={m.name} sub={<span className="font-mono text-[11.5px]">{m.path}</span>} tags={<>{m.used && <Tag tone="ok">in use</Tag>}{m.vision && <Tag>pictures</Tag>}<Size bytes={m.sizeGb * 1e9} /></>}>
          {!m.used && <Button small onClick={() => void use(m.path)}>Use</Button>}
        </Row>
      ))}
      <SaveText saving={saving} />
      <SearchBox value={query} onChange={setQuery} busy={search.busy} label="Search models" placeholder="Other models at Hugging Face, e.g. qwen, gemma"
        onSearch={() => { const q = query.trim(); if (!q) return; setOpen(''); void search.run({ kind: 'model', query: q }); }} />
      {search.error && <Note level="bad">{search.error}</Note>}
      {search.result && !search.result.length && <p className="m-0 text-[13px] text-text-2">Nothing found. Only models as .gguf files fit.</p>}
      {search.result?.map((m) => (
        <div key={m.repo} className="flex flex-col gap-1.5">
          <Row title={m.repo} sub={`${m.downloads.toLocaleString('en')} downloads`}><Button small aria-expanded={open === m.repo} onClick={() => setOpen(open === m.repo ? '' : m.repo)}>{open === m.repo ? 'Close' : 'Sizes'}</Button></Row>
          {open === m.repo && <ModelSizes repo={m.repo} get={get} />}
        </div>
      ))}
      {search.result && search.result.length > 0 && <p className="m-0 text-[12px] leading-snug text-muted">Anyone can publish there. AtlasOS checks that a file arrives as published, not what a model says.</p>}
    </Card>
  );
}

function Archives({ r, get, refresh }: { r: Resources; get: Get; refresh: () => void }) {
  const search = useAction<Offer[]>('resources.search');
  const saving = useSaving();
  const [query, setQuery] = useState('');
  const spoken = useSettings((s) => s.data?.value.core.language);
  const [chosen, setChosen] = useState<string>();
  const language = chosen ?? (spoken === 'de' ? 'deu' : 'eng');
  const archives = r.folders.flatMap((f) => f.archives);
  const have = new Set(archives.map((a) => baseName(a.path)));
  const look = (lang = language) => void search.run({ kind: 'knowledge', language: lang, query: query.trim() });
  const add = (a: Archive) => saving.run(async () => {
    const data = useSettings.getState().data;
    const sources = data?.value.knowledge.sources ?? [];
    const old = sources.find((s) => s.path.toLowerCase() === a.path.toLowerCase());
    const next = old ? sources.map((s) => (s === old ? { ...s, enabled: true } : s)) : [...sources, { id: slugFor(a.name, sources.map((s) => s.id)), name: a.name, path: a.path, enabled: true }];
    const problems = await saveSection('knowledge', { ...(data?.file.knowledge as object), sources: next });
    refresh();
    return problems;
  }, `${a.name} is used`);
  return (
    <Card title="Offline archives" anchor="resources.archives">
      {archives.map((a) => (
        <Row key={a.path} title={a.name} sub={<span className="font-mono text-[11.5px]">{a.path}</span>} tags={<>{a.used && <Tag tone="ok">in use</Tag>}<Size bytes={a.bytes} /></>}>
          {!a.used && <Button small onClick={() => void add(a)}>Use</Button>}
        </Row>
      ))}
      <SaveText saving={saving} />
      <p className="m-0 text-[13px] leading-snug text-muted">Wikipedia, dictionaries and manuals from the Kiwix library, for looking things up without the internet. Without a search word you see the Wikipedias of the language.</p>
      <Select aria="Language" value={language} options={LANGUAGES} onChange={(v) => { setChosen(v); if (search.result) look(v); }} />
      <SearchBox value={query} onChange={setQuery} busy={search.busy} label="Search archives" placeholder="A subject, or nothing for Wikipedia" onSearch={() => look()} />
      {search.error && <Note level="bad">{search.error}</Note>}
      {search.result && !search.result.length && <p className="m-0 text-[13px] text-text-2">Nothing found in this language.</p>}
      {search.result?.slice(0, 30).map((o) => (
        <Row key={o.file} title={o.title} sub={[o.summary, o.articles ? `${o.articles.toLocaleString('en')} articles` : '', o.date].filter(Boolean).join(' · ')}
          tags={<>{o.flavour && FLAVOUR[o.flavour] && <Tag>{FLAVOUR[o.flavour]}</Tag>}<Size bytes={o.bytes} /></>}>
          {have.has(baseName(o.file)) ? <Tag tone="ok">there</Tag> : get.button(o.file, { kind: 'knowledge', file: o.file })}
        </Row>
      ))}
    </Card>
  );
}

function FolderCard({ r, refresh }: { r: Resources; refresh: () => void }) {
  const saving = useSaving();
  const [choosing, setChoosing] = useState(false);
  const [path, setPath] = useState('');
  const now = r.folders[0];
  const left = r.folders.slice(1).filter((f) => f.models.length + f.archives.length > 0);
  return (
    <Card title="Folder" anchor="resources.folder" right={!choosing && <Button small onClick={() => setChoosing(true)}>Choose another</Button>}>
      <p className="m-0 text-[13px] leading-snug text-muted">One folder for everything: models in <span className="font-mono text-[12px]">models</span>, archives in <span className="font-mono text-[12px]">knowledge</span>. It can lie on another drive. Files you put there yourself show up above.</p>
      <Row title={<span className="font-mono text-[12.5px] font-normal break-all">{now.path}</span>} sub={now.freeBytes === null ? 'not reachable' : `${gb(now.freeBytes)} free`} tags={now.own && <Tag>AtlasOS</Tag>}>
        {!now.own && <ConfirmButton label="Back to AtlasOS's own" confirm="Download into AtlasOS's folder again? The files stay." onConfirm={() => void saving.run(chooseFolder('', refresh))} />}
      </Row>
      {left.map((f) => <Note key={f.path}>Some files still lie in <span className="[overflow-wrap:anywhere]">{f.path}</span>. They go on working from there.</Note>)}
      {choosing && (
        <div className="flex flex-col gap-2">
          <FolderPicker value={path} onChange={setPath} placeholder="Choose a folder, or paste its path" autoOpen />
          <p className="m-0 text-[12px] leading-snug text-muted">New models and archives both go there. What you have already stays where it is and goes on working.</p>
          <div className="flex gap-2">
            <Button kind="pri" disabled={!path.trim()} onClick={async () => { if (await saving.run(chooseFolder(path.trim(), refresh))) { setChoosing(false); setPath(''); } }}>Use this folder</Button>
            <Button kind="ghost" onClick={() => setChoosing(false)}>Cancel</Button>
          </div>
        </div>
      )}
      <SaveText saving={saving} />
    </Card>
  );
}

export function ResourcesPage() {
  const list = useResources();
  const refresh = () => void list.run();
  const get = useDownload(refresh);
  const r = list.result;
  return (
    <Page title="Resources" intro="The models and offline archives AtlasOS works with: what is there, and getting more. Downloads go on in the background, also after a restart.">
      {!list.available ? <Card><Unavailable text="Restart AtlasOS (Settings → Advanced) to use this page." /></Card> : !r ? (list.error ? <Note level="bad">{list.error}</Note> : <Note>Loading…</Note>) : (
        <>
          {noSpace(get.error) ? <NoSpace get={get} refresh={refresh} /> : get.error && <Note level="bad">{get.error}</Note>}
          {r.downloads.length > 0 && <Card title="Downloads" anchor="resources.downloads">{r.downloads.map((d) => <DownloadRow key={d.id} d={d} refresh={refresh} />)}</Card>}
          <Models r={r} get={get} refresh={refresh} />
          <Archives r={r} get={get} refresh={refresh} />
          <FolderCard r={r} refresh={refresh} />
        </>
      )}
    </Page>
  );
}
