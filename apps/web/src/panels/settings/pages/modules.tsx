// Modules (part of Advanced): what the server loaded, and in plain words why a module did not start.
import { useAction } from '../model.ts';
import { Button, Card, Dot, Note, Tag } from '../ui.tsx';

type Loaded = { id: string; name: string; description?: string; ok: boolean; error?: string };

export function Modules() {
  const list = useAction<Loaded[]>('modules.list', true);
  const mods = list.result ?? [];
  const failed = mods.filter((m) => !m.ok);
  return (
    <Card
      title="Modules"
      anchor="advanced.modules"
      right={<Button kind="ghost" small busy={list.busy} onClick={() => void list.run()}>Refresh</Button>}
    >
      <p className="m-0 text-[12.5px] leading-snug text-muted">
        Every feature of AtlasOS is a module. One that fails to start does not stop the others.
        {list.result && ` ${mods.length} loaded${failed.length ? `, ${failed.length} did not start` : ', all running'}.`}
      </p>
      {list.error && <Note level="bad">{list.error}</Note>}
      {failed.map((m) => (
        <div key={m.id} className="flex flex-col gap-1 border-b border-line pb-2.5 last:border-b-0 last:pb-0">
          <span className="flex flex-wrap items-center gap-2 text-[13px] font-semibold text-text"><Dot tone="bad" />{m.name}<Tag tone="bad">did not start</Tag></span>
          <span className="text-[12.5px] leading-snug break-words text-text-2">{m.error ?? 'It failed without saying why.'}</span>
          <span className="text-[12px] text-muted">The rest of AtlasOS works without it. The server console shows the details.</span>
        </div>
      ))}
      {mods.filter((m) => m.ok).map((m) => (
        <div key={m.id} className="grid grid-cols-[10px_minmax(0,1fr)] gap-x-3 border-b border-line pb-2.5 last:border-b-0 last:pb-0">
          <span className="mt-[6px]"><Dot tone="ok" /></span>
          <span className="min-w-0">
            <span className="flex items-center gap-2 text-[13px] font-semibold text-text">{m.name}<Tag>{m.id}</Tag></span>
            {m.description && <span className="block text-[12.5px] leading-snug text-muted">{m.description}</span>}
          </span>
        </div>
      ))}
    </Card>
  );
}
