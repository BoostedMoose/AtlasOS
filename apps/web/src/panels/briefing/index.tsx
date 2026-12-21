// Briefing: the context panel of a project or area (sheets and briefing sections), plus the sheet
// viewer as an overlay panel. Other panels open a sheet with openSheet(id) from this module.
import { definePanel } from '../../panels.ts';
import { SheetOverlay } from '../../sheets/SheetOverlay.tsx';
import { BriefingPanel } from './BriefingPanel.tsx';

export { openSheet, openGallery, closeSheet, useSheetViewer } from '../../sheets/store.ts';

export default definePanel({
  id: 'briefing',
  title: 'Briefing',
  slot: 'context',
  kinds: ['project', 'area'],
  order: 20,
  component: BriefingPanel,
});

export const more = [
  definePanel({
    id: 'sheet-viewer',
    title: 'Sheet',
    slot: 'overlay',
    order: 30,
    component: SheetOverlay,
  }),
];
