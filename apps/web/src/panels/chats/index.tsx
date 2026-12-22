// The Chats workspace: every conversation with a model in one place, whoever started it. Atlas, chats, agent runs, and
// (kept apart) what AtlasOS asks models on its own. Left the list, right the open conversation; where there is no room
// for both, one after the other.
import { useEffect } from 'react';
import { definePanel } from '../../panels.ts';
import { useAtlas } from '../../state.ts';
import { DispatchForm } from '../../ui/dispatch.tsx';
import { CoreMark, Empty } from '../../ui/index.tsx';
import { DropZone } from '../../ui/attachments.tsx';
import { draftKey, isLive, useTalk } from '../../ui/talk.ts';
import type { Conversation } from '../../ui/talk.ts';
import { ClearCore, CoreThinkToggle, CoreThread } from '../core/index.tsx';
import { ChatView, NewChat } from './chat.tsx';
import { Head, JobView, RunPane } from './panes.tsx';
import { ConversationList } from './list.tsx';
import { ServiceView } from './service.tsx';
import './chats.css';

function Pane({ c }: { c: Conversation }) {
  switch (c.kind) {
    case 'core':
      return (
        <>
          <Head title="Atlas" mark={<CoreMark />} meta="Your point of contact: acts through the same buttons you have" actions={<><CoreThinkToggle /><ClearCore /></>} />
          <div className="convscroll"><div className="convcol"><CoreThread head={false} /></div></div>
        </>
      );
    case 'chat': return <ChatView key={c.id} id={c.id} />;
    case 'run': return <RunPane key={c.id} id={c.id} />;
    case 'job': return <JobView key={c.id} id={c.id} />;
    case 'service': return <ServiceView key={c.id} id={c.id} />;
    case 'new-chat': return <NewChat />;
    case 'new-agent':
      return (
        <>
          <Head title="New agent" meta="Works on a task inside one project" />
          <div className="convscroll"><div className="convcol"><DispatchForm /></div></div>
        </>
      );
  }
}

function Chats() {
  const open = useTalk((s) => s.open);
  const show = useTalk((s) => s.show);
  const gone = useAtlas((s) => open?.kind === 'chat' && s.connection === 'online' && Object.keys(s.chats).length > 0 && !s.chats[open.id]);
  const watchOnly = useAtlas((s) => open?.kind === 'run' && !s.sessions[open.id]?.controllable);
  const drop = watchOnly ? null : draftKey(open ?? { kind: 'core' });
  useEffect(() => { if (gone) show(null); }, [gone, show]);
  return (
    <div className="chatsbox"><div className="chats" data-view={open ? 'conversation' : 'list'}>
      <div className="clist"><ConversationList /></div>
      <DropZone draft={drop} className="conv" aria-label="Conversation">
        {gone ? <Empty>This chat was deleted.</Empty> : <Pane c={open ?? { kind: 'core' }} />}
      </DropZone>
    </div></div>
  );
}

export default definePanel({
  id: 'chats',
  title: 'Chats',
  slot: 'dock',
  order: 5,
  wide: true,
  main: true,
  icon: 'M4 5h16v11H9l-5 4z',
  badge: () => {
    const s = useAtlas.getState();
    return Object.values(s.sessions).filter(isLive).length + Object.values(s.chats).filter((c) => c.state === 'answering').length;
  },
  component: Chats,
});
