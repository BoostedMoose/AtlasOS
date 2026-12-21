// Open/close state of the full-screen sheet viewer, and the ref under the pointer (for the map to light).
// Any panel can call openSheet(id) or openGallery(project).
import { create } from 'zustand';
import type { Sheet } from '@atlas/protocol';

export interface SheetViewerState {
  /** id of the open sheet */
  id: string | null;
  /** the sheet itself when the opener already had it; fetched otherwise */
  sheet: Sheet | null;
  /** project whose "New sheet" gallery is open */
  gallery: string | null;
  /** wide: the viewer takes the whole window instead of the side */
  wide: boolean;
  /** ref of the sheet element under the pointer; the map may light the thing it resolves to */
  hover: { ref: string; context?: string } | null;
}

export const useSheetViewer = create<SheetViewerState>(() => ({ id: null, sheet: null, gallery: null, wide: false, hover: null }));

/** Open a sheet in the viewer, by id or with the sheet in hand. */
export function openSheet(sheet: string | Sheet) {
  if (typeof sheet === 'string') useSheetViewer.setState({ id: sheet, sheet: null, gallery: null });
  else useSheetViewer.setState({ id: sheet.id, sheet, gallery: null });
}

/** Open the template gallery to ask an agent for a new sheet about a project. */
export function openGallery(project: string) {
  useSheetViewer.setState({ gallery: project, id: null, sheet: null });
}

export function closeSheet() {
  useSheetViewer.setState({ id: null, sheet: null, gallery: null, hover: null });
}

export function setHoverRef(ref: string | null, context?: string) {
  const cur = useSheetViewer.getState().hover;
  if (ref === (cur?.ref ?? null)) return;
  useSheetViewer.setState({ hover: ref ? { ref, context } : null });
}
