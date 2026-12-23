// The context panel: what the selected thing is and what can be done with it. Nothing selected: the estate.
// Kinds without a view of their own get the generic one, so modules can add kinds without touching this panel.
import { definePanel } from '../../panels.ts';
import { useThing } from '../../shell/overlay.ts';
import { goHome } from '../../shell/nav.ts';
import { Empty } from '../../ui/index.tsx';
import { Estate, Generic, VIEWS } from './kinds.tsx';

function Context({ thing }: { thing?: string }) {
  // folders and files the map listed on demand are not in the store: the map's overlay knows them
  const t = useThing(thing);
  if (!thing) return <Estate />;
  if (!t) {
    return (
      <div className="cx">
        <Empty action={<button className="btn sm ghost" onClick={goHome}>Back to the overview</button>}>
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
