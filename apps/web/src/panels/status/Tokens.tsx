// Tokens that went through AtlasOS: how they are shared out among Claude, Codex and the local model, and what for.
import { useEffect, useState } from 'react';
import type { TokenPurpose, TokenReport } from '@atlas/protocol';
import { act, useAtlas } from '../../state.ts';
import { cx, Gauge } from '../../ui/index.tsx';
import { fmtTok } from '../../ui/format.ts';
import { PROVIDER_NAMES, ProviderMark } from '../../ui/marks.tsx';
import { shortModel } from '../../ui/talk.ts';
import { usePersisted } from '../chats/persisted.ts';
import { PURPOSE_NAMES, sums } from './tokens.ts';

const RANGES = [[1, 'Today'], [7, '7 days'], [30, '30 days']] as const;
const EVERY_MS = 20_000;

function useReport(days: number) {
  const here = useAtlas((s) => s.connection === 'online' && s.actions.some((a) => a.name === 'usage.get'));
  const [got, setGot] = useState<{ days: number; report: TokenReport } | null>(null);
  useEffect(() => {
    if (!here) return;
    let off = false;
    const ask = () => { if (!document.hidden) void act<TokenReport>('usage.get', { days }).then((report) => { if (!off) setGot({ days, report }); }).catch(() => { /* the last numbers stay */ }); };
    ask();
    const t = setInterval(ask, EVERY_MS);
    document.addEventListener('visibilitychange', ask);
    return () => { off = true; clearInterval(t); document.removeEventListener('visibilitychange', ask); };
  }, [here, days]);
  return { here, report: got?.days === days ? got.report : null };
}

const day = (iso: string) => new Date(`${iso}T12:00`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
const share = (pct: number) => (pct > 0 && pct < 1 ? '<1%' : `${Math.round(pct)}%`);

/** `full`: also what the tokens were for */
export function Tokens({ full }: { full: boolean }) {
  const [days, setDays] = usePersisted<number>('atlas.usage.days', 1);
  const { here, report } = useReport(days);
  if (!here) return null;
  const rows = report?.rows ?? [];
  const by = sums(rows, 'provider'), what = sums(rows, 'purpose');
  // counting began within the days that are shown: they are not complete
  const late = report?.begun && days > 1 && (Date.now() - new Date(`${report.begun}T12:00`).getTime()) / 86_400_000 < days - 1.5;
  return (
    <section className="usec" aria-label="Tokens">
      <div className="usech">
        <span className="cap">Tokens</span>
        <div className="seg" role="radiogroup" aria-label="Period">
          {RANGES.map(([n, name]) => <button key={n} type="button" role="radio" aria-checked={days === n} className={cx(days === n && 'on')} onClick={() => setDays(n)}>{name}</button>)}
        </div>
      </div>
      {by.map((s) => (
        <Gauge
          key={s.key} tone="teal" pct={s.pct}
          name={<><ProviderMark provider={s.key} /> {PROVIDER_NAMES[s.key] ?? s.key}</>}
          value={<>{fmtTok(s.fresh)} <small>{share(s.pct)}</small></>}
          title={`${(s.read - s.cached).toLocaleString('en')} read, ${s.written.toLocaleString('en')} written, ${s.cached.toLocaleString('en')} read again from the cache${s.models.length ? `\n${s.models.map(shortModel).join(', ')}` : ''}`}
          sub={`${fmtTok(s.read - s.cached)} read · ${fmtTok(s.written)} written${s.cached ? ` · ${fmtTok(s.cached)} cached` : ''}`}
        />
      ))}
      {full && what.length > 0 && (
        <dl className="uwhat">
          {what.map((s) => <div key={s.key}><dt>{PURPOSE_NAMES[s.key as TokenPurpose] ?? s.key}</dt><dd>{fmtTok(s.fresh)}</dd></div>)}
        </dl>
      )}
      <p className="unote">
        {!report ? 'Adding up…' : !by.length ? `Nothing used ${days === 1 ? 'today' : `in the last ${days} days`} yet.` : full ? 'Shares without what came from the cache. Only what ran through AtlasOS: sessions in VS Code or a terminal count towards the limits, but not here.' : null}
        {late && by.length > 0 && ` Counted since ${day(report!.begun!)}.`}
      </p>
    </section>
  );
}
