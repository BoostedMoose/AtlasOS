// Sheets: typed presentations agents publish into AtlasOS, rendered from templates.
export { SheetView, SheetError } from './SheetView.tsx';
export { SheetOverlay, SheetRow, TemplatePreview } from './SheetOverlay.tsx';
export { Markdown } from './Others.tsx';
export { openSheet, openGallery, closeSheet, useSheetViewer, setHoverRef } from './store.ts';
export { setSheetSource, getSheetSource, useSheetSource, liveSource, type SheetSource, type Briefing, type BriefingEntry } from './source.ts';
export { normalise, templateOf, TEMPLATES } from './normalise.ts';
export { resolveRef, projectOf } from './refs.ts';
export { TEMPLATE_INFO, templateInfo, ago } from './templates.ts';
