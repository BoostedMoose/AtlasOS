// A hand-off between panels for something that is not a thing on the map: a file path the Files panel should show.
import { create } from 'zustand';

interface Handoff {
  /** the Files panel opens this path (file or folder) */
  filePath: string | null;
  showFile(path: string): void;
}

export const useHandoff = create<Handoff>((set) => ({
  filePath: null,
  showFile: (path) => set({ filePath: path }),
}));
