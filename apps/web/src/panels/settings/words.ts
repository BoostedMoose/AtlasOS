// The words Settings uses for settings that need explaining, in one place.
import type { Option } from './ui.tsx';
import type { Zone } from './model.ts';

export const ZONES: Option<Zone>[] = [
  { value: 'read', label: 'Read only', help: 'Agents may read here but never change anything.' },
  { value: 'work', label: 'Work', help: 'Agents may edit inside the project they were given.' },
  { value: 'request', label: 'On request', help: 'Agents touch this only when you name it in the task.' },
];

export const zoneName = (z: string | undefined) => ZONES.find((o) => o.value === z)?.label ?? 'Not set';

export const KINDS: Option<'projects' | 'files'>[] = [
  { value: 'projects', label: 'Projects', help: 'Every folder inside is a project: code, repositories, builds.' },
  { value: 'files', label: 'Files', help: 'Documents, media or data, shown as folders.' },
];

export const CLAUDE_MODELS = [
  { value: '', label: 'Claude Code’s own default' },
  { value: 'opus', label: 'Opus (most capable)' },
  { value: 'sonnet', label: 'Sonnet (balanced)' },
  { value: 'haiku', label: 'Haiku (fast, light on limits)' },
];

export const ago = (ms: number | undefined) => {
  if (!ms) return 'never';
  const s = Math.max(0, (Date.now() - ms) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return `${Math.round(s / 86400)} d ago`;
};

const LANGUAGES = [
  { value: 'de', label: 'Deutsch' }, { value: 'en', label: 'English' }, { value: 'fr', label: 'Français' },
  { value: 'es', label: 'Español' }, { value: 'it', label: 'Italiano' }, { value: 'nl', label: 'Nederlands' },
];
/** the languages to choose from, and the one the file names if it is another */
export const languagesWith = (own: string | undefined) => (own && !LANGUAGES.some((l) => l.value === own) ? [...LANGUAGES, { value: own, label: own }] : LANGUAGES);
