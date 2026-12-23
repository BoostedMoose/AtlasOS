// Storage: what AtlasOS keeps on the disk, how much each thing takes, and how long runs are kept.
import { useEffect } from 'react';
import { fmtSize } from '../../../ui/index.tsx';
import { useAction, useSectionDraft } from '../model.ts';
import type { FieldState } from '../model.ts';
import { ActionButton, Card, Field, Note, NumberInput, Page, SaveBar, Spinner, Unavailable } from '../ui.tsx';

interface Usage {
  parts: { id: string; name: string; about: string; bytes: number; count: number | null; cleans: boolean }[];
  data: { path: string; bytes: number; spare: number };
  keep: { observedDays: number; ownDays: number };
}
interface Cleaned { removed: { id: string; name: string; count: number }[]; freed: number }

const said = (r: Cleaned) => {
  const what = r.removed.map((x) => `${x.name} (${x.count.toLocaleString('en')})`).join(', ');
  return `${what ? `Removed: ${what}.` : 'Nothing was past its time.'}${r.freed ? ` The database gave back ${fmtSize(r.freed)}.` : ''}`;
};

function UsageCard() {
  const usage = useAction<Usage>('storage.usage', true);
  const clean = useAction<Cleaned>('storage.clean');
  const u = usage.result;
  const parts = u ? [...u.parts].filter((p) => p.bytes || p.count).sort((a, b) => b.bytes - a.bytes) : [];
  useEffect(() => { if (clean.result) void usage.run(); }, [clean.result]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <Card title="What takes space" anchor="storage.usage" right={usage.busy && <Spinner />}>
      {!usage.available ? <Unavailable /> : (
        <>
          <ul className="m-0 list-none p-0">
            {parts.map((p) => (
              <li key={p.id} className="flex items-start gap-3 border-b border-line py-2.5 first:pt-0 last:border-b-0">
                <span className="min-w-0 flex-1">
                  <span className="block text-[13px] font-semibold text-text">{p.name}{p.count ? <span className="font-normal text-muted"> · {p.count.toLocaleString('en')}</span> : null}</span>
                  <span className="block text-[12.5px] leading-snug text-muted">{p.about}</span>
                </span>
                <span className="shrink-0 font-mono text-[12.5px] tabular-nums text-text-2">{fmtSize(p.bytes)}</span>
              </li>
            ))}
          </ul>
          {u && (
            <div className="text-[12px] leading-snug text-muted">
              The data folder holds {fmtSize(u.data.bytes)} altogether, database and logs included: <span className="font-mono break-all">{u.data.path}</span>
            </div>
          )}
          {usage.error && <Note level="bad">{usage.error}</Note>}
          <div className="flex flex-wrap items-center gap-2">
            <ActionButton run={clean} label="Clean up now" busyLabel="Cleaning up…" />
            <span className="text-[12px] text-muted">Removes only what is past the times below. AtlasOS does this by itself every few hours.</span>
          </div>
          {clean.result && <Note level="ok">{said(clean.result)}</Note>}
          {clean.error && <Note level="bad">{clean.error}</Note>}
        </>
      )}
    </Card>
  );
}

function KeepCard() {
  const d = useSectionDraft('storage');
  const own = d.field<number>(['ownDays']);
  const observed = d.field<number>(['observedDays']);
  return (
    <>
      <Card title="How long runs are kept" anchor="storage.keep">
        <Field label="Runs AtlasOS started (days)" field={own as FieldState<unknown>}>
          <NumberInput value={own.value} onChange={own.change} min={0} max={3650} />
        </Field>
        <Field label="Runs seen from outside, in VS Code or a terminal (days)" field={observed as FieldState<unknown>}>
          <NumberInput value={observed.value} onChange={observed.change} min={0} max={3650} />
        </Field>
        <div className="text-[12px] leading-snug text-muted">
          Counted from when a run last did something; 0 keeps it for ever. After that its steps and pictures go. The entry in the list and the task report in the project stay.
          The conversation with Atlas and settled questions follow the first number. Chats stay until you delete them.
        </div>
      </Card>
      <SaveBar dirty={d.dirty} saving={d.saving} onSave={() => void d.save()} onDiscard={d.discard} />
    </>
  );
}

export function StoragePage() {
  return (
    <Page title="Storage" intro="What AtlasOS keeps on this computer. Old runs lose their steps by themselves; you can delete a single run or chat in History.">
      <UsageCard />
      <KeepCard />
    </Page>
  );
}
