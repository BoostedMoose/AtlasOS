// Machines: this computer's name, and the other machines whose places and apps AtlasOS shows.
import { useState } from 'react';
import { saveSection, slugFor, useAction, useSaving, useSectionDraft, useSettings } from '../model.ts';
import type { MachineCfg } from '../model.ts';
import { Button, Card, ConfirmButton, Dot, Editor, Field, ItemRow, Note, Page, SaveBar, SaveText, TextInput } from '../ui.tsx';
import { ago } from '../words.ts';

export function MachinesPage() {
  const data = useSettings((s) => s.data);
  const [editing, setEditing] = useState<string | null>(null);
  const saving = useSaving();
  const self = useSectionDraft('machine');
  if (!data) return <Page title="Machines"><Note>Loading…</Note></Page>;
  const machines = data.value.machines;
  const write = (list: MachineCfg[], what: string) => saving.run(() => saveSection('machines', list), what);
  const name = self.field<string>(['name']);

  return (
    <Page
      title="Machines"
      intro="Other computers in your network whose folders and apps appear in AtlasOS. Their folders are reached through a mapped drive or a mount; add those under Folders."
      right={editing !== 'new' && <Button kind="pri" onClick={() => setEditing('new')}>Add machine</Button>}
    >
      {editing === 'new' && (
        <MachineEditor machines={machines} saving={saving} onCancel={() => setEditing(null)}
          onSave={async (m) => { if (await write([...machines, m], `${m.name} added`)) setEditing(null); }} />
      )}

      <Card title="Other machines" anchor="machines.others">
        {!machines.length && <p className="m-0 text-[13px] text-muted">None yet. Add one if your projects or apps live on another computer, too.</p>}
        <div className="flex flex-col gap-1.5">
          {machines.map((m) => editing === m.id ? (
            <MachineEditor key={m.id} initial={m} machines={machines} saving={saving} onCancel={() => setEditing(null)}
              uses={data.value.places.filter((p) => p.machine === m.id).length + data.value.apps.filter((a) => a.machine === m.id).length}
              onSave={async (next) => { if (await write(machines.map((x) => (x.id === m.id ? next : x)), `${next.name} saved`)) setEditing(null); }}
              onRemove={async () => { if (await write(machines.filter((x) => x.id !== m.id), `${m.name} removed`)) setEditing(null); }} />
          ) : <MachineRow key={m.id} machine={m} onEdit={() => setEditing(m.id)} />)}
        </div>
        {editing === null && <SaveText saving={saving} />}
      </Card>

      <Card title="This machine" anchor="machines.self">
        <Field label="Name" help="How this computer is called on the map." field={name}>
          <TextInput value={name.value} onChange={name.change} />
        </Field>
        <SaveBar dirty={self.dirty} saving={self.saving} onSave={() => void self.save()} onDiscard={self.discard} />
      </Card>
    </Page>
  );
}

/** Reachable: as the server last found it (machine.status), checked again on demand. */
function MachineRow({ machine, onEdit }: { machine: MachineCfg; onEdit: () => void }) {
  const check = useAction<{ reachable?: boolean | null; how?: string | null; checkedAt?: number | null; note?: string }>('machine.status', { machine: machine.id });
  const r = check.result;
  const reachable = check.error ? false : r?.reachable ?? undefined;
  const said = check.busy ? 'checking…'
    : reachable === undefined ? (check.available ? 'not checked yet' : 'unknown')
      : reachable ? `reachable${r?.checkedAt ? ` · checked ${ago(r.checkedAt)}` : ''}` : 'not reachable';
  return (
    <div className="flex flex-col gap-1">
      <ItemRow
        icon={<Dot tone={reachable === undefined ? 'idle' : reachable ? 'ok' : 'bad'} />}
        title={machine.name}
        sub={machine.host || 'no address'}
        onClick={onEdit}
        tags={<span className="text-[11.5px] text-muted">{said}</span>}
      >
        {check.available && <Button kind="ghost" small busy={check.busy} onClick={() => void check.run({ machine: machine.id })}>Check</Button>}
        <Button kind="ghost" small onClick={onEdit}>Edit</Button>
      </ItemRow>
      {(check.error || r?.note) && <p className={`m-0 pl-3 text-[12px] ${check.error ? 'text-bad' : 'text-muted'}`}>{check.error ?? r?.note}</p>}
    </div>
  );
}

function MachineEditor({ initial, machines, onSave, onCancel, onRemove, saving, uses = 0 }: {
  initial?: MachineCfg; machines: MachineCfg[]; onSave: (m: MachineCfg) => void; onCancel: () => void; onRemove?: () => void;
  saving: ReturnType<typeof useSaving>; uses?: number;
}) {
  const [name, setName] = useState(initial?.name ?? '');
  const [host, setHost] = useState(initial?.host ?? '');
  const others = machines.filter((m) => m.id !== initial?.id);
  return (
    <Editor
      title={initial ? `Edit ${initial.name}` : 'Add a machine'}
      footer={(
        <>
          <Button kind="pri" disabled={!name.trim()} busy={saving.state === 'busy'} onClick={() => onSave({
            id: initial?.id ?? slugFor(name, others.map((m) => m.id)), name: name.trim(), ...(host.trim() ? { host: host.trim() } : {}),
          })}>{initial ? 'Save machine' : 'Add machine'}</Button>
          <Button kind="ghost" onClick={onCancel}>Cancel</Button>
          <SaveText saving={saving} />
          {onRemove && (
            <span className="ml-auto">
              <ConfirmButton label="Remove" busy={saving.state === 'busy'} onConfirm={onRemove}
                confirm={uses ? `${uses} ${uses === 1 ? 'place or app uses' : 'places and apps use'} it; they stay, without a machine.` : 'Remove this machine?'} />
            </span>
          )}
        </>
      )}
    >
      <Field label="Name"><TextInput value={name} onChange={setName} placeholder="e.g. Devserver" /></Field>
      <Field label="Address" help="Its name or IP address in your network, used to check that it is up and to open its apps.">
        <TextInput value={host} onChange={setHost} mono placeholder="192.168.100.181 or devserver.local" />
      </Field>
    </Editor>
  );
}
