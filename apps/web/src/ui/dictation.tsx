// Dictation: speak instead of typing. The browser records, the server on the owner's computer turns it into text
// (modules/dictation), and the text is added to the draft it was started for; the owner reads it and sends it.
// One recording at a time in the whole app, kept outside the field, so a text still arrives after switching away.
import './dictation.css';
import { useEffect } from 'react';
import { create } from 'zustand';
import { openSettings } from '../panels/settings/nav.ts';
import { touchOnly } from '../prefs.ts';
import { act, useAtlas } from '../state.ts';
import { message } from './actions.ts';
import { CloseIcon, cx, Icon, useNow } from './index.tsx';
import { useTalk } from './talk.ts';
import { addSpoken, encodeWav, SPEECH_RATE } from './wav.ts';

interface Status { installed: boolean; installing: boolean; step: string; problem: string; supported: boolean; downloadMb: number; maxSeconds: number }

type Phase =
  | { is: 'idle' }
  /** the server or the owner's permission for the microphone is awaited */
  | { is: 'starting' }
  | { is: 'recording'; since: number }
  | { is: 'writing' }
  /** speech recognition has to be downloaded first */
  | { is: 'setup'; status: Status }
  | { is: 'trouble'; text: string; https?: boolean };

const useDictation = create<{ draft: string | null; phase: Phase }>(() => ({ draft: null, phase: { is: 'idle' } }));
const IDLE: Phase = { is: 'idle' };
const usePhase = (draft: string) => useDictation((s) => (s.draft === draft ? s.phase : IDLE));

/** counts up with every start and cancel: what belongs to an earlier one is ignored */
let turn = 0;
let recorder: MediaRecorder | null = null;
let request: AbortController | null = null;
let limit: ReturnType<typeof setTimeout> | undefined;
/** as the server said last; asked again until it is installed */
let ready: Status | null = null;

const set = (phase: Phase) => useDictation.setState({ phase });

/** Ends whatever is going on and throws the recording away. */
function cancel() {
  turn++;
  clearTimeout(limit);
  request?.abort();
  request = null;
  const r = recorder;
  recorder = null;
  if (r) { r.stream.getTracks().forEach((t) => t.stop()); if (r.state !== 'inactive') r.stop(); }
  useDictation.setState({ draft: null, phase: IDLE });
}

const finish = () => { if (recorder?.state === 'recording') recorder.stop(); };

const refused = (e: unknown) => {
  const name = e instanceof DOMException ? e.name : '';
  if (name === 'NotAllowedError') return 'The browser does not allow the microphone here. Allow it in the settings of this page, then try again.';
  if (name === 'NotFoundError') return 'No microphone was found.';
  if (name === 'NotReadableError') return 'The microphone cannot be used right now; another program may be holding it.';
  return `The microphone could not be started: ${message(e)}`;
};

async function start(draft: string) {
  cancel();
  const mine = turn;
  useDictation.setState({ draft, phase: { is: 'starting' } });
  if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
    return set(window.isSecureContext ? { is: 'trouble', text: 'This browser cannot record sound.' } : { is: 'trouble', https: true, text: 'Browsers allow the microphone only on secure pages. Turn on HTTPS, then open AtlasOS through its https address.' });
  }
  try {
    if (!ready?.installed) ready = await act<Status>('dictation.status');
  } catch (e) {
    if (turn === mine) set({ is: 'trouble', text: message(e) });
    return;
  }
  if (turn !== mine) return;
  if (!ready.installed) {
    if (!ready.supported) return set({ is: 'trouble', text: 'There is no speech recognition for the system AtlasOS runs on.' });
    set({ is: 'setup', status: ready });
    if (ready.installing) void follow(mine);
    return;
  }

  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
  } catch (e) {
    if (turn === mine) set({ is: 'trouble', text: refused(e) });
    return;
  }
  const release = () => stream.getTracks().forEach((t) => t.stop());
  if (turn !== mine) return release();
  try {
    const r = new MediaRecorder(stream);
    const parts: Blob[] = [];
    r.ondataavailable = (e) => { if (e.data.size) parts.push(e.data); };
    // also when the microphone is unplugged: what was said until then counts
    r.onstop = () => {
      release();
      clearTimeout(limit);
      if (turn !== mine) return;
      recorder = null;
      void write(draft, new Blob(parts, { type: r.mimeType }), mine);
    };
    r.start();
    recorder = r;
    limit = setTimeout(finish, ready.maxSeconds * 1000);
    set({ is: 'recording', since: Date.now() });
  } catch (e) {
    release();
    set({ is: 'trouble', text: refused(e) });
  }
}

