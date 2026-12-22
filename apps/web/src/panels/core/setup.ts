// How Atlas answers: on which model, and whether it reasons first. The server's settings, shared by every view of the conversation.
import { useEffect } from 'react';
import { create } from 'zustand';
import { act, onEvent, useAtlas } from '../../state.ts';
import { call } from '../../ui/actions.ts';
import type { ModelChoice } from '../../ui/models.tsx';

interface CoreSetup { think: boolean; model: ModelChoice }
interface Config { value?: { core?: { provider?: string; fallbackModel?: string; think?: boolean }; providers?: { local?: { model?: string } } } }

const useStore = create<{ setup: CoreSetup | null }>(() => ({ setup: null }));

const load = () => act<Config>('config.get').then((c) => {
  const core = c?.value?.core;
  if (!core) return;
  const provider = core.provider ?? 'local';
  useStore.setState({ setup: { think: !!core.think, model: { provider, model: (provider === 'claude' ? core.fallbackModel : c.value?.providers?.local?.model) || undefined } } });
}).catch(() => { /* the controls stay hidden until the settings are known */ });

let following = false;

/** null while unknown */
export function useCoreSetup() {
  const setup = useStore((s) => s.setup);
  const online = useAtlas((s) => s.connection === 'online');
  useEffect(() => {
    if (!online) return;
    if (!following) {
      following = true;
      onEvent((e) => { if (e.type === 'config.changed') void load(); });
    }
    void load();
  }, [online]);
  const change = (next: CoreSetup, action: string, params: Record<string, unknown>) => {
    useStore.setState({ setup: next }); // shown at once; the server's word replaces it
    call(action, params).catch(() => undefined).finally(() => void load());
  };
  return {
    setup,
    setThink: (on: boolean) => { if (setup) change({ ...setup, think: on }, 'core.think', { on }); },
    setModel: (model: ModelChoice) => { if (setup) change({ ...setup, model }, 'core.model', { provider: model.provider, ...(model.model && model.provider === 'claude' ? { model: model.model } : {}) }); },
  };
}
