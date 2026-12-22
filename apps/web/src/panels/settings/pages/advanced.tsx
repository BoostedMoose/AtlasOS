// Advanced: starting with the computer, restarting AtlasOS, the settings file, and the modules.
import { useState } from 'react';
import { useAtlas } from '../../../state.ts';
import { saveSection, useAction, useHas, useSaving, useSettings } from '../model.ts';
import { Card, ConfirmButton, Note, Page, Spinner, SaveText, Switch, Unavailable } from '../ui.tsx';
import { SettingsFile } from './file.tsx';
import { Modules } from './modules.tsx';

export function AdvancedPage() {
  return (
    <Page title="Advanced" intro="Start AtlasOS with the computer, restart it, look at the settings file, or see which modules run.">
      <AutostartCard />
      <TrayCard />
      <RestartCard />
      <SettingsFile />
      <Modules />
    </Page>
  );
}

interface Autostart { available: boolean; reason?: string; enabled: boolean; when?: 'login' | 'boot'; note?: string }

function AutostartCard() {
  const status = useAction<Autostart>('autostart.status', true);
  const set = useAction<Autostart>('autostart.set');
  const s = set.result ?? status.result;
  const error = set.error ?? status.error;
  return (
    <Card title="Start with the computer" anchor="advanced.autostart" right={set.busy && <Spinner />}>
      {!status.available ? <Unavailable /> : (
        <>
          {s && (
            <Switch
              checked={s.enabled}
              disabled={!s.available || set.busy}
              onChange={(on) => void set.run({ on })}
              label="Start AtlasOS with this computer"
              help={s.when === 'boot'
                ? 'It starts with the computer, before anyone signs in. Takes effect at once.'
                : 'It starts as soon as you sign in to this computer; on Windows without a window, its messages go to data/server.log. Until then other devices cannot reach it. Takes effect at once.'}
            />
          )}
          {s?.reason && <Note>{s.reason}</Note>}
          {s?.note && <Note level="warn">{s.note}</Note>}
          {error && <Note level="bad">{error}</Note>}
        </>
      )}
    </Card>
  );
}

function TrayCard() {
  const here = useHas('tray.status');
  const on = useSettings((s) => s.data?.value.desktop?.trayIcon);
  const saving = useSaving();
  if (!here || on === undefined) return null;
  return (
    <Card title="Icon next to the clock" anchor="advanced.tray" right={<SaveText saving={saving} />}>
      <Switch
        checked={on}
        disabled={saving.state === 'busy'}
        onChange={(v) => void saving.run(() => saveSection('desktop', { trayIcon: v }))}
        label="Show AtlasOS in the Windows taskbar"
        help="Under the hidden icons. A click opens AtlasOS in your default browser, a right click offers restart and stop. Drag it out of the hidden icons to keep it in view."
      />
    </Card>
  );
}

const LIVE = ['starting', 'running', 'waiting'];

/** what ends with the server, for the question before it */
function useEnding() {
  const n = useAtlas((s) => Object.values(s.sessions).filter((x) => x.controllable && LIVE.includes(x.state)).length);
  return n ? ` ${n === 1 ? 'One agent is' : `${n} agents are`} working and will be stopped.` : '';
}

function RestartCard() {
  const stop = useAction<{ stopping?: boolean }>('server.stop');
  const ending = useEnding();
  const restart = useAction<{ restarting?: boolean }>('server.restart');
  const [sent, setSent] = useState(false);
  return (
    <Card title="Restart or stop" anchor="advanced.restart">
      {!restart.available ? <Unavailable /> : (
        <>
          <p className="m-0 text-[12.5px] leading-snug text-muted">
            Stops AtlasOS and starts it again, for example after a new module was accepted or a port was changed. It works when AtlasOS was started with start.cmd or start.sh; started by hand, it only stops.
          </p>
          <p className="m-0 text-[12.5px] leading-snug text-muted">
            Stopping ends the agents AtlasOS runs, saves everything and closes it. Apps it started keep running, unless they are set not to.
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <ConfirmButton
              label="Restart AtlasOS"
              confirm={`Restart now? This page reconnects on its own.${ending}`}
              busy={restart.busy}
              onConfirm={() => void restart.run().then((r) => { if (r !== undefined) setSent(true); })}
            />
            {stop.available && (
              <ConfirmButton
                label="Stop AtlasOS"
                confirm={`Stop now? It can only be started again on its own computer.${ending}`}
                busy={stop.busy}
                onConfirm={() => void stop.run()}
              />
            )}
          </div>
          {sent && <Note>AtlasOS is restarting. This page reconnects when it is back.</Note>}
          {(restart.error ?? stop.error) && <Note level="bad">{restart.error ?? stop.error}</Note>}
        </>
      )}
    </Card>
  );
}
