// Notes, table, timeline and structure renderers.
import { useMemo, useState } from 'react';
import { useWidth } from './Canvas.tsx';
import { fmtNum } from './chart.ts';
import { renderMarkdown } from './markdown.ts';
import { wrap } from './measure.ts';
import { RefChip, useDelegatedRefs, useRefProps } from './RefLink.tsx';
import { buildTree, countNodes, maxSize, type TreeNode } from './tree.ts';
import type { Cell, NotesContent, StructureContent, TableContent, TimelineContent } from './types.ts';

// ───────────────────────── notes ─────────────────────────

export function Markdown({ text, className = '' }: { text: string; className?: string }) {
  const html = useMemo(() => renderMarkdown(text), [text]);
  const refs = useDelegatedRefs();
  return <div className={`sh-md ${className}`} {...refs} dangerouslySetInnerHTML={{ __html: html }} />;
}

export function Notes({ c }: { c: NotesContent }) {
  return <Markdown text={c.markdown} />;
}

// ───────────────────────── table ─────────────────────────

const PILL: [RegExp, string][] = [
  [/^(met|done|ok|pass(ed)?|green|yes|ready|shipped|verified|complete(d)?)$/i, 'ok'],
  [/^(partial|wip|in.?progress|now|doing|warn(ing)?|amber|review)$/i, 'warn'],
  [/^(fail(ed)?|bad|red|blocked|no|broken|missing)$/i, 'bad'],
];
const pillClass = (v: Cell) => PILL.find(([re]) => re.test(String(v ?? '').trim()))?.[1] ?? 'open';