async function write(draft: string, sound: Blob, mine: number) {
  set({ is: 'writing' });
  const abort = new AbortController();
  request = abort;
  try {
    if (!sound.size) throw new Error('Nothing was recorded. Try again.');
    // decoding in a context of that rate also converts to it
    const heard = await new OfflineAudioContext(1, 1, SPEECH_RATE).decodeAudioData(await sound.arrayBuffer());
    const wav = encodeWav(Array.from({ length: heard.numberOfChannels }, (_, i) => heard.getChannelData(i)));
    const res = await fetch('/api/dictation', { method: 'POST', headers: { 'Content-Type': 'audio/wav' }, body: wav, signal: abort.signal });
    const body = (await res.json().catch(() => null)) as { text?: string; error?: string } | null;
    if (!res.ok || typeof body?.text !== 'string') throw new Error(body?.error ?? `The recording could not be turned into text (${res.status}).`);
    if (turn !== mine) return;
    if (!body.text) throw new Error('Nothing was heard. Is the right microphone chosen, and is it on?');
    const talk = useTalk.getState();
    talk.setDraft(draft, addSpoken(talk.drafts[draft] ?? '', body.text));
    useDictation.setState({ draft: null, phase: IDLE });
  } catch (e) {
    if (turn === mine) set({ is: 'trouble', text: message(e) });
  } finally {
    if (request === abort) request = null;
  }
}

async function install() {
  const mine = turn;
  try {
    ready = await act<Status>('dictation.install');
  } catch (e) {
    if (turn === mine) set({ is: 'trouble', text: message(e) });
    return;
  }
  if (turn !== mine) return;
  set({ is: 'setup', status: ready });
  void follow(mine);
}

/** The download goes on at the server, whether anybody looks or not. */
async function follow(mine: number) {
  while (turn === mine && ready?.installing) {
    await new Promise((r) => setTimeout(r, 1000));
    if (turn !== mine) return;
    // a lost connection comes back; until then the last state stays
    ready = await act<Status>('dictation.status').catch(() => ready);
    if (turn === mine && ready) set({ is: 'setup', status: ready });
  }
  if (turn !== mine || !ready?.installed) return;
  cancel();
  useAtlas.getState().toast('Dictation is ready. Press the microphone and speak.', 'ok');
}

const clock = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
const MIC = 'M12 3a3 3 0 0 0-3 3v5a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3zM6 11a6 6 0 0 0 12 0M12 17v4';

/** Starts a recording for this draft, and ends it. */
export function DictateButton({ draft, field }: { draft: string; field: React.RefObject<HTMLTextAreaElement | null> }) {
  const { is } = usePhase(draft);
  // the microphone never stays on for a field nobody sees; what was said is still written into the draft
  useEffect(() => () => {
    const s = useDictation.getState();
    if (s.draft !== draft) return;
    if (s.phase.is === 'recording') finish();
    else if (s.phase.is !== 'writing') cancel();
  }, [draft]);
  // with a keyboard the text can be corrected at once; on a phone the keyboard would jump up
  useEffect(() => useDictation.subscribe((now, before) => {
    if (before.draft === draft && before.phase.is === 'writing' && now.phase.is === 'idle' && !touchOnly()) field.current?.focus({ preventScroll: true });
  }), [draft, field]);
  const on = is === 'recording';
  // a text still on its way for another conversation is not thrown away by starting here
  const writing = useDictation((s) => s.phase.is === 'writing');
  const busy = is === 'starting' || writing;
  const label = on ? 'Stop and write it down' : 'Dictate';
  return (
    <button type="button" className={cx('mact', on && 'rec-on')} aria-pressed={on} disabled={busy} onClick={() => (on ? finish() : void start(draft))} title={label} aria-label={label}>
      <Icon size={16} d={on ? 'M7 7h10v10H7z' : MIC} />
    </button>
  );
}

/** What dictation is doing for this draft, above its text. */
export function DictationLine({ draft }: { draft: string }) {
  const phase = usePhase(draft);
  if (phase.is === 'idle') return null;
  const close = <button type="button" className="mact" onClick={cancel} title="Close" aria-label="Close"><CloseIcon /></button>;
  if (phase.is === 'recording') return <Listening since={phase.since} />;
  if (phase.is === 'trouble') {
    return (
      <div className="dict bad" role="alert">
        <span className="tx">{phase.text}</span>
        {phase.https && <button type="button" className="btn sm" onClick={() => { cancel(); openSettings('access', null, 'access.connection'); }}>Open Access</button>}
        {close}
      </div>
    );
  }
  if (phase.is === 'setup') {
    const { installing, problem, step, downloadMb } = phase.status;
    return (
      <div className={cx('dict', !installing && problem && 'bad')} role="status">
        <span className="tx">{installing ? step : problem || `Dictation turns speech into text on your own computer; nothing is sent elsewhere. It has to be downloaded once (${downloadMb} MB).`}</span>
        {!installing && <button type="button" className="btn sm pri" onClick={() => void install()}>{problem ? 'Try again' : 'Download'}</button>}
        {close}
      </div>
    );
  }
  return (
    <div className="dict" role="status">
      <span className="tx">{phase.is === 'writing' ? 'Writing down what you said…' : 'Waiting for the microphone…'}</span>
      <button type="button" className="btn sm" onClick={cancel}>Cancel</button>
    </div>
  );
}

function Listening({ since }: { since: number }) {
  const now = useNow(1000);
  return (
    <div className="dict">
      <span className="rec" aria-hidden="true" />
      <span className="tx"><span role="status">Listening</span> <span className="t" aria-hidden="true">{clock(Math.max(0, Math.floor((now - since) / 1000)))}</span></span>
      <button type="button" className="btn sm" onClick={cancel}>Cancel</button>
      <button type="button" className="btn sm pri" onClick={finish}>Done</button>
    </div>
  );
}
