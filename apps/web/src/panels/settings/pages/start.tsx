// Start here: what a fresh installation needs, each line with what is done and its one button.
import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { useAction, useSettings } from '../model.ts';
import { modelFileName } from '../../../ui/talk.ts';
import { gb, noSpace, useResources } from './resources.tsx';
import { useNav } from '../nav.ts';
import { enablePush, pushState } from '../push.ts';
import type { PushState } from '../push.ts';
import { Button, Card, Dot, Page, Spinner, Unavailable, cx } from '../ui.tsx';

type Check = { ok?: boolean; version?: string; reason?: string };
type ModelStatus = { ok?: boolean; model?: string; tokensPerSec?: number; reason?: string };
type ModelTest = { ok?: boolean; seconds?: number; tokensPerSec?: number; reason?: string };
type KnowledgeStatus = { ok?: boolean; sources?: { id: string; name: string }[]; reason?: string };

type LineState = 'done' | 'todo' | 'fail' | 'checking' | 'unavailable';

function Line({ state, title, detail, children }: { state: LineState; title: string; detail?: ReactNode; children?: ReactNode }) {
  return (
    <div className="grid grid-cols-[18px_minmax(0,1fr)] gap-x-3 gap-y-2 border-b border-line py-3 last:border-b-0 @md:grid-cols-[18px_minmax(0,1fr)_auto] @md:items-center">
      <span className="mt-[3px] grid size-[18px] place-items-center self-start @md:mt-0 @md:self-center">
        {state === 'checking' ? <span className="text-muted"><Spinner /></span>
          : state === 'done' ? (
            <span className="grid size-[18px] place-items-center rounded-full bg-teal-soft text-teal">
              <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden><path d="m2 5.2 2 2L8 3" fill="none" stroke="currentColor" strokeWidth="1.6" /></svg>
            </span>
          ) : <Dot tone={state === 'fail' ? 'bad' : 'idle'} />}
      </span>
      <div className="min-w-0">
        <div className={cx('text-[13.5px] font-semibold', state === 'done' ? 'text-text-2' : 'text-text')}>{title}</div>
        {detail && <div className="mt-0.5 text-[12.5px] leading-snug break-words text-muted">{detail}</div>}
      </div>
      <div className="col-start-2 flex flex-wrap items-center gap-2 @md:col-start-3">{children}</div>
    </div>
  );
}

