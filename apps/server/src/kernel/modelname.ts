// Model names Atlas comes up with. It knows them from its training, so they may be outdated or invented; what counts is
// what the provider offers now. The owner's own choice is not touched.
import type { ModelChoice } from '@atlas/protocol';
import type { Services } from './services.ts';

type Use = <K extends keyof Services>(name: K) => Services[K] | undefined;
type Offer = Pick<ModelChoice, 'id' | 'name'>;

/** "claude-opus-4-5-20251101", "Opus 4.5" and "opus 4.5 [1m]" are the same model */
const words = (s: string) => s.toLowerCase().replace(/\[[^\]]*\]/g, ' ').replace(/-20\d{6}\b/g, ' ').split(/[^a-z0-9]+/).filter((w) => w && w !== 'claude');

/** The offered model that is meant (`same`), or the nearest one: the family's first in the list, which is its current one. */
export function pickModel<T extends Offer>(want: string, offered: T[]): { model: T; same: boolean } | undefined {
  const exact = offered.find((m) => m.id.toLowerCase() === want.trim().toLowerCase());
  if (exact) return { model: exact, same: true };
  const asked = words(want);
  const key = asked.join(' ');
  if (!key) return undefined;
  const same = offered.find((m) => words(m.id).join(' ') === key || words(m.name).join(' ') === key);
  if (same) return { model: same, same: true };
  const family = asked.filter((w) => /^[a-z]{3,}$/.test(w));
  const shared = (m: T) => { const has = new Set([...words(m.id), ...words(m.name)]); return family.filter((w) => has.has(w)).length; };
  const most = Math.max(0, ...offered.map(shared));
  const near = most ? offered.find((m) => shared(m) === most) : undefined;
  return near && { model: near, same: false };
}

/** What a provider offers now; empty when it does not say. */
export async function offeredModels(use: Use, provider: string): Promise<Offer[]> {
  try {
    if (provider === 'claude') return (await use('localModel')?.claudeModels?.()) ?? [];
    if (provider === 'codex') return (await use('codexChat')?.models())?.models ?? [];
    const info = use('localModel')?.info?.();
    return [...new Set([info?.model, ...(info?.models ?? [])])].filter((x): x is string => !!x).map((id) => ({ id, name: id.split(/[\\/]/).pop()! }));
  } catch { return []; }
}

/** The model to use for a name from Atlas. Without a `model` the provider's default is right; `note` says what was changed. */
export async function fitModel(use: Use, provider: string, want: string): Promise<{ model?: string; note?: string }> {
  const offered = await offeredModels(use, provider);
  if (!offered.length) return { model: want };
  const hit = pickModel(want, offered);
  if (hit?.same) return { model: hit.model.id };
  return {
    ...(hit ? { model: hit.model.id } : {}),
    note: `There is no model "${want}" here; ${hit ? `"${hit.model.id}" (${hit.model.name})` : 'the default'} is used instead. Available: ${offered.map((m) => m.id).join(', ')}.`,
  };
}
