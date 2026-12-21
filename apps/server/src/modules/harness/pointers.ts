// Pointers to the charter in the user-level instruction files of Claude Code and Codex, so sessions
// started outside AtlasOS (VS Code, terminal) know the rules. Marked, idempotent, removable, with a backup.
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

export const BEGIN = '<!-- atlasos:pointer begin (added by AtlasOS; remove it with harness.removePointers) -->';
export const END = '<!-- atlasos:pointer end -->';

export function pointerTargets(home: string) {
  return [
    { id: 'claude', name: 'Claude Code', file: join(home, '.claude', 'CLAUDE.md') },
    { id: 'codex', name: 'Codex', file: join(home, '.codex', 'AGENTS.md') },
  ];
}

export function pointerText(input: { charter: string; skill: string; codex?: string }): string {
  const fwd = (p: string) => p.replace(/\\/g, '/');
  return [
    BEGIN,
    '## AtlasOS',
    '',
    `This machine runs AtlasOS. Its rules apply to every session, including this one: read \`${fwd(input.charter)}\` before you change anything, and follow it.`,
    'AtlasOS cannot enforce its policy on sessions it did not start, so keeping to the charter is up to you: ask before deleting, moving, pushing, publishing, installing system-wide or writing outside the project.',
    `Projects may carry a \`.atlas/\` folder: read \`.atlas/briefing/\` first. How to write briefing sections, sheets and task reports there: \`${fwd(input.skill)}\`${input.codex ? ` (Codex: \`${fwd(input.codex)}\`)` : ''}.`,
    END,
  ].join('\n');
}

const blockRe = () => new RegExp(`\\n*${escape(BEGIN)}[\\s\\S]*?${escape(END)}\\n?`, 'g');
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function backup(file: string, now: number) {
  if (!existsSync(file)) return undefined;
  const to = `${file}.atlas-backup-${new Date(now).toISOString().replace(/[:.]/g, '-')}`;
  copyFileSync(file, to);
  return to;
}

export interface PointerResult { id: string; name: string; file: string; state: 'added' | 'updated' | 'unchanged' | 'removed' | 'absent' | 'skipped'; backup?: string; note?: string }

/** Add or update the pointer block. A tool whose folder does not exist is skipped (not installed). */
export function installPointers(targets: { id: string; name: string; file: string }[], text: string, now = Date.now()): PointerResult[] {
  return targets.map((t) => {
    if (!existsSync(dirname(t.file))) return { ...t, state: 'skipped' as const, note: `${dirname(t.file)} does not exist (${t.name} seems not installed)` };
    const old = existsSync(t.file) ? readFileSync(t.file, 'utf8') : '';
    const has = old.includes(BEGIN);
    const next = has ? old.replace(blockRe(), (m) => (m.startsWith('\n') ? '\n\n' : '') + text + '\n') : (old.trimEnd() ? old.trimEnd() + '\n\n' : '') + text + '\n';
    if (next === old) return { ...t, state: 'unchanged' as const };
    const b = backup(t.file, now);
    mkdirSync(dirname(t.file), { recursive: true });
    writeFileSync(t.file, next);
    return { ...t, state: has ? 'updated' as const : 'added' as const, backup: b };
  });
}

export function removePointers(targets: { id: string; name: string; file: string }[], now = Date.now()): PointerResult[] {
  return targets.map((t) => {
    if (!existsSync(t.file)) return { ...t, state: 'absent' as const };
    const old = readFileSync(t.file, 'utf8');
    if (!old.includes(BEGIN)) return { ...t, state: 'absent' as const };
    const b = backup(t.file, now);
    const next = old.replace(blockRe(), '\n').replace(/^\n+/, '').replace(/\n{3,}/g, '\n\n').replace(/\n+$/, '\n');
    writeFileSync(t.file, next.trim() ? next : '');
    return { ...t, state: 'removed' as const, backup: b };
  });
}

export function pointerStatus(targets: { id: string; name: string; file: string }[]) {
  return targets.map((t) => ({ ...t, installed: existsSync(t.file) && readFileSync(t.file, 'utf8').includes(BEGIN) }));
}