export function StartPage() {
  const go = useNav((s) => s.go);
  const data = useSettings((s) => s.data);

  const claude = useAction<Check>('claude.test', true);
  const codex = useAction<Check>('codex.test', true);
  const model = useAction<ModelStatus>('model.status', true);
  const modelTest = useAction<ModelTest>('model.test');
  const hooks = useAction<{ installed?: boolean; ok?: boolean; reason?: string }>('hooks.status', true);
  const hooksInstall = useAction('hooks.install');
  const pointers = useAction<{ ok?: boolean; installed?: boolean }>('harness.installPointers');
  const knowledge = useAction<KnowledgeStatus>('knowledge.status', true);

  const resources = useResources();
  const getModel = useAction('resources.download');
  const standard = resources.result?.standard;
  const coming = (kind: string) => resources.result?.downloads.find((d) => d.kind === kind && d.state !== 'done');
  const progress = (kind: string) => { const d = coming(kind); return d && `${d.title}: ${gb(d.got)} of ${gb(d.bytes)}${d.state === 'running' ? '' : ', stopped'}.`; };

  const [push, setPush] = useState<PushState | null>(null);
  const [pushBusy, setPushBusy] = useState(false);
  const [pushError, setPushError] = useState<string>();
  useEffect(() => { void pushState().then(setPush); }, []);

  const places = data?.value.places ?? [];
  const placeProblems = (data?.problems ?? []).filter((p) => p.startsWith('Place '));
  const stateOf = (r: { available: boolean; busy: boolean; result?: { ok?: boolean }; error?: string }, ok?: boolean): LineState =>
    !r.available ? 'unavailable' : r.busy ? 'checking' : r.error ? 'fail' : r.result === undefined ? 'todo' : (ok ?? r.result.ok) ? 'done' : 'fail';

  const lines: LineState[] = [];
  const placesState: LineState = !data ? 'checking' : places.length && !placeProblems.length ? 'done' : places.length ? 'fail' : 'todo';
  const claudeState = stateOf(claude);
  const codexState = stateOf(codex);
  const modelState: LineState = modelTest.result ? (modelTest.result.ok ? 'done' : 'fail') : stateOf(model);
  const hooksState = stateOf(hooks, hooks.result?.installed);
  const pointersState: LineState = !pointers.available ? 'unavailable' : pointers.busy ? 'checking' : pointers.error ? 'fail' : pointers.result !== undefined ? 'done' : 'todo';
  const knowledgeState = stateOf(knowledge, !!knowledge.result?.ok && (knowledge.result.sources?.length ?? 0) > 0);
  const pushLine: LineState = !push ? 'checking' : push.subscribed && push.permission === 'granted' ? 'done' : pushError ? 'fail' : 'todo';
  lines.push(placesState, claudeState, codexState, modelState, hooksState, pointersState, knowledgeState, pushLine);
  const done = lines.filter((l) => l === 'done').length;

  const failText = (r: { error?: string; result?: { reason?: string } }) => r.error ?? r.result?.reason;

  return (
    <Page title="Start here" intro="A fresh AtlasOS needs a few things. Most are found on their own; this list shows what is done and what is left.">
      <div className="flex items-center gap-3">
        <div className="h-[5px] flex-1 overflow-hidden rounded-full bg-card-3">
          <div className="h-full rounded-full bg-teal-fill transition-[width]" style={{ width: `${(done / lines.length) * 100}%` }} />
        </div>
        <span className="font-mono text-[12px] text-text-2">{done} of {lines.length} done</span>
      </div>

      <Card anchor="start.checklist" className="!py-0">
        <div>
        <Line
          state={placesState}
          title="Folders added"
          detail={placeProblems.length ? placeProblems.join(' ') : places.length
            ? `${places.length} ${places.length === 1 ? 'folder' : 'folders'}: ${places.map((p) => p.name).join(', ')}`
            : 'Tell AtlasOS which folders hold your projects and files.'}
        >
          <Button kind={places.length ? 'default' : 'pri'} onClick={() => go('places', places.length ? null : 'add')}>{places.length ? 'Folders' : 'Add a folder'}</Button>
        </Line>

        <Line
          state={claudeState}
          title="Claude found and signed in"
          detail={!claude.available ? undefined : claudeState === 'done' ? `Claude Code ${claude.result?.version ?? ''} answers under your subscription.`.replace('  ', ' ')
            : claudeState === 'fail' ? failText(claude) : 'Checking the Claude Code program and its login.'}
        >
          {claude.available ? <Button onClick={() => void claude.run()} busy={claude.busy}>Test</Button> : <Unavailable />}
          {claudeState === 'fail' && <Button kind="ghost" onClick={() => go('models', null, 'models.claude')}>Settings</Button>}
        </Line>

        <Line
          state={codexState}
          title="Codex found and signed in"
          detail={!codex.available ? undefined : codexState === 'done' ? `Codex ${codex.result?.version ?? ''} answers under your ChatGPT login.`.replace('  ', ' ')
            : codexState === 'fail' ? failText(codex) : 'Checking the Codex program and its login.'}
        >
          {codex.available ? <Button onClick={() => void codex.run()} busy={codex.busy}>Test</Button> : <Unavailable />}
          {codexState === 'fail' && <Button kind="ghost" onClick={() => go('models', null, 'models.codex')}>Settings</Button>}
        </Line>

        <Line
          state={modelState}
          title="Local model answering"
          detail={modelTest.result
            ? modelTest.result.ok
              ? `Answered in ${modelTest.result.seconds?.toFixed(1) ?? '?'} s${modelTest.result.tokensPerSec ? `, ${Math.round(modelTest.result.tokensPerSec)} tokens per second` : ''}.`
              : modelTest.result.reason ?? 'It did not answer.'
            : modelTest.error ?? (model.result?.ok
              ? `${modelFileName(model.result.model ?? '') || 'A model'} is loaded${model.result.tokensPerSec ? ` · ${Math.round(model.result.tokensPerSec)} tokens/s` : ''}.`
              : getModel.error ?? progress('model') ?? failText(model) ?? (model.available ? 'Atlas and background jobs run on it, without subscription limits.' : undefined))}
        >
          {modelTest.available || model.available
            ? <Button onClick={() => void (modelTest.available ? modelTest.run() : model.run())} busy={modelTest.busy || model.busy}>Test</Button>
            : <Unavailable />}
          {modelState === 'fail' && <Button kind="ghost" onClick={() => go('models', null, 'models.local')}>Settings</Button>}
          {noSpace(getModel.error) && <Button kind="pri" onClick={() => go('resources', null, 'resources.folder')}>Choose a folder</Button>}
          {coming('model') ? <Button onClick={() => go('resources', null, 'resources.downloads')}>Downloads</Button>
            : modelState === 'fail' && standard && !standard.there && (
              <Button kind={getModel.error ? 'default' : 'pri'} busy={getModel.busy} onClick={() => void getModel.run({ kind: 'model' }).then(() => resources.run())}>Get {standard.title} ({gb(standard.bytes)})</Button>
            )}
        </Line>

        <Line
          state={hooksState}
          title="Sessions from VS Code and the terminal reported"
          detail={hooksInstall.error ?? (hooks.result?.installed
            ? 'Claude sessions started elsewhere show up on the map.'
            : failText(hooks) ?? (hooks.available ? 'Adds a small reporting hook to your Claude settings, so sessions started elsewhere show up on the map.' : undefined))}
        >
          {hooks.available && !hooks.result?.installed && (
            hooksInstall.available
              ? <Button kind="pri" busy={hooksInstall.busy} onClick={async () => { if (await hooksInstall.run() !== undefined) void hooks.run(); }}>Install</Button>
              : <Unavailable />
          )}
          {!hooks.available && <Unavailable />}
        </Line>

        <Line
          state={pointersState}
          title="Rules for sessions started elsewhere"
          detail={pointers.error ?? (pointers.result !== undefined
            ? 'Claude and Codex sessions started elsewhere now read the AtlasOS charter.'
            : pointers.available ? 'Adds one line to your personal Claude and Codex instructions that points them at the AtlasOS charter.' : undefined)}
        >
          {pointers.available
            ? pointers.result === undefined && <Button busy={pointers.busy} onClick={() => void pointers.run()}>Install</Button>
            : <Unavailable />}
        </Line>

        <Line
          state={knowledgeState}
          title="Offline Wikipedia"
          detail={knowledgeState === 'done'
            ? `${knowledge.result?.sources?.length} ${knowledge.result?.sources?.length === 1 ? 'archive' : 'archives'} ready: ${knowledge.result?.sources?.map((s) => s.name).join(', ')}`
            : progress('knowledge') ?? failText(knowledge) ?? (knowledge.available ? 'Atlas can look things up without the internet, from a Kiwix archive.' : undefined)}
        >
          {knowledgeState !== 'done' && resources.available && <Button kind="pri" onClick={() => go('resources', null, coming('knowledge') ? 'resources.downloads' : 'resources.archives')}>{coming('knowledge') ? 'Downloads' : 'Download Wikipedia'}</Button>}
          {knowledge.available ? <Button onClick={() => go('knowledge', knowledgeState === 'done' ? null : 'detect')}>{knowledgeState === 'done' ? 'Knowledge' : 'Find archives'}</Button> : <Unavailable />}
        </Line>

        <Line
          state={pushLine}
          title="Notifications on this device"
          detail={pushError ?? (pushLine === 'done'
            ? 'This device is told when an agent waits for you.'
            : push && !push.secure ? 'Needs HTTPS first (see Access).'
              : push?.ios && !push.standalone ? 'On iPhone, add AtlasOS to the home screen and open it from there first.'
                : 'Be told on this device when an agent waits for you.')}
        >
          {pushLine !== 'done' && (
            push && !push.secure
              ? <Button onClick={() => go('access', null, 'access.connection')}>Access</Button>
              : (
                <Button
                  busy={pushBusy}
                  onClick={async () => {
                    setPushBusy(true);
                    setPushError(undefined);
                    try { await enablePush(); } catch (e) { setPushError((e as Error).message); }
                    setPush(await pushState());
                    setPushBusy(false);
                  }}
                >
                  Turn on
                </Button>
              )
          )}
        </Line>
        </div>
      </Card>
    </Page>
  );
}
