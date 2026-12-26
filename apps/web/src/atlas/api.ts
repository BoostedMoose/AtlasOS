// Types of the map (src/map) that the shell shares.

export type Layer = 'projects' | 'agents' | 'links' | 'files';
/** one step of the breadcrumb trail */
export interface Crumb { id: string; name: string; kind: string }
