// Agents & chats: how the live views behave in this browser.
import { touchOnly, usePrefs } from '../../../prefs.ts';
import { useNav } from '../nav.ts';
import { Card, Link, Page, Switch, Tag } from '../ui.tsx';

export function AgentsPage() {
  const follow = usePrefs((s) => s.followNewAgents);
  const reasoning = usePrefs((s) => s.reasoningOpen);
  const chosen = usePrefs((s) => s.enterSends);
  const byDevice = chosen === null;
  const enter = chosen ?? !touchOnly();
  const setPref = usePrefs((s) => s.setPref);
  const go = useNav((s) => s.go);
  return (
    <Page title="Agents & chats" intro="How agents and chats show up while they work.">
      <Card title="On this device" anchor="agents.device" right={<Tag>this browser only</Tag>}>
        <Switch checked={follow} onChange={(v) => setPref('followNewAgents', v)} label="Follow new agents"
          help="Open the live view of an agent as soon as it starts." />
        <Switch checked={reasoning} onChange={(v) => setPref('reasoningOpen', v)} label="Show reasoning unfolded"
          help="Off: what a model thought before answering is one line; a click on it shows the rest." />
        <Switch checked={enter} onChange={(v) => setPref('enterSends', v)} label="Enter sends"
          help={<>Off: Enter starts a new line and the arrow button sends. Ctrl+Enter always sends. {byDevice ? `Not set: ${touchOnly() ? 'off on a touch screen like this one' : 'on with a keyboard like this one'}.` : <Link onClick={() => setPref('enterSends', null)}>Decide by device</Link>}</>} />
        <p className="m-0 text-[12px] leading-snug text-muted">These apply at once. Your phone and your other browsers keep their own choice.</p>
      </Card>

      <Card title="Set elsewhere">
        <Elsewhere to="Models" onClick={() => go('models')}>Which model an agent uses when the task names none.</Elsewhere>
        <Elsewhere to="Rules" onClick={() => go('rules')}>What every agent is told, and what it may not do.</Elsewhere>
        <Elsewhere to="Folders" onClick={() => go('places')}>Where agents may work at all.</Elsewhere>
      </Card>
    </Page>
  );
}

function Elsewhere({ to, onClick, children }: { to: string; onClick: () => void; children: string }) {
  return (
    <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
      <span className="min-w-0 flex-1 text-[12.5px] leading-snug text-text-2">{children}</span>
      <Link onClick={onClick}>{to} ›</Link>
    </div>
  );
}