export function Table({ c }: { c: TableContent }) {
  const [sort, setSort] = useState<{ col: number; dir: 1 | -1 } | null>(null);
  const rp = useRefProps();
  const numeric = useMemo(() => c.columns.map((_, i) => {
    const vals = c.rows.map((r) => r[i]).filter((v) => v !== null && v !== '');
    return vals.length > 0 && vals.every((v) => typeof v === 'number' || /^[-+]?[\d.,]+\s?%?$/.test(String(v)));
  }), [c]);
  const order = useMemo(() => {
    const idx = c.rows.map((_, i) => i);
    if (!sort) return idx;
    const key = (v: Cell) => (numeric[sort.col] ? Number(String(v ?? '').replace(/[,%\s]/g, '')) || 0 : String(v ?? '').toLowerCase());
    return idx.sort((a, b) => {
      const x = key(c.rows[a][sort.col]), y = key(c.rows[b][sort.col]);
      return (x < y ? -1 : x > y ? 1 : 0) * sort.dir || a - b;
    });
  }, [c, sort, numeric]);
  const click = (i: number) => setSort((s) => (!s || s.col !== i ? { col: i, dir: 1 } : s.dir === 1 ? { col: i, dir: -1 } : null));
  return (
    <div className="sh-tablewrap">
      <table className="sh-table">
        <thead>
          <tr>
            {c.columns.map((h, i) => (
              <th key={i} className={numeric[i] ? 'num' : ''} aria-sort={sort?.col === i ? (sort.dir === 1 ? 'ascending' : 'descending') : 'none'}>
                <button type="button" onClick={() => click(i)}>{h}<span className="arr">{sort?.col === i ? (sort.dir === 1 ? '↑' : '↓') : ''}</span></button>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {order.map((ri) => (
            <tr key={ri} {...rp(c.rowRefs[ri])}>
              {c.rows[ri].map((v, i) => (
                <td key={i} className={`${numeric[i] ? 'num' : ''} ${i === 0 ? 'first' : ''}`}>
                  {v === null || v === '' ? <span className="mu">–</span>
                    : i === c.statusCol ? <span className={`sh-pill ${pillClass(v)}`}>{String(v)}</span>
                    : i === c.refCol ? <RefChip refId={String(v)} />
                    : typeof v === 'number' ? fmtNum(v) : v}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

// ───────────────────────── timeline ─────────────────────────

export function Timeline({ c }: { c: TimelineContent }) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const rp = useRefProps();
  const n = c.items.length;
  const horizontal = width >= 520;
  if (!horizontal) {
    return (
      <div ref={ref} className="sh-tl"><div className="sh-tl-v">
        {c.items.map((it, i) => (
          <div key={i} {...rp(it.ref, `sh-tl-row ${it.status}`)}>
            <span className="dot" />
            <div className="body">
              <div className="t">{it.title}</div>
              <div className="w">{[it.when, it.status === 'now' ? 'now' : ''].filter(Boolean).join(' · ')}</div>
              {it.note && <div className="n">{it.note}</div>}
            </div>
          </div>
        ))}
      </div></div>
    );
  }
  const W = Math.max(width - 2, (n - 1) * 72 + 136), H = 200, y = 100;
  const X = (i: number) => (n === 1 ? W / 2 : 68 + ((W - 136) * i) / (n - 1));
  const lastActive = c.items.reduce((acc, it, i) => (it.status !== 'next' ? i : acc), -1);
  return (
    <div ref={ref} className="sh-tl"><div className="sh-tl-h">
      <svg width={W} height={H} viewBox={`0 0 ${W} ${H}`} className="sh-svg" role="img" aria-label="Timeline">
        <path d={`M${X(0) - 20} ${y} H${X(n - 1) + 20}`} stroke="#36363d" strokeWidth={2} />
        {lastActive > 0 && <path d={`M${X(0) - 20} ${y} H${X(lastActive)}`} stroke="#61d1c2" strokeWidth={2} />}
        {c.items.map((it, i) => {
          const x = X(i), up = i % 2 === 0;
          const lines = wrap(it.title, 116, 12, 2);
          const ty = up ? y - 46 : y + 38;
          return (
            <g key={i} {...rp(it.ref)}>
              <title>{it.title}{it.note ? ` · ${it.note}` : ''}</title>
              {it.status === 'done' && <><circle className="shape" cx={x} cy={y} r={7} fill="#109482" stroke="#109482" /><path d={`M${x - 3} ${y} l2 2 l4 -4`} stroke="#fff" strokeWidth={1.4} fill="none" /></>}
              {it.status === 'now' && <><circle cx={x} cy={y} r={12} fill="none" stroke="#61d1c2" strokeOpacity={0.35} /><circle className="shape" cx={x} cy={y} r={7} fill="#131316" stroke="#61d1c2" strokeWidth={2} /></>}
              {it.status === 'next' && <circle className="shape" cx={x} cy={y} r={6} fill="#131316" stroke="#8e8c96" strokeDasharray="2 2" />}
              <path d={`M${x} ${up ? y - 13 : y + 13} V${up ? ty + 8 : ty - 14}`} stroke="#2a2a30" />
              {lines.map((l, k) => (
                <text key={k} x={x} y={up ? ty - (lines.length - 1 - k) * 14 : ty + k * 14} textAnchor="middle" className={it.status === 'now' ? 'tn' : it.status === 'done' ? 'td' : 'tx'}>{l}</text>
              ))}
              <text x={x} y={up ? ty + 15 : ty + lines.length * 14 + 2} textAnchor="middle" className="sm">{[it.when, it.status === 'now' ? 'now' : ''].filter(Boolean).join(' · ')}</text>
            </g>
          );
        })}
      </svg>
    </div></div>
  );
}

// ───────────────────────── structure ─────────────────────────

export function Structure({ c }: { c: StructureContent }) {
  const tree = useMemo(() => buildTree(c.items, c.root), [c]);
  const total = useMemo(() => countNodes(tree), [tree]);
  const max = useMemo(() => maxSize(tree), [tree]);
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const isOpen = (n: TreeNode, depth: number) => open[n.path] ?? (total <= 40 || depth < 1);
  const rp = useRefProps();
  const rows: JSX[] = [];
  const walk = (nodes: TreeNode[], depth: number) => {
    for (const n of nodes) {
      const kids = n.children.length > 0;
      const o = isOpen(n, depth);
      rows.push(
        <div key={n.path} className={`sh-tr d${Math.min(depth, 3)} ${n.implicit ? 'implicit' : ''}`} style={{ paddingLeft: depth * 18 + 4 }}>
          {kids
            ? <button type="button" className="tg" aria-expanded={o} aria-label={o ? 'Collapse' : 'Expand'} onClick={() => setOpen((s) => ({ ...s, [n.path]: !o }))}>{o ? '▾' : '▸'}</button>
            : <span className="tg" />}
          <span {...rp(n.ref ?? (n.implicit ? undefined : n.path), 'nm')}>{n.name}{n.dir ? '/' : ''}{kids && !o ? <small> · {countNodes(n.children)}</small> : null}</span>
          <span className="nt">{n.note}</span>
          <span className="sz">
            {n.size !== undefined && (typeof n.size === 'number' ? <>{max > 0 && <i style={{ width: `${Math.max(4, (n.size / max) * 48)}px` }} />}{fmtNum(n.size)}</> : n.size)}
          </span>
        </div>,
      );
      if (kids && o) walk(n.children, depth + 1);
    }
  };
  walk(tree, 0);
  return (
    <div className="sh-tree">
      {c.root && <div className="sh-troot">{c.root.replace(/\/?$/, '/')}</div>}
      {rows}
    </div>
  );
}

type JSX = React.JSX.Element;
