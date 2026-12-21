// Placeholder shell: replaced by the real one (map, dock, side area, overlays).
import { useAtlas } from './state.ts';

export function App() {
  const connection = useAtlas((s) => s.connection);
  const things = useAtlas((s) => Object.keys(s.things).length);
  return (
    <div className="p-6">
      <div className="label">AtlasOS</div>
      <p className="text-text-2">{connection} · {things} things</p>
    </div>
  );
}
