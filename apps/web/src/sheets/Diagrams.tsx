// Flowchart and block diagram renderers: geometry from diagram.ts, drawn as SVG in the house style.
import { useMemo } from 'react';
import { Canvas } from './Canvas.tsx';
import { blockGeometry, flowGeometry, type GeoEdge } from './diagram.ts';
import { arrowHead, roundedPath } from './layout.ts';
import { monoWidth, textWidth } from './measure.ts';
import { useRefProps } from './RefLink.tsx';
import type { BlockContent, FlowContent, Status } from './types.ts';

const C = {
  teal: '#61d1c2', tealFill: 'rgba(16,148,130,.2)', card: '#18181c', line: '#36363d', faint: 'rgba(142,140,150,.6)', muted: '#8e8c96', ground: '#0e0e11',
};

function EdgeLabel({ e }: { e: GeoEdge }) {
  if (!e.label || !e.labelAt) return null;
  const w = monoWidth(e.label) + 8;
  const x = e.labelAt.anchor === 'middle' ? e.labelAt.x - w / 2 : e.labelAt.x - 4;
  return (
    <g className="sh-elabel">
      <rect x={x} y={e.labelAt.y - 11.5} width={w} height={15} rx={3} fill={C.ground} fillOpacity={0.88} />
      <text x={x + 4} y={e.labelAt.y} className="sm">{e.label}</text>
    </g>
  );
}

function Edge({ e, colour, dashed, width = 1.2 }: { e: GeoEdge; colour: string; dashed?: boolean; width?: number }) {
  return (
    <g>
      <path d={roundedPath(e.points)} fill="none" stroke={colour} strokeWidth={width} strokeDasharray={dashed ? '3 3' : undefined} />
      <path d={arrowHead(e.points)} fill={colour} />
    </g>
  );
}

function Tag({ x, y, text }: { x: number; y: number; text: string }) {
  const w = monoWidth(text, 10) + 14;
  return (
    <g>
      <rect x={x - w} y={y - 8} width={w} height={16} rx={8} fill={C.teal} />
      <text x={x - w / 2} y={y + 3.5} textAnchor="middle" className="tag">{text}</text>
    </g>
  );
}

export function Flowchart({ c }: { c: FlowContent }) {
  const g = useMemo(() => flowGeometry(c), [c]);
  const rp = useRefProps();
  const byId = useMemo(() => new Map(c.nodes.map((n) => [n.id, n])), [c]);
  const st = (id: string): Status | undefined => byId.get(id)?.status;
  const hasStatus = c.nodes.some((n) => n.status);
  return (
    <>
      <Canvas width={g.width} height={g.height} label="Flowchart">
        {g.edges.map((e) => {
          const a = st(e.from), b = st(e.to);
          const now = b === 'now' && a !== 'next';
          const colour = !hasStatus ? C.muted : now ? C.teal : a === 'done' && b === 'done' ? C.muted : C.faint;
          return <Edge key={e.index} e={e} colour={colour} dashed={b === 'next'} width={now ? 1.6 : 1.2} />;
        })}
        {g.edges.map((e) => <EdgeLabel key={`l${e.index}`} e={e} />)}
        {c.nodes.map((n) => {
          const b = g.nodes[n.id];
          if (!b) return null;
          const now = n.status === 'now', next = n.status === 'next', done = n.status === 'done';
          const stroke = now ? C.teal : next ? C.faint : C.line;
          const fill = now ? C.tealFill : C.card;
          const cx = b.x + b.w / 2, cy = b.y + b.h / 2;
          const shape = n.kind === 'decision'
            ? <path className="shape" d={`M${cx} ${b.y} L${b.x + b.w} ${cy} L${cx} ${b.y + b.h} L${b.x} ${cy}Z`} fill={fill} stroke={stroke} strokeWidth={now ? 1.6 : 1} strokeDasharray={next ? '4 3' : undefined} />
            : <rect className="shape" x={b.x} y={b.y} width={b.w} height={b.h} rx={n.kind === 'step' ? 7 : b.h / 2} fill={fill} stroke={stroke} strokeWidth={now ? 1.6 : 1} strokeDasharray={next ? '4 3' : undefined} />;
          return (
            <g key={n.id} {...rp(n.ref)}>
              <title>{n.label}{n.note ? ` · ${n.note}` : ''}</title>
              {shape}
              {b.lines.map((l, i) => (
                <text key={i} x={cx} y={cy + 4 + (i - (b.lines.length - 1) / 2) * 15} textAnchor="middle" className={now ? 'tn' : done ? 'td' : 'tx'}>{l}</text>
              ))}
              {done && n.kind !== 'decision' && <path d={`M${b.x + b.w - 15} ${b.y + 9} l3 3 l6 -6`} stroke={C.muted} strokeWidth={1.3} fill="none" />}
              {now && n.kind !== 'decision' && <Tag x={b.x + b.w + 4} y={b.y} text={n.note || 'now'} />}
              {!now && n.note && n.kind !== 'decision' && <text x={b.x + b.w} y={b.y - 5} textAnchor="end" className="sm">{n.note}</text>}
            </g>
          );
        })}
      </Canvas>
      {hasStatus && (
        <div className="sh-legend">
          <span><i className="lg now" />now</span><span><i className="lg done" />done</span><span><i className="lg next" />next</span>
          {c.nodes.some((n) => n.ref) && <span className="mu">click a step to find it on the map</span>}
        </div>
      )}
    </>
  );
}

