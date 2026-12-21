// Subscription limits as gauges. Two sources, both only while an AtlasOS session runs:
// - `rate_limit_event` messages of the Agent SDK: utilization as a fraction 0..1, resetsAt in epoch seconds
//   (seen with Claude Code 2.1.312), for the window named in rateLimitType and, in `unifiedWindows`, for all;
// - the SDK's experimental usage request (the data behind /usage: 5-hour and 7-day utilization in percent),
//   asked at most every two minutes while a session runs.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import type { LimitGauge } from '@atlas/protocol';

const WINDOWS: Record<string, string> = { five_hour: '5h', seven_day: 'week' };

/** Seconds or milliseconds since the epoch, or an ISO string, as milliseconds. */
export function toMs(v: unknown): number | undefined {
  if (typeof v === 'number' && Number.isFinite(v) && v > 0) return v < 1e12 ? v * 1000 : v;
  if (typeof v === 'string') { const t = Date.parse(v); return Number.isFinite(t) ? t : undefined; }
  return undefined;
}

/** utilization as reported (a fraction 0..1 in rate-limit events) in percent */
export function fractionToPct(v: unknown): number | null {
  if (typeof v !== 'number' || !Number.isFinite(v)) return null;
  return Math.round(Math.min(1, Math.max(0, v)) * 1000) / 10;
}

export class Limits {
  private gauges = new Map<string, LimitGauge>();
  private file: string;
  private publish: (g: LimitGauge[]) => void;

  constructor(file: string, publish: (g: LimitGauge[]) => void) {
    this.file = file;
    this.publish = publish;
    try {
      if (existsSync(file)) for (const g of JSON.parse(readFileSync(file, 'utf8')) as LimitGauge[]) if (g?.window) this.gauges.set(g.window, g);
    } catch { /* a broken cache file is just ignored */ }
    if (this.gauges.size) publish(this.list());
  }

  list(): LimitGauge[] {
    return [...this.gauges.values()].sort((a, b) => a.window.localeCompare(b.window));
  }

  private set(window: string, usedPct: number | null, resetsAt: number | undefined, seenAt: number) {
    const old = this.gauges.get(window);
    const g: LimitGauge = { provider: 'claude', window, usedPct: usedPct ?? old?.usedPct ?? null, seenAt };
    const r = resetsAt ?? (old?.resetsAt && old.resetsAt > seenAt ? old.resetsAt : undefined);
    if (r) g.resetsAt = r;
    this.gauges.set(window, g);
  }

  private save() {
    const list = this.list();
    this.publish(list);
    try { writeFileSync(this.file, JSON.stringify(list)); } catch { /* the cache is optional */ }
  }

  /**
   * SDKRateLimitInfo from a rate_limit_event. The typed fields describe the one window the event is about;
   * Claude Code 2.1 also sends `unifiedWindows` (not in the SDK types) with every window, which is used when present.
   */
  fromRateLimit(info: Record<string, unknown>, now = Date.now()): boolean {
    const windows: Record<string, Record<string, unknown>> = {};
    const type = String(info.rateLimitType ?? '');
    if (WINDOWS[type]) windows[type] = info;
    const unified = info.unifiedWindows;
    if (unified && typeof unified === 'object') {
      for (const key of Object.keys(WINDOWS)) {
        const w = (unified as Record<string, unknown>)[key];
        if (w && typeof w === 'object') windows[key] = w as Record<string, unknown>;
      }
    }
    let changed = false;
    for (const [key, w] of Object.entries(windows)) {
      let pct = fractionToPct(w.utilization);
      if (pct === null && w.status === 'rejected') pct = 100;
      if (pct === null && !w.resetsAt) continue;
      this.set(WINDOWS[key], pct, toMs(w.resetsAt), now);
      changed = true;
    }
    if (changed) this.save();
    return changed;
  }

  /** rate_limits of the SDK's usage answer (utilization already in percent, resets_at ISO). */
  fromUsage(rateLimits: Record<string, unknown> | null | undefined, now = Date.now()): boolean {
    if (!rateLimits) return false;
    let changed = false;
    for (const [key, window] of Object.entries(WINDOWS)) {
      const w = rateLimits[key] as { utilization?: number | null; utilization_precise?: number | null; resets_at?: string | null } | null | undefined;
      if (!w) continue;
      const pct = typeof w.utilization_precise === 'number' ? w.utilization_precise : typeof w.utilization === 'number' ? w.utilization : null;
      if (pct === null && !w.resets_at) continue;
      this.set(window, pct === null ? null : Math.round(pct * 10) / 10, toMs(w.resets_at), now);
      changed = true;
    }
    if (changed) this.save();
    return changed;
  }
}
