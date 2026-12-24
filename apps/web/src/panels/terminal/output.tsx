// What a terminal shows: each command with how it ended, a summary where its output is a known kind, and the output.
import { memo, useMemo, useState } from 'react';
import { openArtifact } from '../../artifact/store.ts';
import { Btn, copyText, cx, useNow } from '../../ui/index.tsx';
import { classOf, parseAnsi, plain } from './ansi.ts';
import type { Line } from './ansi.ts';
import type { Block } from './feed.ts';
import { fullPath, summarize, took } from './results.ts';
import type { Problem, Summary, Tests } from './results.ts';

/** lines drawn at once; the rest is a tap away */
const SHOWN = 800;
/** output longer than this folds under its summary, which would otherwise scroll out of sight */
const FOLD = 14;
const LISTED = 12;

const openAt = (cwd: string, file: string, line?: number) => openArtifact({ kind: 'file', path: fullPath(cwd, file), ...(line ? { line } : {}) });
const short = (file: string) => file.split(/[\\/]/).slice(-2).join('/');

const Row = memo(({ line }: { line: Line }) => <>{line.map((p, i) => { const c = classOf(p.style); return c ? <span key={i} className={c}>{p.text}</span> : p.text; })}{'\n'}</>, (a, b) =>
  a.line.length === b.line.length && a.line.every((p, i) => p.text === b.line[i].text && classOf(p.style) === classOf(b.line[i].style)));

function Text({ output, folds }: { output: string; folds: boolean }) {
  const lines = useMemo(() => parseAnsi(output), [output]);
  const [all, setAll] = useState(false);
  const [open, setOpen] = useState(false);
  const cut = all ? 0 : Math.max(0, lines.length - SHOWN);
  if (!output) return null;
  const fold = folds && lines.length > FOLD;
  const toggle = fold && <button type="button" className="lnk" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? 'Hide the output' : `Show the output (${lines.length.toLocaleString('en')} lines)`}</button>;
  if (fold && !open) return toggle;
  return (
    <>
      {toggle}
      {cut > 0 && <button type="button" className="lnk" onClick={() => setAll(true)}>Show {cut.toLocaleString('en')} earlier lines</button>}
      <pre className="tout">{lines.slice(cut).map((l, i) => <Row key={cut + i} line={l} />)}</pre>
    </>
  );
}

function List<T>({ items, row }: { items: T[]; row: (x: T, i: number) => React.ReactNode }) {
  const [all, setAll] = useState(false);
  return <>{(all ? items : items.slice(0, LISTED)).map(row)}{!all && items.length > LISTED && <button type="button" className="lnk" onClick={() => setAll(true)}>{items.length - LISTED} more</button>}</>;
}

function TestCard({ t, cwd }: { t: Tests; cwd: string }) {
  return (
    <div className={cx('tcard', t.failed ? 'bad' : 'ok')}>
      <div className="th"><b>{t.failed ? `${t.failed} of ${t.total} tests failed` : `${t.passed} tests passed`}</b>
        <span>{[t.failed && `${t.passed} passed`, t.skipped && `${t.skipped} skipped`, t.ms !== undefined && took(t.ms)].filter(Boolean).join(' · ')}</span></div>
      <List items={t.failures} row={(f, i) => (
        <button type="button" key={i} className="tprob" disabled={!f.file} onClick={() => openAt(cwd, f.file!, f.line)}>
          <span className="tn">{f.name}</span>
          {f.message && <span className="tm">{f.message}</span>}
          {f.file && <span className="tf">{short(f.file)}{f.line ? `:${f.line}` : ''}</span>}
        </button>
      )} />
    </div>
  );
}

function ProblemCard({ list, cwd }: { list: Problem[]; cwd: string }) {
  const errors = list.filter((p) => p.level === 'error').length, warnings = list.length - errors;
  const files = new Set(list.map((p) => p.file)).size;
  const count = (n: number, what: string) => (n ? `${n} ${what}${n === 1 ? '' : 's'}` : '');
  return (
    <div className={cx('tcard', errors ? 'bad' : 'warn')}>
      <div className="th"><b>{[count(errors, 'error'), count(warnings, 'warning')].filter(Boolean).join(', ')}</b><span>in {count(files, 'file')} · {[...new Set(list.map((p) => (p.tool === 'tsc' ? 'TypeScript' : 'ESLint')))].join(', ')}</span></div>
      <List items={list} row={(p, i) => (
        <button type="button" key={i} className="tprob" onClick={() => openAt(cwd, p.file, p.line)}>
          <span className="tm">{p.message}</span>
          <span className="tf"><i className={p.level === 'error' ? 'bad' : 'warn'}>{p.level}</i> {short(p.file)}:{p.line}{p.code ? ` · ${p.code}` : ''}</span>
        </button>
      )} />
    </div>
  );
}

const Cards = ({ s, cwd }: { s: Summary; cwd: string }) => <>{s.tests && <TestCard t={s.tests} cwd={cwd} />}{s.problems && <ProblemCard list={s.problems} cwd={cwd} />}</>;

function Since({ at }: { at: number }) {
  return <span className="tst run"><i className="dot teal" />{took(Math.max(0, useNow(1000) - at))}</span>;
}

function State({ b }: { b: Block['command'] }) {
  if (b.endedAt === undefined) return <Since at={b.startedAt} />;
  const after = took(b.endedAt - b.startedAt);
  if (b.stopped) return <span className="tst warn">stopped after {after}</span>;
  if (b.code === 0) return <span className="tst">{after}</span>;
  return <span className="tst bad">{b.code == null ? 'ended' : `exit code ${b.code}`} after {after}</span>;
}

export const CommandBlock = memo(function CommandBlock({ b, sign, home, onAgain, onEarlier }: {
  b: Block; /** what stands before a command in this shell */ sign: string; /** the folder it ran in, when it is another than before */ home?: string; onAgain: (command: string) => void; onEarlier: () => unknown;
}) {
  const c = b.command;
  const [copied, setCopied] = useState(false);
  const summary = useMemo(() => (b.result ? summarize(b.result) : undefined), [b.result]);
  return (
    <section className="tcmd" aria-label={c.command}>
      {home && <div className="tcwd">{home}</div>}
      <div className="tline">
        <span className="tsign" aria-hidden="true">{sign}</span>
        <button type="button" className="ttext" title="Put it into the text field" onClick={() => onAgain(c.command)}>{c.command}</button>
        <State b={c} />
        {b.output && <button type="button" className="tcopy" aria-label="Copy the output" onClick={() => void copyText(plain(b.output)).then((ok) => { setCopied(ok); setTimeout(() => setCopied(false), 1500); })}>{copied ? 'Copied' : 'Copy'}</button>}
      </div>
      {summary && <Cards s={summary} cwd={c.cwd} />}
      {b.lost ? <div className="tnote">Truncated: the first {b.missing.toLocaleString('en')} characters of this output are no longer kept.</div>
        : b.missing > 0 && <div className="tnote"><Btn sm kind="ghost" onClick={onEarlier}>Load the earlier output</Btn></div>}
      <Text output={b.output} folds={!!summary} />
    </section>
  );
}, (x, y) => x.b.output === y.b.output && x.b.result === y.b.result && x.b.missing === y.b.missing && x.b.lost === y.b.lost && x.sign === y.sign && x.home === y.home
  && x.b.command.endedAt === y.b.command.endedAt && x.b.command.code === y.b.command.code && x.b.command.stopped === y.b.command.stopped && x.onAgain === y.onAgain && x.onEarlier === y.onEarlier);