export function BlockDiagram({ c }: { c: BlockContent }) {
  const g = useMemo(() => blockGeometry(c), [c]);
  const rp = useRefProps();
  const byId = useMemo(() => new Map(c.blocks.map((b) => [b.id, b])), [c]);
  return (
    <>
      <Canvas width={g.width} height={g.height} label="Block diagram">
        {g.groups.map((gr) => (
          <rect key={gr.id} x={gr.x} y={gr.y} width={gr.w} height={gr.h} rx={10} fill="rgba(255,255,255,.015)" stroke="#2a2a30" strokeDasharray="3 4" />
        ))}
        {g.edges.map((e) => {
          const hot = byId.get(e.from)?.now || byId.get(e.to)?.now;
          return <Edge key={e.index} e={e} colour={hot ? C.teal : C.muted} />;
        })}
        {g.groups.map((gr) => {
          const t = trimTo(gr.label, gr.w - 24);
          return (
            <g key={`cap-${gr.id}`}>
              <rect x={gr.x + 7} y={gr.y + 8} width={Math.min(gr.w - 14, textWidth(t.toUpperCase(), 10.5) * 1.12 + 10)} height={17} rx={4} fill={C.ground} />
              <text x={gr.x + 12} y={gr.y + 20} className="cap">{t}</text>
            </g>
          );
        })}
        {g.edges.map((e) => <EdgeLabel key={`l${e.index}`} e={e} />)}
        {c.blocks.map((b) => {
          const n = g.nodes[b.id];
          if (!n) return null;
          return (
            <g key={b.id} {...rp(b.ref)}>
              <title>{b.label}{b.detail ? ` · ${b.detail}` : ''}</title>
              <rect className="shape" x={n.x} y={n.y} width={n.w} height={n.h} rx={8} fill={b.now ? C.tealFill : C.card} stroke={b.now ? C.teal : b.external ? C.faint : C.line} strokeWidth={b.now ? 1.6 : 1} strokeDasharray={b.external ? '4 3' : undefined} />
              {n.lines.map((l, i) => <text key={i} x={n.x + 11} y={n.y + 21 + i * 15} className={b.now ? 'tn' : 'tx'} fontWeight={600}>{l}</text>)}
              {n.detail && <text x={n.x + 11} y={n.y + 21 + n.lines.length * 15 + 2} className="sm">{n.detail}</text>}
              {b.now && <Tag x={n.x + n.w} y={n.y} text="now" />}
            </g>
          );
        })}
      </Canvas>
      {(c.blocks.some((b) => b.now) || c.blocks.some((b) => b.external) || c.blocks.some((b) => b.ref)) && (
        <div className="sh-legend">
          {c.blocks.some((b) => b.now) && <span><i className="lg now" />being changed now</span>}
          {c.blocks.some((b) => b.external) && <span><i className="lg next" />outside this project</span>}
          {c.blocks.some((b) => b.ref) && <span className="mu">blocks are linked to the map: click to fly there</span>}
        </div>
      )}
    </>
  );
}

function trimTo(s: string, w: number) {
  let t = s;
  while (t.length > 3 && textWidth(t.toUpperCase(), 10.5) * 1.1 > w) t = t.slice(0, -2) + '…';
  return t;
}
