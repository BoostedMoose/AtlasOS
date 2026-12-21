// The app: the shell when connected (or on fixture data with ?fixture), the sign-in when the server asks for it.
import './shell/fixture.ts';
import { lazy, Suspense, useEffect, useRef } from 'react';
import type { ComponentType } from 'react';
import { connect, useAtlas } from './state.ts';
import { Shell } from './shell/Shell.tsx';
import { Brand } from './shell/TopBar.tsx';
import { go } from './ui/index.tsx';

// the sign-in module reads the connection state itself and reconnects when done
const logins = import.meta.glob<{ LoginScreen?: ComponentType }>('./login/index.tsx');
const loadLogin = Object.values(logins)[0];
const LoginScreen = loadLogin
  ? lazy(() => loadLogin().then((m) => ({ default: m.LoginScreen ?? (() => <LoginPlaceholder mode={useAtlas.getState().connection === 'setup' ? 'setup' : 'login'} />) })))
  : null;

function LoginPlaceholder({ mode }: { mode: 'login' | 'setup' }) {
  return (
    <div className="screen atlas-root">
      <div className="card0">
        <Brand />
        <div className="t2" style={{ fontSize: 13 }}>
          {mode === 'setup'
            ? 'AtlasOS needs a password before first use. The setup screen is not built yet; set one up on the workstation.'
            : 'Sign-in is required. The sign-in screen is not built yet.'}
        </div>
        <div className="acts"><button className="btn ghost" onClick={() => connect()}>Try again</button></div>
      </div>
    </div>
  );
}

/** ?focus=<thing id> (from notifications): fly there once the thing is known. */
function useFocusParam() {
  const done = useRef(false);
  const things = useAtlas((s) => s.things);
  useEffect(() => {
    if (done.current) return;
    const id = new URLSearchParams(location.search).get('focus');
    if (!id) { done.current = true; return; }
    if (things[id]) {
      done.current = true;
      go(id);
    }
  }, [things]);
}

function ConnectionBanner() {
  const connection = useAtlas((s) => s.connection);
  const empty = useAtlas((s) => Object.keys(s.things).length === 0);
  if (connection === 'offline') return <div className="banner" role="status"><span className="dot warn" />Offline · reconnecting by itself</div>;
  if (connection === 'connecting' && empty) return <div className="banner" role="status"><span className="dot teal" />Connecting…</div>;
  return null;
}

export function App() {
  const connection = useAtlas((s) => s.connection);
  useFocusParam();
  if (connection === 'login' || connection === 'setup') {
    return LoginScreen ? (
      <Suspense fallback={<div className="screen atlas-root" />}>
        <LoginScreen />
      </Suspense>
    ) : <LoginPlaceholder mode={connection} />;
  }
  return (
    <>
      <Shell />
      <div className="atlas-root" style={{ position: 'static' }}><ConnectionBanner /></div>
    </>
  );
}
