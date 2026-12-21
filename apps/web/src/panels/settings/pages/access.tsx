// Access: password, signed-in devices, the names AtlasOS may be opened under, HTTPS and port.
import { useState } from 'react';
import { api, connect } from '../../../state.ts';
import { useAction, useHas, useSectionDraft, useSettings } from '../model.ts';
import type { FieldState } from '../model.ts';
import {
  Button, Card, ConfirmButton, Dot, Field, ListEditor, Note, NumberInput, Outcome, Page, SaveBar, Switch, Tag, TextInput, Unavailable,
} from '../ui.tsx';
import { ago } from '../words.ts';

const MIN = 8;
type Device = { id: string; label?: string; ip?: string; lastSeen?: number; created?: number; current?: boolean };

export function AccessPage() {
  const server = useSectionDraft('server');
  const data = useSettings((s) => s.data);
  const hosts = server.field<string[]>(['allowedHosts']);
  const https = server.field<boolean>(['https']);
  const httpsPort = server.field<number>(['httpsPort']);
  const port = server.field<number>(['port']);
  const bind = server.field<string>(['host']);
  const fileServer = (data?.file.server ?? {}) as Record<string, unknown>;
  const [restart, setRestart] = useState(false);

  const save = async () => {
    const before = JSON.stringify([fileServer.port, fileServer.https, fileServer.httpsPort, fileServer.host]);
    if (await server.save()) {
      const after = useSettings.getState().data?.file.server as Record<string, unknown> | undefined;
      if (JSON.stringify([after?.port, after?.https, after?.httpsPort, after?.host]) !== before) setRestart(true);
    }
  };

  const machineName = data?.value.machine.name ?? 'this computer';
  return (
    <Page title="Access" intro="Who can open AtlasOS, and how. It is reachable in your home network and through your VPN, always behind the password.">
      <PasswordCard />
      <DevicesCard />

      <Card title="Connection">
        <Field label="Further names for this server" field={hosts as FieldState<unknown>}
          help={`Needed only when you open AtlasOS under a name other than ${machineName} or its address, for example the name your VPN gives it.`}>
          <ListEditor items={hosts.value ?? []} onChange={hosts.change} placeholder="e.g. atlas.home or workstation.tailnet.ts.net" />
        </Field>
        <Field label="Reachable from" field={bind as FieldState<unknown>}>
          <Switch checked={bind.value !== '127.0.0.1' && bind.value !== 'localhost'} onChange={(v) => bind.change(v ? '0.0.0.0' : '127.0.0.1')}
            label="Other devices in the network"
            help="Off: only this computer can open AtlasOS. Takes effect after a restart." />
        </Field>
        <Field label="HTTPS" field={https as FieldState<unknown>}>
          <Switch checked={!!https.value} onChange={https.change} label="Also serve over HTTPS"
            help="Needed for notifications and for installing AtlasOS as an app on the phone. The certificate is made by AtlasOS itself, so each browser warns once per device; accept it there. Takes effect after a restart." />
        </Field>
        {https.value && (
          <Field label="HTTPS port" field={httpsPort as FieldState<unknown>}
            help={<>Then open <span className="font-mono text-text-2">https://{location.hostname}:{httpsPort.value}</span></>}>
            <NumberInput value={httpsPort.value} onChange={httpsPort.change} min={1} max={65535} />
          </Field>
        )}
        <Field label="Port" field={port as FieldState<unknown>} help="The address ends in this number. Takes effect after a restart; bookmarks on your devices must change with it.">
          <NumberInput value={port.value} onChange={port.change} min={1} max={65535} />
        </Field>
        {restart && <Note level="warn">Saved. Restart AtlasOS (close its window and start it again) for the new port or HTTPS setting to apply.</Note>}
        <SaveBar dirty={server.dirty} saving={server.saving} onSave={() => void save()} onDiscard={server.discard} />
      </Card>

      <RestartCard />
    </Page>
  );
}

function RestartCard() {
  const restart = useAction<{ restarting?: boolean }>('server.restart');
  const [sent, setSent] = useState(false);
  return (
    <Card title="Restart">
      {!restart.available ? <Unavailable /> : (
        <>
          <p className="m-0 text-[12.5px] leading-snug text-muted">
            Stops AtlasOS and starts it again, for example after a new module was accepted or a port was changed. It works when AtlasOS was started with start.cmd or start.sh; started by hand, it only stops.
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <ConfirmButton
              label="Restart AtlasOS"
              confirm="Restart now? This page reconnects on its own."
              busy={restart.busy}
              onConfirm={() => void restart.run().then((r) => { if (r !== undefined) setSent(true); })}
            />
          </div>
          {sent && <Note>AtlasOS is restarting. This page reconnects when it is back.</Note>}
          {restart.error && <Note level="bad">{restart.error}</Note>}
        </>
      )}
    </Card>
  );
}

function PasswordCard() {
  const change = useAction<{ ok?: boolean; signedOut?: number }>('access.changePassword');
  const [old, setOld] = useState('');
  const [next, setNext] = useState('');
  const [again, setAgain] = useState('');
  const short = next.length > 0 && next.length < MIN;
  const differ = again.length > 0 && again !== next;
  const ready = old && next.length >= MIN && next === again;
  return (
    <Card title="Password">
      {!change.available ? <Unavailable /> : (
        <form
          className="flex flex-col gap-3"
          onSubmit={async (e) => {
            e.preventDefault();
            if (!ready) return;
            if (await change.run({ old, new: next })) { setOld(''); setNext(''); setAgain(''); }
          }}
        >
          <input type="text" name="username" autoComplete="username" value="AtlasOS" readOnly hidden />
          <Field label="Current password">
            <TextInput type="password" autoComplete="current-password" value={old} onChange={setOld} />
          </Field>
          <Field label="New password" help={short ? `At least ${MIN} characters.` : undefined}>
            <TextInput type="password" autoComplete="new-password" minLength={MIN} value={next} onChange={setNext} />
          </Field>
          <Field label="New password again" help={differ ? 'The two do not match yet.' : undefined}>
            <TextInput type="password" autoComplete="new-password" value={again} onChange={setAgain} />
          </Field>
          <div className="flex flex-wrap items-center gap-3">
            <Button kind="pri" type="submit" disabled={!ready} busy={change.busy}>Change password</Button>
            {change.error && <span className="text-[12.5px] text-bad">{change.error}</span>}
            {change.result && !change.busy && (
              <Outcome ok>
                Password changed.{change.result.signedOut ? ` ${change.result.signedOut} other ${change.result.signedOut === 1 ? 'device was' : 'devices were'} signed out.` : ''}
              </Outcome>
            )}
          </div>
        </form>
      )}
    </Card>
  );
}

function DevicesCard() {
  const list = useAction<Device[]>('access.devices', true);
  const revoke = useAction('access.revoke');
  const canLogout = useHas('access.devices');
  const [out, setOut] = useState(false);
  return (
    <Card title="Signed-in devices" right={list.available && <Button kind="ghost" small busy={list.busy} onClick={() => void list.run()}>Refresh</Button>}>
      {!list.available && <Unavailable />}
      {list.error && <Note level="bad">{list.error}</Note>}
      {revoke.error && <Note level="bad">{revoke.error}</Note>}
      <div className="flex flex-col gap-1.5">
        {(list.result ?? []).map((d) => (
          <div key={d.id} className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-[10px] border border-line bg-ground px-3 py-2">
            <Dot tone={d.current ? 'teal' : 'idle'} />
            <span className="min-w-0 flex-1">
              <span className="flex items-center gap-2 text-[13px] font-semibold text-text">{d.label ?? 'Browser'}{d.current && <Tag tone="teal">this device</Tag>}</span>
              <span className="block font-mono text-[11.5px] text-muted">{d.ip ?? 'unknown address'} · last used {ago(d.lastSeen)}</span>
            </span>
            {revoke.available && (
              <ConfirmButton
                label="Sign out"
                confirm={d.current ? 'Sign out here?' : 'Sign this device out?'}
                busy={revoke.busy}
                onConfirm={async () => {
                  if (await revoke.run({ id: d.id }) === undefined) return;
                  if (d.current) void connect();
                  else void list.run();
                }}
              />
            )}
          </div>
        ))}
      </div>
      {canLogout && (
        <div>
          <Button kind="ghost" busy={out} onClick={async () => {
            setOut(true);
            try { await api('/api/access/logout', {}); } catch { /* signed out anyway */ }
            setOut(false);
            void connect();
          }}>Sign out on this device</Button>
        </div>
      )}
    </Card>
  );
}
