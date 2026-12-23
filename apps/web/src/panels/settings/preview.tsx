// Development only (served by Vite at /src/panels/settings/preview.html, never built): Settings and the
// sign-in screen on their own, against the real server, until the shell shows them.
//   ?page=places   open a page        ?frame=side   inside a 440px side area like the shell's
//   ?screen=login|setup   show the sign-in screen in that state
import { createRoot } from 'react-dom/client';
import '../../tokens.css';
import { connect, useAtlas } from '../../state.ts';
import { LoginScreen } from '../../login/index.tsx';
import { useNav } from './nav.ts';
import type { AnyPageId } from './nav.ts';
import { Settings } from './settings.tsx';

const q = new URLSearchParams(location.search);
if (q.get('page')) useNav.getState().go(q.get('page') as AnyPageId);
const forced = q.get('screen') as 'login' | 'setup' | null;

function Preview() {
  const connection = useAtlas((s) => s.connection);
  if (forced || connection === 'login' || connection === 'setup') return <LoginScreen />;
  const panel = <Settings />;
  if (q.get('frame') !== 'side') return <div className="h-full">{panel}</div>;
  return (
    <div className="flex h-full justify-end bg-ground p-4">
      <div className="glass flex h-full w-[440px] flex-col overflow-hidden rounded-[14px]">{panel}</div>
    </div>
  );
}

if (forced) useAtlas.setState({ connection: forced });
else void connect();
createRoot(document.getElementById('root')!).render(<Preview />);
