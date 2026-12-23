// Atlas's 3D blob floating over the map: larger, responds to mouse movement across the whole document.
import { AtlasBlob } from './AtlasBlob.tsx';

export function MapBlob() {
  return (
    <div className="mapblob" aria-hidden="true">
      <AtlasBlob size={48} onMap />
    </div>
  );
}
