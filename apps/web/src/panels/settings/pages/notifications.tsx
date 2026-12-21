// Notifications: push to this device when an agent waits for you, with the conditions stated plainly.
import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { useAction, useHas } from '../model.ts';
import { useNav } from '../nav.ts';
import { disablePush, enablePush, pushState } from '../push.ts';
import type { PushState } from '../push.ts';
import { ActionButton, Button, Card, Dot, Note, Outcome, Page, Unavailable } from '../ui.tsx';

function Condition({ ok, title, children }: { ok: boolean; title: string; children?: ReactNode }) {
  return (
    <div className="flex items-start gap-3 border-b border-line py-2.5 last:border-b-0">
      <span className="mt-[5px]"><Dot tone={ok ? 'ok' : 'warn'} /></span>
      <span className="min-w-0">
        <span className="block text-[13px] font-semibold text-text">{title}</span>
        {children && <span className="block text-[12.5px] leading-snug text-muted">{children}</span>}
      </span>
    </div>
  );
}

export function NotificationsPage() {
  const go = useNav((s) => s.go);
  const [s, setS] = useState<PushState | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [done, setDone] = useState<string>();
  const test = useAction('push.test');
  const hasKey = useHas('push.key');
  const hasSubscribe = useHas('push.subscribe');
  const canPush = hasKey && hasSubscribe;
  useEffect(() => { void pushState().then(setS); }, []);

  const run = async (fn: () => Promise<void>, ok: string) => {
    setBusy(true);
    setError(undefined);
    setDone(undefined);
    try { await fn(); setDone(ok); } catch (e) { setError((e as Error).message); }
    setS(await pushState());
    setBusy(false);
  };

  const on = !!s?.subscribed && s.permission === 'granted';
  return (
    <Page title="Notifications" intro="Be told on this device when an agent waits for your approval, a decision is due, or a reminder rings. Each device is turned on by itself.">
      {!canPush && <Note>Notifications are not available on this server yet.</Note>}
      {s && (
        <Card title="Conditions">
          <div>
            <Condition ok={s.secure} title={s.secure ? 'Opened over HTTPS' : 'Needs HTTPS'}>
              {s.secure ? undefined : <>Browsers deliver notifications only to secure pages. Turn on HTTPS under <button type="button" className="cursor-pointer text-teal hover:underline" onClick={() => go('access')}>Access</button>, then open AtlasOS through its https address.</>}
            </Condition>
            {s.ios && (
              <Condition ok={s.standalone} title={s.standalone ? 'Opened from the home screen' : 'Add AtlasOS to the home screen'}>
                {s.standalone ? undefined : 'On iPhone and iPad, notifications work only for the app on the home screen: tap Share, then “Add to Home Screen”, and open AtlasOS from there.'}
              </Condition>
            )}
            <Condition ok={s.supported} title={s.supported ? 'This browser can receive them' : 'This browser cannot receive push notifications'} />
            <Condition ok={s.permission === 'granted'} title={s.permission === 'granted' ? 'Allowed' : s.permission === 'denied' ? 'Blocked for this site' : 'Not asked yet'}>
              {s.permission === 'denied' ? 'Allow notifications for this site in the browser’s site settings, then turn them on here.' : undefined}
            </Condition>
          </div>
        </Card>
      )}

      <Card title="This device">
        <Outcome ok={on}>{on ? 'Notifications are on for this device.' : 'Notifications are off for this device.'}</Outcome>
        <div className="flex flex-wrap items-center gap-2">
          {!on
            ? <Button kind="pri" disabled={!canPush} busy={busy} onClick={() => void run(enablePush, 'Turned on. Send a test to see one.')}>Turn on</Button>
            : <Button busy={busy} onClick={() => void run(disablePush, 'Turned off for this device.')}>Turn off</Button>}
          {test.available
            ? on && <ActionButton run={test} label="Send a test" onDone={() => setDone('Sent. It should arrive in a few seconds.')} />
            : <Unavailable text="Test is not available on this server yet." />}
        </div>
        {error && <Note level="bad">{error}</Note>}
        {test.error && <Note level="bad">{test.error}</Note>}
        {done && !error && <Outcome ok>{done}</Outcome>}
      </Card>
    </Page>
  );
}
