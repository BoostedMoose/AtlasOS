// The context panel: what the selected thing is and what can be done with it. Nothing selected: the estate.
// Kinds without a view of their own get the generic one, so modules can add kinds without touching this panel.
import { definePanel } from '../../panels.ts';
import { useAtlas } from '../../state.ts';
import { Empty, go } from '../../ui/index.tsx';
import { Estate, Generic, VIEWS } from './kinds.tsx';

function Context({ thing }: { thing?: string }) {
  const t = useAtlas((s) => (thing ? s.things[thing] : undefined));
  if (!thing) return <Estate />;
  if (!t) {
    return (
      <div className="cx">
        <Empty action={<button className="btn sm ghost" onClick={() => go(null)}>Back to the estate</button>}>
          <span className="mono">{thing}</span> is not on the map (any more).
        </Empty>
      </div>
    );
  }
  const View = VIEWS[t.kind] ?? Generic;
  return <View t={t} />;
}

export default definePanel({
  id: 'context',
  title: 'Overview',
  slot: 'context',
  kinds: Object.keys(VIEWS),
  order: 10,
  component: Context,
});
