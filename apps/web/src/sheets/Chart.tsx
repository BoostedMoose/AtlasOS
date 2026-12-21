// Chart renderer: line, bar and stacked bar as SVG sized to its container, with axes, the last value
// on each line, and values on hover or tap.
import { useState, type PointerEvent } from 'react';
import { useWidth } from './Canvas.tsx';
import { fmtNum, labelStride, niceTicks, SERIES_COLOURS, stack, valueRange } from './chart.ts';
import { monoWidth } from './measure.ts';
import { useRefProps } from './RefLink.tsx';
import type { Chart, ChartContent } from './types.ts';

export function ChartSheet({ c }: { c: ChartContent }) {
  return <div className="sh-charts">{c.charts.map((ch, i) => <OneChart key={i} c={ch} />)}</div>;
}

function OneChart({ c }: { c: Chart }) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);
  const rp = useRefProps();
  const W = Math.max(260, width || 600), H = W < 480 ? 190 : 220;
  const [lo, hi] = valueRange(c);
  const integer = c.series.every((s) => s.values.every((v) => v === null || Number.isInteger(v)));
  const t = niceTicks(lo, hi, H < 200 ? 3 : 4, integer);
  const unit = c.unit ?? '';
  const tick = (v: number) => `${fmtNum(v)}${unit}`;
  const l = Math.max(...t.ticks.map((v) => monoWidth(tick(v)))) + 12;
  const lastLabels = c.type === 'line' ? c.series.map((s) => { const v = [...s.values].reverse().find((x) => x !== null); return v == null ? '' : tick(v); }) : [];
  const r = c.type === 'line' ? Math.max(16, ...lastLabels.map((s) => monoWidth(s) + 14)) : 12;
  const top = 10, bottom = 24;
  const n = c.x.length;
  const plotW = W - l - r, plotH = H - top - bottom;
  const band = plotW / Math.max(1, n);
  const X = (i: number) => (c.type === 'line' ? l + (n > 1 ? (plotW * i) / (n - 1) : plotW / 2) : l + band * (i + 0.5));
  const Y = (v: number) => top + plotH * (1 - (v - t.min) / (t.max - t.min || 1));
  const stride = labelStride(n, plotW, Math.max(...c.x.map((x) => monoWidth(x))));
  const stacked = c.type === 'stacked' ? stack(c) : null;

  const pick = (e: PointerEvent<SVGRectElement>) => {
    const box = (e.currentTarget.ownerSVGElement ?? e.currentTarget).getBoundingClientRect();
    const x = ((e.clientX - box.left) / box.width) * W;
    const i = c.type === 'line' ? Math.round(((x - l) / plotW) * (n - 1)) : Math.floor((x - l) / band);
    setHover(Math.max(0, Math.min(n - 1, i)));
  };

  const tipLeft = hover === null ? 0 : Math.min(Math.max(X(hover) / W, 0.12), 0.88);
  return (
    <div className="sh-chart" ref={ref}>
      <div className="sh-cht">
        <span className="t">{c.title}</span>
        <span className="lg">
          {c.series.map((s, i) => (
            <span key={i} {...rp(s.ref)}><i style={{ background: SERIES_COLOURS[i % SERIES_COLOURS.length] }} />{s.name}</span>
          ))}
        </span>
      </div>
      <div className="sh-chart-plot">
        <svg width={W} height={H} viewBox={`0 0 ${W} ${H}`} className="sh-svg" role="img" aria-label={c.title ?? 'Chart'}>
          {t.ticks.map((v) => (
            <g key={v}>
              <path d={`M${l} ${Y(v).toFixed(1)} H${W - r}`} stroke={v === 0 && t.min < 0 ? '#36363d' : '#2a2a30'} />
              <text x={l - 8} y={Y(v) + 4} textAnchor="end" className="sm">{tick(v)}</text>
            </g>
          ))}
          {c.x.map((x, i) => (x && i % stride === 0 ? <text key={i} x={X(i)} y={H - 7} textAnchor="middle" className="sm">{x}</text> : null))}
          {hover !== null && <path d={`M${X(hover)} ${top} V${top + plotH}`} stroke="#61d1c2" strokeOpacity={0.5} />}
          {c.series.map((s, si) => {
            const col = SERIES_COLOURS[si % SERIES_COLOURS.length];
            if (c.type === 'line') {
              const segs: string[] = [];
              let d = '';
              s.values.forEach((v, i) => {
                if (v === null) { if (d) segs.push(d); d = ''; return; }
                d += `${d ? ' L' : 'M'}${X(i).toFixed(1)} ${Y(v).toFixed(1)}`;
              });
              if (d) segs.push(d);
              const li = s.values.map((v, i) => (v === null ? -1 : i)).filter((i) => i >= 0).pop();
              return (
                <g key={si}>
                  {segs.map((p, k) => <path key={k} d={p} fill="none" stroke={col} strokeWidth={2} strokeLinejoin="round" />)}
                  {li !== undefined && (
                    <>
                      <circle cx={X(li)} cy={Y(s.values[li]!)} r={3.5} fill={col} />
                      <text x={X(li) + 8} y={Y(s.values[li]!) + 4} className="sm" style={{ fill: col }}>{lastLabels[si]}</text>
                    </>
                  )}
                  {hover !== null && s.values[hover] !== null && <circle cx={X(hover)} cy={Y(s.values[hover]!)} r={4} fill="#0e0e11" stroke={col} strokeWidth={2} />}
                </g>
              );
            }
            const k = c.series.length;
            const bw = c.type === 'stacked' ? band * 0.62 : (band * 0.72) / k;
            return (
              <g key={si}>
                {s.values.map((v, i) => {
                  if (v === null) return null;
                  const [a, b] = stacked ? [stacked[si][i].y0, stacked[si][i].y1] : [Math.min(0, v), Math.max(0, v)];
                  const x = stacked ? X(i) - bw / 2 : X(i) - (bw * k) / 2 + si * bw;
                  const y = Y(b), h = Math.max(0, Y(a) - Y(b));
                  return <rect key={i} x={x + 0.5} y={y} width={Math.max(1, bw - (stacked ? 1 : 2))} height={h} rx={stacked ? 1 : 2} fill={col} opacity={hover === null || hover === i ? 1 : 0.55} />;
                })}
              </g>
            );
          })}
          <rect x={l} y={top} width={plotW} height={plotH} fill="transparent" onPointerMove={pick} onPointerDown={pick} onPointerLeave={(e) => { if (e.pointerType === 'mouse') setHover(null); }} />
        </svg>
        {hover !== null && (
          <div className="sh-tip" style={{ left: `${tipLeft * 100}%` }}>
            <b>{c.x[hover] || `#${hover + 1}`}</b>
            {c.series.map((s, i) => (
              <span key={i}><i style={{ background: SERIES_COLOURS[i % SERIES_COLOURS.length] }} />{s.name}<em>{s.values[hover] === null ? '–' : tick(s.values[hover]!)}</em></span>
            ))}
            {c.type === 'stacked' && <span className="sum">total<em>{tick(c.series.reduce((a, s) => a + (s.values[hover] ?? 0), 0))}</em></span>}
          </div>
        )}
      </div>
    </div>
  );
}
